const fs = require('fs');
const path = require('path');
const { execSync, exec, execFileSync } = require('child_process');
const os = require('os');

/**
 * SyncManager handles bidirectional sync between local notes and:
 * 1. WebDAV servers (Nextcloud, ownCloud, generic WebDAV)
 * 2. Samba/SMB shares (via system mount or WireGuard tunnel)
 *
 * Strategy: Inkwell uses a "last-write-wins" conflict resolution with
 * mtime comparison. For production you could extend this with CRDT/OT.
 */
class SyncManager {
  constructor(notesDir, attachmentsDir, configFile) {
    this.notesDir = notesDir;
    this.attachmentsDir = attachmentsDir;
    // ToDo reminders live in <vault>/todo/<bucket>/ (sibling of notes/ +
    // attachments/). They must ride the live two-way sync like everything else:
    // Android already syncs todo/, but Linux only knew notes+attachments, so a
    // reminder set on one device never reached the other (serekkr, 28/10/2026).
    this.todoDir = path.join(path.dirname(notesDir), 'todo');
    this.configFile = configFile;
    this.config = {};
    this.status = 'idle'; // idle | syncing | error | ok
    this.lastSync = null;
    this.webdavClient = null;
    // True while a MANUAL backup is queued behind a run in flight — see runBackup.
    this._backupWaiting = false;
  }

  // ─── Vault sync roots ──────────────────────────────────────────────────────
  // A remote-relative path is one of notes/… , attachments/… or todo/… . These
  // three helpers map such a path back to its local root and sub-path, and tell
  // a stray (markers, .amelie-vault.json) from a vault file — so todo/ is treated
  // exactly like attachments/ everywhere the two-way engine lists or moves files.
  _dirForRel(rel) {
    const r = String(rel);
    if (r.startsWith('attachments/')) return this.attachmentsDir;
    if (r.startsWith('todo/')) return this.todoDir;
    return this.notesDir;
  }
  _subForRel(rel) {
    const r = String(rel);
    if (r.startsWith('attachments/')) return r.slice('attachments/'.length);
    if (r.startsWith('todo/')) return r.slice('todo/'.length);
    return r.slice('notes/'.length);
  }
  _isVaultRel(rel) {
    const r = String(rel);
    return r.startsWith('notes/') || r.startsWith('attachments/') || r.startsWith('todo/');
  }

  async init() {
    if (fs.existsSync(this.configFile)) {
      try {
        this.config = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
      } catch (e) {
        console.error('[Sync] Failed to load config:', e);
      }
    }
    this._forceArchiveOnly(this.config);
    this._setupWebDAV();
    // No UNCONDITIONAL backup at startup — the user asked for that and it stands.
    // What runs here is the missed one: the interval timer counts app UPTIME and
    // dies with the app, so half an hour of work, closed, reopened five hours
    // later, never reached an hourly pass and nothing was ever copied. The last
    // successful run is now on disk (nothing survived the process before), so
    // startup can tell an overdue backup from a punctual one.
    this._loadSyncState();
    if (this.config.sync?.enabled) {
      this._startAutoSync();
      this._scheduleCatchUp();
    }
    // Bring the WireGuard tunnel up at startup if the option is enabled.
    this.ensureVpnTunnel();
  }

  // The dated-folder backup was removed — only .tar.gz is produced now. Normalize
  // every backup destination so the folder-snapshot branch never runs (`folder`
  // forced false), and migrate a profile that used to make folder backups to the
  // archive so its backup keeps working. Restore is untouched and still reads old
  // folder backups. In-memory only — the on-disk config is rewritten as .tar.gz the
  // next time the user saves Settings.
  _forceArchiveOnly(config) {
    const s = config && config.sync;
    if (!s) return config;
    for (const key of ['local', 'vpn', 'sambaLan', 'webdav']) {
      const d = s[key];
      if (!d || typeof d !== 'object') continue;
      const wasBackingUp = !!d.enabled && ((d.folder !== false) || d.archive || d.archiveOnly);
      d.folder = false;
      if (wasBackingUp) { d.archive = true; d.archiveOnly = true; }
    }
    return config;
  }

  reloadConfig(newConfig) {
    newConfig = this._forceArchiveOnly(newConfig);
    // A scheduled backup is skipped when the vault hasn't changed since the last
    // successful one — but that shortcut is only sound while the DESTINATIONS
    // stay the same. Switching a share ON left it empty for as long as the vault
    // sat untouched: the fingerprint still matched a run that had written
    // somewhere else entirely, so every hourly pass skipped and nothing was ever
    // copied to the new destination (silently, since a skip reports no status).
    // Any change to WHERE, or in WHAT FORMAT, the backup writes drops the
    // shortcut so the next scheduled pass actually runs.
    const prevDests = this._backupDestSignature(this.config);
    const prevTargets = this._enabledDestTargets(this.config);
    this._twCleanSig = null;   // the sync folder may be another one now
    this.config = newConfig;
    const newTargets = this._enabledDestTargets(newConfig);
    if (this._backupDestSignature(newConfig) !== prevDests) this._lastBackupSig = null;
    this._setupWebDAV();
    this._stopAutoSync();
    if (newConfig.sync?.enabled) {
      this._startAutoSync();
    }
    // Reconcile the WireGuard tunnel with the current flag in EVERY case —
    // including when sync got fully disabled (so disabling WireGuard always
    // brings our tunnel down, and enabling it brings it up).
    this.ensureVpnTunnel();
    // A destination you just switched on gets its FIRST copy right away, instead
    // of at the end of the next interval — and, with an untouched vault, instead
    // of never: the interval run would find nothing changed and skip, leaving a
    // brand-new destination empty for as long as nobody edited a note. Only a
    // destination (or target, or format) that WASN'T being written before earns
    // this; switching one off, or changing the frequency, does not.
    const gained = newTargets.filter(t => !prevTargets.includes(t));
    if (gained.length) this._scheduleFirstBackup(gained);
    else if (!this._anyBackupDestination() && !this._twowayConfigured()) { this._cancelFirstBackup(); this._cancelCatchUp(); }
  }

  /** True when at least one backup destination is enabled. */
  _anyBackupDestination() {
    const s = this.config?.sync || {};
    // A local backup with no path is NOT a destination: it would only throw "percorso
    // mancante" every run and file a bogus "backup failed" (serekkr, 20/10/2026 — happens
    // after clearing the Local config). Require the path for local to count.
    return !!((s.local?.enabled && s.local?.path) || s.vpn?.enabled || s.samba?.enabled || s.sambaLan?.enabled || s.webdav?.enabled);
  }

  // Settings are autosaved on every toggle and every keystroke, so setting a
  // destination up produces a burst of config reloads. Wait for it to settle and
  // then run ONE backup — re-arming on each new gain, never cancelled by a later
  // reload that gained nothing (that would swallow the run the burst started).
  _FIRST_BACKUP_DELAY_MS = 5000;
  _scheduleFirstBackup(reason) {
    // In daily-time mode the fixed-hour scheduler (and its same-day catch-up) already
    // makes the first copy AT the chosen hour. An immediate copy here would back up
    // BEFORE that time (serekkr, 23/10/2026: set to 12:40, it ran at 12:39 and the
    // "Ultimo backup" read 12:39). So in daily mode do nothing — the daily timer owns it.
    if (this._backupDailyTime('local') || this._backupDailyTime('remote')) return;
    if (this._firstBackupTimer) clearTimeout(this._firstBackupTimer);
    this._firstBackupTimer = setTimeout(() => {
      this._firstBackupTimer = null;
      if (!this._anyBackupDestination()) return;      // switched back off meanwhile
      console.log('[Sync] New backup destination (' + reason.join(', ') + ') — first backup now');
      // force: the vault may be untouched, and this copy still has to be made.
      // manual: false — nobody pressed a button, so the notification reads as the
      // automatic run it is.
      Promise.resolve(this.runBackup({ force: true, manual: false })).catch(() => {});
    }, this._FIRST_BACKUP_DELAY_MS);
  }
  _cancelFirstBackup() {
    if (this._firstBackupTimer) { clearTimeout(this._firstBackupTimer); this._firstBackupTimer = null; }
  }

  // How often a backup is due, in minutes. Historically stored under the LOCAL
  // destination and still read from there so existing settings keep working —
  // which is why it reads oddly when, as here, the local folder is switched off
  // and the share is the one being written. Read in ONE place so the interval
  // timer and the startup catch-up can never disagree about the frequency.
  // parseFloat, not parseInt: the shortest choice is HALF a minute (30 s), and
  // parseInt truncated it to 0 and fell back to the default. `_MIN_INTERVAL` is
  // the floor for both — a tick shorter than that would spend more time asking
  // than working.
  static _MIN_INTERVAL = 0.5;
  static _readInterval(v, fallback) {
    const min = parseFloat(v);
    return (Number.isFinite(min) && min > 0) ? Math.max(min, SyncManager._MIN_INTERVAL) : fallback;
  }
  // Backup floor is 1 minute. Backup is one-way (local → remote) and the "is a
  // copy due?" check is a LOCAL fingerprint, not a remote query, so a short floor
  // does not poll the server — it only bounds how often a .tar.gz could be written
  // (and a copy is skipped when the vault is unchanged anyway). The UI still offers
  // hourly as the shortest preset; this is only the engine's hard lower bound.
  static _MIN_BACKUP_INTERVAL = 1;
  _backupIntervalMinutes() {
    return Math.max(SyncManager._readInterval(this.config?.sync?.local?.intervalMinutes, 60),
                    SyncManager._MIN_BACKUP_INTERVAL);
  }

  // The two-way sync's own frequency, read in one place for the same reason.
  //
  // A profile written by a build that still had the "realtime" option carries
  // `realtime: true` next to `intervalMinutes: 15` — and that 15 was never a
  // choice, it was the backstop behind the push. Honour the flag HERE, in the
  // engine: mapping it only where the settings screen draws the dropdown left
  // the timer at fifteen minutes until the user happened to open Settings and
  // save, which is exactly how a machine ended up taking a quarter of an hour
  // to notice the other one's notes.
  // The two-way floor depends on the TRANSPORT, because "did the remote change?"
  // costs very different amounts:
  //  - WebDAV (Nextcloud): a recursive PROPFIND through PHP+DB+FS over the whole
  //    tree — expensive. A 30s cadence kept the server pegged for a vault nobody
  //    had touched. Floor 5 min. (The root-ETag shortcut, when present, skips the
  //    recursive listing on an unchanged remote — see _twowayTick.)
  //  - Samba / VPN: a plain SMB directory listing — cheap even over the tunnel.
  //    Floor 5 min too since 08/12/2026: the '1 min' choice was removed (serekkr), and an
  //    old 1-min profile must not keep ticking every minute behind a 5-min menu.
  // Whatever the UI (or an old `realtime` profile) asks, the floor wins; a user can
  // still set it longer.
  static _MIN_TWOWAY_WEBDAV = 5;
  static _MIN_TWOWAY_SMB = 5;
  // WebDAV change-check: how often to force a FULL recursive listing even when the
  // folder ETag looks unchanged — a safety net for servers that don't bubble child
  // changes into the folder ETag. 6 ticks × 5-min floor = a full listing at least
  // every ~30 min; Nextcloud (which does propagate) gets the cheap path in between.
  static _WEBDAV_FULL_EVERY = 6;
  _twowayIntervalMinutes() {
    const tw = this.config?.sync?.twoway;
    const raw = tw?.realtime ? SyncManager._MIN_INTERVAL : SyncManager._readInterval(tw?.intervalMinutes, 15);
    const floor = SyncManager._twowayTransport(tw) === 'webdav'
      ? SyncManager._MIN_TWOWAY_WEBDAV : SyncManager._MIN_TWOWAY_SMB;
    return Math.max(raw, floor);
  }

  // Success is announced only by a pass MORE than an hour apart: at 30 s, or a
  // few minutes, or hourly, it is a line in the bell for something that simply
  // worked. Whatever the interval, the bell still hears every FAILURE and every
  // run the user pressed or forced — those answer a question just asked.
  _quietInterval(min) { return min <= 60; }

  // Whether the two-way sync has somewhere to sync WITH — the same condition
  // _startAutoSync uses to decide it deserves a timer at all.
  _twowayConfigured() {
    return !!(this.config?.sync?.twoway?.enabled && this._twowayRemoteFolder());
  }

  /**
   * The remote folder two-way sync writes to, whichever method is chosen — the
   * ONE definition of "has somewhere to sync with". The Samba (LAN) method keeps
   * its folder in `smbLan`; leaving it out of this test meant its timer was
   * never created, so that machine only ever pulled when the user pressed sync
   * by hand while the other one pushed happily.
   *
   * It must name the SAME place the pass itself would use, and a flat chain of
   * fallbacks did not: it answered for a method other than the chosen one. Both
   * directions were wrong. A VPN setup with a LEFTOVER LAN share answered with
   * the LAN folder — enough to arm a timer, which then asked
   * _twowaySambaConn() (correctly refusing smbLan for VPN), got nothing and did
   * nothing, under a Sync tab that said "configured". And a VPN setup whose
   * share comes from the BACKUP connection — `sync.samba` / `sync.vpn.smb`,
   * which _twowaySambaConn falls back to for exactly that case — answered with
   * NOTHING, so it got no timer at all: the same fault v1.0.45 fixed for the LAN
   * method, still open for this shape.
   *
   * So each method is asked its own question, through the same resolution the
   * pass uses. Keep it that way: a shortcut here is a timer that does not match
   * what runs.
   */
  _twowayRemoteFolder() {
    const tw = this.config?.sync?.twoway;
    if (!tw) return '';
    const transport = SyncManager._twowayTransport(tw);
    if (transport === 'webdav') return tw.webdav?.url || '';
    // The oldest shape, the mounted folder: _syncTwoway rsyncs to `path`.
    if (transport === 'legacy') return tw.path || tw.subPath || '';
    // Samba (LAN) and VPN: the connection decides, and an unusable one is not a
    // destination — the same null conditions _twowaySambaConn ends on, so the
    // two can never disagree about whether there is somewhere to sync with.
    const cand = this._twowaySambaCandidate();
    if (!cand || !(cand.host || cand.ip) || !cand.share) return '';
    return String(cand.remoteSubPath || cand.path || tw.subPath || '').trim();
  }

  // When each of the two last succeeded. Kept beside the settings rather than
  // inside them: the renderer rewrites the whole settings file on every toggle and
  // every keystroke, so a value written from here would be raced away.
  _syncStatePath() { return path.join(path.dirname(this.configFile), 'sync-state.json'); }

  // ── Sync reports: what each two-way pass did, file by file ───────────────────
  // Asked 2026-09-30: after a sync of 2000 files, see WHAT came in — without 2000
  // lines in the bell. The bell gets the totals; the report behind it holds every
  // file. The last SYNC_REPORTS_KEEP passes that moved anything are kept on disk,
  // so they outlive a restart; a pass that moved nothing leaves no report.
  static get SYNC_REPORTS_KEEP() { return 20; }
  // Automatic two-way pass that hit a network fault: retry after these waits, then report.
  static get TWOWAY_RETRY_DELAYS_MS() { return [30 * 1000, 60 * 1000]; }
  _syncReportsPath() { return path.join(path.dirname(this.configFile), 'sync-reports.json'); }
  /** Totals of a pass's log. PURE. */
  static reportCounts(log) {
    const c = { up: 0, down: 0, delRemote: 0, delLocal: 0, conflict: 0 };
    for (const [a] of log || []) {
      if (a === 'up') c.up++; else if (a === 'down') c.down++;
      else if (a === 'del-remote') c.delRemote++; else if (a === 'del-local') c.delLocal++;
      else if (a === 'conflict') c.conflict++;
    }
    c.total = c.up + c.down + c.delRemote + c.delLocal + c.conflict;
    return c;
  }
  _readSyncReports() {
    try { const r = JSON.parse(fs.readFileSync(this._syncReportsPath(), 'utf8')); return Array.isArray(r) ? r : []; }
    catch (_) { return []; }
  }
  /** Save this pass's report (newest first) and return its summary, or null if it did nothing. */
  _saveTwowayReport({ manual = false, error = null, dests = null } = {}) {
    const all0 = this._twowayLog || [];
    this._twowayLog = null;
    if (!all0.length) return null;
    // Only the user's files: .amelie-order.json and the like travel too, and one new note
    // read "2 uploaded" (29/12/2026). Nothing but those → the zeros, with no report to open.
    const log = all0.filter(e => !this._isMetaRel(e[1]));
    const counts = SyncManager.reportCounts(log);
    if (!log.length) return { id: null, counts };
    const rep = { id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                  at: new Date().toISOString(), manual: !!manual, error: error || undefined,
                  dests: dests || undefined, counts, files: log };
    try {
      const all = [rep, ...this._readSyncReports()].slice(0, SyncManager.SYNC_REPORTS_KEEP);
      fs.mkdirSync(path.dirname(this._syncReportsPath()), { recursive: true });
      fs.writeFileSync(this._syncReportsPath(), JSON.stringify(all));
    } catch (e) { console.warn('[Sync] report not saved:', e.message); }
    return { id: rep.id, counts };
  }
  /** Every saved report, without their file lists (for a list view). */
  listSyncReports() { return this._readSyncReports().map(({ files, ...head }) => head); }
  /** One report, with its files. */
  getSyncReport(id) { return this._readSyncReports().find(r => r.id === id) || null; }

  _loadSyncState() {
    let st = null;
    try { st = JSON.parse(fs.readFileSync(this._syncStatePath(), 'utf8')); } catch (_) {}
    this._syncState = st;
    // Carry the unchanged-vault shortcut across restarts, but ONLY while the
    // destinations are still the ones that run wrote to — the same reasoning as
    // reloadConfig. Without this the vault fingerprint started empty every launch
    // and an untouched vault was copied again on every catch-up, spending the
    // keepLast slots on identical snapshots.
    if (st && st.dests === this._backupDestSignature(this.config)) {
      this._lastBackupSig = st.vaultSig || null;
    }
    return st;
  }

  // Merged, never wholesale: the backup and the two-way sync each stamp their own
  // key, and one finishing must not erase the other's record.
  _updateSyncState(patch) {
    // Merged against what is on DISK, not just against what this instance happens
    // to hold: main rebuilds the SyncManager on a vault switch, and an instance
    // that never loaded the file would otherwise write its own key and silently
    // drop the other one's.
    let onDisk = null;
    try { onDisk = JSON.parse(fs.readFileSync(this._syncStatePath(), 'utf8')); } catch (_) {}
    const next = Object.assign({}, onDisk || {}, this._syncState || {}, patch);
    this._syncState = next;
    try {
      fs.writeFileSync(this._syncStatePath(), JSON.stringify(next, null, 1));
    } catch (e) {
      // Not fatal: the run itself succeeded. It only means the next start cannot
      // tell whether one is overdue, and will make one up to be safe.
      console.error('[Sync] could not record the run time:', e.message);
    }
  }

  _recordBackupState(vaultSig, results, target = null) {
    const now = new Date().toISOString();
    const patch = {
      lastBackupAt: now,
      vaultSig,
      dests: this._backupDestSignature(this.config),
      // WHAT was written, per destination, so a later press can go and look
      // instead of taking the fingerprint's word for it.
      artifacts: SyncManager._backupArtifacts(results),
    };
    // Per-destination clocks for the daily schedule and the "Ultimo backup" lines.
    if (!target || target === 'local')  patch.lastBackupAtLocal  = now;
    if (!target || target === 'remote') patch.lastBackupAtRemote = now;
    this._updateSyncState(patch);
  }

  /**
   * What each destination actually received in a run: the dated folder, the
   * .tar.gz, or both — a destination can be set to write either or each.
   * The archive's size comes along because a .tar.gz cannot be checked by
   * counting the vault: it is compressed, and two archives of identical notes
   * differ byte for byte anyway (they carry their own timestamps). Its size at
   * the moment it was uploaded is the only thing a later look can compare.
   */
  static _backupArtifacts(results) {
    const r = results || {};
    const usable = (x) => !!x && !x.error && !x.skipped;
    const one = (x) => (usable(x) ? {
      folder: x.dateFolder || (x.folder && x.folder.dateFolder) || null,
      archive: x.archive || null,
      archiveBytes: (typeof x.archiveBytes === 'number') ? x.archiveBytes : null,
    } : null);
    const w = one(r.webdav) || {};
    // WebDAV reports its archive separately from the folder snapshot.
    if (usable(r.webdavArchive)) {
      w.archive = (typeof r.webdavArchive === 'string') ? r.webdavArchive : (r.webdavArchive.archive || null);
      if (typeof r.webdavArchive?.archiveBytes === 'number') w.archiveBytes = r.webdavArchive.archiveBytes;
    }
    return { local: one(r.local), samba: one(r.samba), webdav: Object.keys(w).length ? w : null };
  }

  /** Files and total bytes in the vault — the two halves a snapshot must mirror. */
  _localVaultCounts() {
    let files = 0, bytes = 0;
    const walk = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else { try { const st = fs.statSync(p); files++; bytes += st.size; } catch (_) {} }
      }
    };
    walk(this.notesDir);
    walk(this.attachmentsDir);
    return { files, bytes };
  }

  /**
   * True when the vault holds no note and no attachment at all.
   *
   * Dotfiles don't count: the app writes `notes/.amelie-order.json` on its own,
   * so a vault emptied by hand still has one file in it. On 2026-09-29 the user
   * deleted every folder to start fresh, backup still on, and got a .tar.gz of
   * that one file — which then took a slot of `keepLast` from a real copy.
   *
   * For the two-way pass this is a guard, not a nicety: with baselines recorded
   * and delete propagation on, an empty vault reads as "every file was deleted
   * here on purpose" and the pass would delete the whole remote folder.
   */
  _vaultIsEmpty() {
    const hasFile = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return false; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        if (e.isDirectory() ? hasFile(path.join(dir, e.name)) : true) return true;
      }
      return false;
    };
    return !hasFile(this.notesDir) && !hasFile(this.attachmentsDir);
  }

  /**
   * Nothing in the vault but the welcome note the app wrote itself.
   *
   * A brand-new install is not an empty vault — main.js writes `Welcome.md` into it —
   * so switching a destination on fired the first copy and announced a completed
   * backup to someone who had not written a line yet ("non vedo il senso di creare un
   * backup automatico con solo la nota welcome", 12/10/2026). That first copy is
   * skipped in this one state; the moment anything else exists, or the welcome note
   * itself is edited, the vault fingerprint changes and the scheduled pass copies it
   * like any other change. Nothing is left unprotected — it is only not copied BEFORE
   * there is anything of the user's to copy.
   */
  _vaultIsOnlyWelcome() {
    const list = (dir) => {
      try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('.')); }
      catch (_) { return []; }
    };
    if (list(this.attachmentsDir).some(e => e.isDirectory() ? list(path.join(this.attachmentsDir, e.name)).length : true)) return false;
    const notes = list(this.notesDir);
    if (notes.length !== 1 || notes[0].isDirectory()) return false;
    if (notes[0].name !== 'Welcome.md') return false;
    // Still what main.js wrote — a date heading and one line — or has the user
    // started writing in it? An edited welcome note is their own writing and must be
    // backed up like anything else. (main.js: `# <date>\n\nStart writing your thoughts…`)
    try {
      const txt = fs.readFileSync(path.join(this.notesDir, 'Welcome.md'), 'utf8');
      const body = txt.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
      const lines = body.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      return lines.length === 2 && /^#\s+\S/.test(lines[0]) && /^Start writing your thoughts/.test(lines[1]);
    } catch (_) { return false; }
  }

  /**
   * Destinations whose copy of the last backup is NOT there, or does not match.
   *
   * Only worth asking when the vault fingerprint says nothing has changed: in that
   * one moment the newest snapshot and the vault must hold the same files, so a
   * different count or a different number of bytes means something never landed —
   * a run that reported success but wrote nothing, an upload cut halfway, a folder
   * deleted on the share since. Any other time the two differ for good reasons.
   *
   * Counted, not hashed: the listing already carries every name and size, so this
   * costs one directory listing and no transfer. Hashing would mean downloading
   * the whole backup on every press, which does not pay for the one extra case it
   * catches — a file corrupted without changing size.
   *
   * Anything we cannot check counts as not matching. Being told "already backed
   * up" by a check that could not run is exactly the reassurance we are removing.
   */
  async _lastBackupMissingFrom() {
    const s = this.config.sync || {};
    const art = this._syncState?.artifacts;
    const local = this._localVaultCounts();
    const out = [];
    // Nothing recorded (a backup from before this existed) → nothing to check against.
    if (!art) return ['unknown'];

    if (s.local?.enabled) {
      const a = art.local, root = s.local.path;
      let ok = !!(a && root);
      // Whichever formats this destination is set to write, each has to be there.
      if (ok && s.local.folder !== false && !s.local.archiveOnly) {
        try {
          const dir = a.folder ? path.join(root, a.folder) : null;
          if (!dir || !fs.existsSync(dir)) ok = false;
          else {
            let files = 0, bytes = 0;
            const walk = (d) => {
              for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                const q = path.join(d, e.name);
                if (e.isDirectory()) walk(q);
                else if (e.name !== '.amelie-vault.json') { const st = fs.statSync(q); files++; bytes += st.size; }
              }
            };
            walk(dir);
            ok = files === local.files && bytes === local.bytes;
          }
        } catch (_) { ok = false; }
      }
      if (ok && (s.local.archive || s.local.archiveOnly)) {
        try {
          const st = a.archive ? fs.statSync(path.join(root, a.archive)) : null;
          ok = !!st && (a.archiveBytes == null || st.size === a.archiveBytes);
        } catch (_) { ok = false; }
      }
      if (!ok) out.push('local');
    }

    const scfg = this._sambaConfig();
    if (scfg && scfg.enabled && (scfg.folder !== false || scfg.archive || scfg.archiveOnly)) {
      const a = art.samba;
      let ok = !!a;
      const base = String(scfg.remoteSubPath || 'amelie/backup').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (ok && scfg.folder !== false && !scfg.archiveOnly) {
        try {
          const list = a.folder ? await this._smbJson(scfg, ['listr', base + '/' + a.folder], { timeout: 120000 }) : null;
          if (!Array.isArray(list)) ok = false;
          else {
            let files = 0, bytes = 0;
            for (const e of list) {
              if (e.dir) continue;
              const rel = String(e.path || '');
              if (!rel.startsWith('notes/') && !rel.startsWith('attachments/')) continue;   // skip .amelie-vault.json
              files++; bytes += Number(e.size) || 0;
            }
            ok = files === local.files && bytes === local.bytes;
          }
        } catch (_) { ok = false; }
      }
      if (ok && (scfg.archive || scfg.archiveOnly)) {
        try {
          const st = a.archive ? await this._smbJson(scfg, ['stat', base + '/' + a.archive], { timeout: 60000 }) : null;
          ok = !!(st && st.exists) && (a.archiveBytes == null || Number(st.size) === a.archiveBytes);
        } catch (_) { ok = false; }
      }
      if (!ok) out.push('samba');
    }

    if (s.webdav?.enabled && this.webdavClient && (s.webdav.folder !== false || s.webdav.archive || s.webdav.archiveOnly)) {
      const a = art.webdav;
      let ok = !!a;
      const root = '/' + String(s.webdav.remotePath || 'amelie/backup').replace(/^\/+|\/+$/g, '');
      if (ok && s.webdav.folder !== false && !s.webdav.archiveOnly) {
        try {
          const items = a.folder ? await this.webdavClient.getDirectoryContents(`${root}/${a.folder}`, { deep: true }) : null;
          if (!items) ok = false;
          else {
            let files = 0, bytes = 0;
            for (const it of items) {
              if (it.type !== 'file') continue;
              if (String(it.basename) === '.amelie-vault.json') continue;
              files++; bytes += Number(it.size) || 0;
            }
            ok = files === local.files && bytes === local.bytes;
          }
        } catch (_) { ok = false; }
      }
      if (ok && (s.webdav.archive || s.webdav.archiveOnly)) {
        try {
          const st = a.archive ? await this.webdavClient.stat(`${root}/${a.archive}`) : null;
          ok = !!st && (a.archiveBytes == null || Number(st.size) === a.archiveBytes);
        } catch (_) { ok = false; }
      }
      if (!ok) out.push('webdav');
    }
    return out;
  }

  _recordTwowayState() {
    const now = new Date().toISOString();
    // Also per destination kind, so Settings shows "Last sync" only for the destination that
    // actually synced — WebDAV's time must not appear on Samba (serekkr 08/12/2026).
    const kind = SyncManager._twowayTransport(this.config?.sync?.twoway) === 'webdav' ? 'webdav' : 'samba';
    const by = Object.assign({}, (this._syncState && this._syncState.lastTwowayAtByKind) || {}, { [kind]: now });
    this._updateSyncState({ lastTwowayAt: now, lastTwowayAtByKind: by });
  }

  // How long past due a run is, in ms. No record at all counts as overdue: it is
  // either a first run under this version or an unreadable file, and making one
  // extra copy is the safe way to be wrong.
  _overdueBy(stamp, minutes) {
    const at = Date.parse(this._syncState?.[stamp] || '');
    if (!Number.isFinite(at)) return { overdue: true, sinceMin: null };
    return { overdue: Date.now() - (at + minutes * 60 * 1000) >= 0,
             sinceMin: Math.round((Date.now() - at) / 60000) };
  }

  // The fixed clock time ("HH:MM") a DAILY backup should run at, or null when the
  // backup is on a plain interval instead. Set when the user picks "Daily" and an
  // hour in the Backup settings (sync.local.dailyTime). A missing/garbled value
  // falls back to the interval behaviour.
  // Daily clock time for a destination. Local and Remote keep SEPARATE times so one
  // can back up at 11:50 and the other at 20:00 (serekkr, 23/10/2026): local →
  // sync.local.dailyTime, remote → sync.remoteDailyTime (and if the remote one is
  // blank it falls back to the local time, so a remote still runs daily). A blank/bad
  // value means "not daily mode" → the interval behaviour. `which` defaults to local
  // so the old no-arg callers keep working.
  _backupDailyTime(which = 'local') {
    const s = this.config?.sync || {};
    const ok = (t) => (typeof t === 'string' && /^\d{1,2}:\d{2}$/.test(t)) ? t : null;
    if (which === 'remote') return ok(s.remoteDailyTime) || ok(s.local && s.local.dailyTime);
    return ok(s.local && s.local.dailyTime);
  }

  // Is this destination a backup target right now?
  _localBackupOn()  { const l = this.config?.sync?.local; return !!(l && l.enabled && l.path); }
  _remoteBackupOn() { const s = this.config?.sync || {}; return !!(s.webdav?.enabled || s.vpn?.enabled || s.samba?.enabled || s.sambaLan?.enabled); }

  // In daily-time mode: is today's backup due for this destination? True once today's
  // scheduled hour has passed AND no backup to THIS destination has run since it — so a
  // launch at 22:00 after a missed 18:00 still backs up today (serekkr, 22/10/2026),
  // and only ONCE per day per destination. Local and Remote are tracked apart
  // (lastBackupAtLocal / lastBackupAtRemote); a run with no per-destination stamp yet
  // (upgrade from the single-schedule version) counts as "never" → due once.
  _dailyBackupDue(which = 'local') {
    const m = /^(\d{1,2}):(\d{2})$/.exec(this._backupDailyTime(which) || '');
    if (!m) return false;
    const now = new Date();
    const scheduled = new Date(now);
    scheduled.setHours(+m[1], +m[2], 0, 0);
    if (now < scheduled) return false;                 // today's time not reached yet
    const key    = which === 'remote' ? 'lastBackupAtRemote'    : 'lastBackupAtLocal';
    const tryKey = which === 'remote' ? 'lastBackupTryAtRemote' : 'lastBackupTryAtLocal';
    // Count a failed ATTEMPT, not only a success: otherwise a destination that keeps
    // failing stays "due" and is retried on every 60 s poll (serekkr 11/11/2026). Gating
    // on the later of (last success, last attempt) means one try per scheduled slot even
    // when it fails — "Backup now" still forces a retry, and a later success re-advances it.
    const okAt  = Date.parse((this._syncState && this._syncState[key])    || '');
    const tryAt = Date.parse((this._syncState && this._syncState[tryKey]) || '');
    const at = Math.max(Number.isFinite(okAt) ? okAt : -Infinity,
                        Number.isFinite(tryAt) ? tryAt : -Infinity);
    if (!Number.isFinite(at)) return true;             // never attempted → due
    // Interval-aware so Weekly / Custom(N days) run every N days AT the set time, not
    // every day (serekkr, 29/10/2026). Daily (interval ≤ 1440) keeps the exact old
    // behaviour: due if the last run was before today's scheduled time.
    const intervalMin = this._backupIntervalMinutes();
    const threshold = intervalMin <= 1440
      ? scheduled.getTime()
      : scheduled.getTime() - (intervalMin - 1440) * 60000;
    return at < threshold;
  }

  // When the next automatic backup to `which` ('local' | 'remote') will run, in ms, or null
  // when that destination is off (serekkr 09/12/2026: hover on Daily/Weekly says the day and
  // hour). Same rules as the timers: in daily-time mode the first slot _dailyBackupDue would
  // accept (a slot already passed and not done → now, it runs within the minute); in
  // interval mode the next tick of the interval timer.
  // `ov` = { intervalMin, dailyTime } answers "what if": the frequency the pointer is on
  // in the dropdown, before it is saved (serekkr 09/12/2026: hover on Weekly).
  nextBackupAt(which = 'local', ov = null) {
    if (which === 'remote' ? !this._remoteBackupOn() : !this._localBackupOn()) return null;
    const now = Date.now();
    const ovIv = ov && Number.isFinite(+ov.intervalMin) && +ov.intervalMin > 0 ? +ov.intervalMin : null;
    const ovTime = ov && typeof ov.dailyTime === 'string' && /^\d{1,2}:\d{2}$/.test(ov.dailyTime) ? ov.dailyTime : null;
    const dailyOf = (w) => ovIv ? (ovIv >= 1440 ? (ovTime || this._backupDailyTime(w) || '12:00') : null) : this._backupDailyTime(w);
    const ivMin = () => ovIv ? Math.max(ovIv, SyncManager._MIN_BACKUP_INTERVAL) : this._backupIntervalMinutes();
    const anyDaily = ovIv ? dailyOf(which) : (this._backupDailyTime('local') || this._backupDailyTime('remote'));
    if (anyDaily) {
      const m = /^(\d{1,2}):(\d{2})$/.exec(dailyOf(which) || '');
      if (!m) return null;
      const key    = which === 'remote' ? 'lastBackupAtRemote'    : 'lastBackupAtLocal';
      const tryKey = which === 'remote' ? 'lastBackupTryAtRemote' : 'lastBackupTryAtLocal';
      const okAt  = Date.parse((this._syncState && this._syncState[key])    || '');
      const tryAt = Date.parse((this._syncState && this._syncState[tryKey]) || '');
      const last = Math.max(Number.isFinite(okAt) ? okAt : -Infinity, Number.isFinite(tryAt) ? tryAt : -Infinity);
      const iv = ivMin();
      const extra = iv <= 1440 ? 0 : (iv - 1440) * 60000;
      for (let d = 0; d < 400; d++) {
        const slot = new Date(now); slot.setDate(slot.getDate() + d); slot.setHours(+m[1], +m[2], 0, 0);
        if (!(last < slot.getTime() - extra)) continue;          // that slot is already covered
        return Math.max(slot.getTime(), now);                    // passed and not done → now
      }
      return null;
    }
    const min = ivMin() * 60000;
    const start = ovIv ? now : this._backupTimerStartedAt;   // a new frequency restarts the timer
    if (!start) return null;
    return start + Math.max(1, Math.ceil((now - start) / min)) * min;
  }

  // Two-way SYNC on a fixed clock time (sync.twoway.dailyTime "HH:MM"), mirroring the
  // daily backup: run once a day at that time, gated by lastTwowayAt (serekkr, 29/10/2026).
  _twowayDailyTime() {
    const v = this.config?.sync?.twoway?.dailyTime;
    return (typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v.trim())) ? v.trim() : '';
  }
  _twowayDailyDue() {
    const m = /^(\d{1,2}):(\d{2})$/.exec(this._twowayDailyTime());
    if (!m) return false;
    const now = new Date();
    const scheduled = new Date(now);
    scheduled.setHours(+m[1], +m[2], 0, 0);
    if (now < scheduled) return false;
    const at = Date.parse((this._syncState && this._syncState.lastTwowayAt) || '');
    if (!Number.isFinite(at)) return true;
    return at < scheduled.getTime();
  }

  // Stamp "a backup to this destination reached a conclusion now" — the global clock
  // (for interval catch-up) plus the per-destination clocks the daily schedule and the
  // "Ultimo backup" lines read. target null = both (a run that wrote everything).
  _stampBackupTime(target) {
    const now = new Date().toISOString();
    const patch = { lastBackupAt: now };
    if (!target || target === 'local')  patch.lastBackupAtLocal  = now;
    if (!target || target === 'remote') patch.lastBackupAtRemote = now;
    this._updateSyncState(patch);
  }

  // Stamp "an attempt to this destination CONCLUDED now" — success OR failure. The daily
  // scheduler gates on this so a destination that FAILS is retried once per scheduled slot
  // (e.g. once a day), not every 60 s poll (serekkr 11/11/2026: a WebDAV backup that kept
  // failing filed a "Backup failed" every minute all day). Kept apart from the success
  // stamp above, which the "Ultimo backup" line and the overdue/missing logic still read.
  _stampBackupTry(target) {
    const now = new Date().toISOString();
    const patch = {};
    if (!target || target === 'local')  patch.lastBackupTryAtLocal  = now;
    if (!target || target === 'remote') patch.lastBackupTryAtRemote = now;
    this._updateSyncState(patch);
  }

  /**
   * Is there an edit that no backup has copied yet? Compares the vault as it is now
   * against the fingerprint recorded by the last run that actually WROTE something
   * (`vaultSig` in sync-state.json, restored into `_lastBackupSig` at startup — a
   * skip deliberately leaves it alone, so it always describes a real copy).
   *
   * With no fingerprint at all, nothing has ever been copied: true for any vault
   * that holds something to copy (see below). Any error walking the vault answers
   * false — a catch-up is an optimisation, and the interval timer is still behind it.
   */
  _backupChangePending() {
    // No fingerprint at all means no run has ever WRITTEN anything — a skip stamps
    // `lastBackupAt` exactly like a real copy does, so the clock can read "ten minutes
    // ago" over a destination that is still empty. serekkr, 12→13/10/2026: Local was
    // switched on while the vault held only the welcome note, the forced first copy
    // skipped it (as it should), and then 794 notes went in. A whole day later
    // `~/Documents/amelie-backups` had never been created: every start read the clock
    // as recent and this question as "no", and the interval timer, which counts uptime,
    // restarted from zero each launch. So until something has actually been copied, a
    // copy is due for any vault that has something to copy — the same two states the
    // forced first copy declines are the only ones that stay quiet here.
    if (!this._lastBackupSig) return !this._vaultIsEmpty() && !this._vaultIsOnlyWelcome();
    try { return this._vaultSignature() !== this._lastBackupSig; }
    catch (_) { return false; }
  }

  // Runs missed while the app was closed, made up shortly after launch.
  //
  // The backup catch-up is NOT forced: an untouched vault still skips, so
  // restarting five times over an idle vault does not spend five of the keepLast
  // snapshots on identical copies. The two-way sync has no such shortcut — it has
  // to reach the remote to find out whether anything came in — so an overdue one
  // always runs.
  //
  // They run in SEQUENCE, never together: _busy() rejects a second run while one
  // is in flight ("Already syncing"), which would turn the loser into an error in
  // the bell. Awaiting the first is what keeps a slow backup from doing that to
  // the sync behind it.
  _CATCH_UP_DELAY_MS = 30000;
  _scheduleCatchUp() {
    this._cancelCatchUp();
    const jobs = [];

    if (this._anyBackupDestination() && (this._backupDailyTime('local') || this._backupDailyTime('remote'))) {
      // Fixed daily clock time, SEPARATE per destination: catch up TODAY's run for each
      // one whose hour has already passed and hasn't happened yet (app was off at the
      // scheduled time). Daily mode writes a copy at the set time EVERY day (force),
      // even if the vault is unchanged — the user wants one dated snapshot per day per
      // destination carrying that time (serekkr, 23/10/2026). _dailyBackupDue gates
      // each to once a day; the interval mode below keeps its skip-if-unchanged.
      if (this._localBackupOn() && this._dailyBackupDue('local')) {
        console.log(`[Sync] Daily LOCAL backup ${this._backupDailyTime('local')} passed, not done today — catching up`);
        jobs.push({ what: 'backup', run: () => this._localBackupOn() && this.runBackup({ force: true, manual: false, target: 'local' }) });
      }
      if (this._remoteBackupOn() && this._dailyBackupDue('remote')) {
        console.log(`[Sync] Daily REMOTE backup ${this._backupDailyTime('remote')} passed, not done today — catching up`);
        jobs.push({ what: 'backup', run: () => this._remoteBackupOn() && this.runBackup({ force: true, manual: false, target: 'remote' }) });
      }
      if (!jobs.length) console.log(`[Sync] Daily backup — nothing due yet / already done today`);
    } else if (this._anyBackupDestination()) {
      const min = this._backupIntervalMinutes();
      const { overdue, sinceMin } = this._overdueBy('lastBackupAt', min);
      // The clock alone is not enough to decide this, because a SKIPPED run writes
      // `lastBackupAt` exactly like a real copy does (see _runBackup — it has to, or
      // an untouched vault files a "backup skipped" on every single launch). So the
      // field means "the last time a run reached a conclusion", not "the last time
      // anything was copied", and a restart that lands inside the interval finds it
      // recent, schedules no catch-up, and starts the interval timer again from zero.
      // Restart more often than the interval — an app reinstalled six times in a
      // morning, or a laptop opened and closed — and the periodic run never arrives,
      // with a real edit sitting unsaved to any destination the whole time. Reported
      // 2026-09-20: a note written at 11:27 was still in no archive at 12:08, while
      // the state file said the last backup was 57 minutes ago.
      // So ask the other question too, the one that does not depend on the clock:
      // is there actually something to copy? A pending change means a copy is due
      // whatever the timestamp says. On a quiet vault the fingerprints match, no job
      // is queued, and the silence the skip-collapsing bought is kept.
      const pending = this._backupChangePending();
      if (overdue || pending) {
        console.log(overdue
          ? (sinceMin == null
              ? '[Sync] No record of a previous backup — catching up'
              : `[Sync] Last backup ${sinceMin} min ago, past the ${min} min interval — catching up`)
          : `[Sync] Vault changed since the last copy (last run ${sinceMin} min ago, under the ${min} min interval) — catching up`);
        jobs.push({ what: 'backup', run: () => this._anyBackupDestination() && this.runBackup({ manual: false }) });
      } else {
        console.log(`[Sync] Last backup ${sinceMin} min ago and the vault is unchanged — nothing to catch up`);
      }
    }

    if (this._twowayConfigured()) {
      if (this._twowayDailyTime()) {
        // Daily mode: catch up on open only if today's scheduled time has passed and
        // it hasn't run today (NOT on every launch like the interval mode would).
        if (this._twowayDailyDue()) {
          console.log(`[Sync] Daily two-way sync ${this._twowayDailyTime()} passed, not done today — catching up`);
          jobs.push({ what: 'twoway', run: () => this._twowayConfigured() && this.runTwoway({ manual: false }) });
        }
      } else {
        const min = this._twowayIntervalMinutes();
        const { overdue, sinceMin } = this._overdueBy('lastTwowayAt', min);
        if (overdue) {
          console.log(sinceMin == null
            ? '[Sync] No record of a previous two-way sync — catching up'
            : `[Sync] Last two-way sync ${sinceMin} min ago, past the ${min} min interval — catching up`);
          jobs.push({ what: 'twoway', run: () => this._twowayConfigured() && this.runTwoway({ manual: false }) });
        } else {
          console.log(`[Sync] Last two-way sync ${sinceMin} min ago — under the ${min} min interval, nothing to catch up`);
        }
      }
    }

    if (!jobs.length) return;
    this._catchUpTimer = setTimeout(async () => {
      this._catchUpTimer = null;
      for (const job of jobs) {
        // Re-checked at the moment it fires: the destination may have been
        // switched off during the wait.
        try { await job.run(); } catch (e) { console.error(`[Sync] catch-up ${job.what} failed:`, e && e.message); }
      }
    }, this._CATCH_UP_DELAY_MS);
  }

  _cancelCatchUp() {
    if (this._catchUpTimer) { clearTimeout(this._catchUpTimer); this._catchUpTimer = null; }
  }

  _stopTimers() {
    if (this._backupTimer) { clearInterval(this._backupTimer); this._backupTimer = null; }
    if (this._twowayTimer) { clearInterval(this._twowayTimer); this._twowayTimer = null; }
    if (this._twowayRetryTimer) { clearTimeout(this._twowayRetryTimer); this._twowayRetryTimer = null; }
  }

  // SMB/WebDAV passwords are stored encrypted at rest as { __sec } (OS keyring)
  // or { __enc } (app-level key when the keyring is unavailable) — see
  // credCrypto.js. Tolerant: the in-memory config may hold either the encrypted
  // object (loaded from disk) or a plaintext string (just set from the
  // renderer). Decrypt only at the point of use.
  _decSecret(v) {
    return require('../main/credCrypto').decSecret(v);
  }

  // Nextcloud/ownCloud "/remote.php/dav/files" needs the USERNAME segment to resolve
  // (…/dav/files/<user>). A URL saved without it 404s on every request (serekkr,
  // 23/10/2026: "backup failed invalid response 404 not found"). Append the username
  // when it's missing; a URL that already carries the segment (or any other endpoint)
  // is left untouched.
  static _webdavBaseUrl(rawUrl, username) {
    let u = String(rawUrl || '').trim().replace(/\/+$/, '');
    const user = username ? '/' + encodeURIComponent(String(username).trim()) : '';
    // Nextcloud/ownCloud vogliono …/remote.php/dav/files/<user>/ per le operazioni sui file.
    // Due casi da completare (serekkr 12/11/2026 — "Backup failed: 404 Not Found"):
    //  • …/remote.php/dav/files   → manca solo lo username  → aggiungi /<user>
    //  • …/remote.php/dav         → manca TUTTO /files/<user> → aggiungi /files/<user>
    // Un URL che già porta /files/<user> (o un endpoint qualsiasi non-Nextcloud) è lasciato
    // com'è. Il test connessione passava lo stesso perché il PROPFIND sulla radice DAV
    // esiste, ma i PUT nella cartella davano 404.
    if (user) {
      if (/\/remote\.php\/dav\/files$/i.test(u)) u += user;
      else if (/\/remote\.php\/dav$/i.test(u))  u += '/files' + user;
    }
    return u;
  }

  _openWebdav(url, cfg) {
    return require('./webdavClient').openWebdav(SyncManager._webdavBaseUrl(url, cfg.username), cfg, (v) => this._decSecret(v));
  }

  _setupWebDAV() {
    this._webdavSetupError = null;
    const cfg = this.config?.sync?.webdav;
    if (cfg?.enabled && cfg.url) {
      try {
        this.webdavClient = this._openWebdav(cfg.url, cfg);
        console.log('[Sync] WebDAV client initialized:', cfg.url);
      } catch (e) {
        console.error('[Sync] WebDAV init failed:', e);
        this.webdavClient = null;
        this._webdavSetupError = e;   // the backup reports it instead of skipping in silence
      }
    } else {
      this.webdavClient = null;
    }
  }

  _startAutoSync() {
    this._stopTimers();
    const s = this.config.sync || {};
    // Backup timer (one-way: local / WireGuard+Samba / WebDAV) on the backup
    // frequency (default hourly — a sensible backup cadence).
    const backupOn = (s.local?.enabled && s.local?.path) || s.vpn?.enabled || s.samba?.enabled || s.sambaLan?.enabled || s.webdav?.enabled;
    if (backupOn) {
      const daily = this._backupDailyTime('local') || this._backupDailyTime('remote');
      if (daily) {
        // Daily at a fixed clock time, SEPARATE per destination: poll every 60 s and run
        // each destination when ITS hour has passed and ITS backup hasn't happened today
        // (_dailyBackupDue gates each to once per day). Sequential (await) so the second
        // doesn't hit "Already syncing". 60 s = the backup lands within a minute of the
        // set time (serekkr wants 12:40 to mean 12:40, not up to 12:45).
        this._backupTimer = setInterval(async () => {
          if (this._localBackupOn()  && this._dailyBackupDue('local'))  await this.runBackup({ force: true, manual: false, target: 'local' });
          if (this._remoteBackupOn() && this._dailyBackupDue('remote')) await this.runBackup({ force: true, manual: false, target: 'remote' });
        }, 60 * 1000);
        console.log(`[Sync] Daily backup — local ${this._backupDailyTime('local') || '—'}, remote ${this._backupDailyTime('remote') || '—'} (checked every 60 s, each dest tried once per slot)`);
      } else {
        const min = this._backupIntervalMinutes();
        this._backupTimer = setInterval(() => this.runBackup(), min * 60 * 1000);
        this._backupTimerStartedAt = Date.now();   // for nextBackupAt() (hover in Settings)
        console.log(`[Sync] Backup every ${min} min`);
      }
    }
    // Two-way sync timer on its own (shorter) frequency. The remote folder comes
    // from the connection (smb.remoteSubPath) or a legacy local path/subPath.
    const twHasFolder = this._twowayRemoteFolder();
    if (s.twoway?.enabled && twHasFolder) {
      if (this._twowayDailyTime()) {
        // Daily two-way sync at a fixed clock time: poll every 60 s, run when the
        // hour has passed and it hasn't run today (gated by lastTwowayAt).
        this._twowayTimer = setInterval(async () => {
          if (this._twowayConfigured() && this._twowayDailyDue()) await this.runTwoway({ manual: false });
        }, 60 * 1000);
        console.log('[Sync] Daily two-way sync at', this._twowayDailyTime());
      } else {
        const min = this._twowayIntervalMinutes();
        this._twowayTimer = setInterval(() => this._twowayTick(), min * 60 * 1000);
        console.log(`[Sync] Two-way sync every ${min} min`);
      }
    }
  }

  _stopAutoSync() {
    this._stopTimers();
  }

  // True when encryption-at-rest is OFF and the vault is currently DECRYPTED on
  // disk ("plaintext while open"). Set by main on unlock / rest-mode change. In
  // this state ALL sync/backup is PAUSED so plaintext never leaves to the share —
  // the share stays encrypted. Syncing resumes once encryption-at-rest is back on.
  _syncPausedPlaintext() {
    if (this._plaintextOpen) { console.log('[Sync] paused: encryption-at-rest is OFF (vault plaintext while open) — keeping the share encrypted'); return true; }
    return false;
  }

  /**
   * Was the debounced push behind the old "realtime" option, which is gone: the
   * frequency now goes down to 30 seconds, and _twowayTick() is what carries
   * changes both ways at that cadence. Kept as a no-op because the main process
   * calls it from every edit, media drop and folder change.
   */
  scheduleSync() { /* no-op — see _twowayTick() */ }

  /**
   * One two-way tick. At 30 seconds a FULL pass every time would keep the remote
   * busy for nothing, so this asks two cheap questions first — did the vault
   * change, and did the remote folder change — and only runs the pass when one
   * of them says yes. The remote question is a single recursive listing, which
   * the pass itself would do first thing anyway.
   *
   * EVERY method answers it now. It used to be Samba and VPN only, and the other
   * two fell straight through to a full pass every tick: at the 30-second
   * cadence that is a deep PROPFIND and a whole diff every half minute against a
   * WebDAV server, for a vault nobody touched. WebDAV lists with the same call
   * the pass uses; the mounted folder is a walk of the disk.
   */
  async _twowayTick() {
    const tw = this.config.sync?.twoway;
    // Three gates: not configured, the vault is open in plaintext, or someone
    // else has the engine — either running (_busy) or holding the next slot for
    // a manual backup (_backupWaiting), which must not be queue-jumped by a
    // timer that comes round twice a minute.
    if (!tw?.enabled || this._plaintextOpen || this._backupWaiting || this._busy()) return;
    if (this._awaitingPassword && this.vaultCrypto?.closed()) return;   // nothing may move yet: do not even ask the server
    const localSig = this._vaultSignature();
    let remoteSig;
    try { remoteSig = await this._twowayRemoteSignature(); }
    catch (_) { return; }                       // remote unreachable → try again next tick
    if (remoteSig === null) return;             // nothing configured to sync with
    if (localSig === this._twLocalSig && remoteSig === this._twRemoteSig) return;   // nothing moved

    await this.runTwoway({ manual: false });
    // Remember what was seen BEFORE the pass, not after it: a note saved, or an edit
    // arriving from the phone, while the pass ran used to be recorded as already synced
    // and then waited for some other change (16/12/2026). What the pass itself moved
    // costs one more pass at the next tick, which finds nothing to do and settles.
    if (this._awaitingPassword) { this._twLocalSig = null; return; }   // it did not sync: once unlocked, the next tick does
    this._twLocalSig = localSig;
    this._twRemoteSig = remoteSig;
  }

  /**
   * Fingerprint of the two-way remote, by whichever method is in use.
   *
   * `null` means "nothing configured" — the tick then does nothing at all. A
   * THROW means the remote is unreachable, which is a DIFFERENT answer and must
   * stay one: treating an unreachable share as an empty listing would look
   * exactly like every file having been deleted on the other machine.
   */
  async _twowayRemoteSignature() {
    const tw = this.config.sync?.twoway || {};
    const transport = SyncManager._twowayTransport(tw);

    if (transport === 'webdav') {
      const w = tw.webdav || {};
      const url = String(w.url || '').trim();
      if (!url) return null;
      const client = this._openWebdav(url, w);
      const base = '/' + String(w.remotePath || 'amelie/sync').replace(/^\/+|\/+$/g, '');
      // Cheap first: one Depth:0 stat of the sync folder. Nextcloud (and most
      // servers) bubble any child change up into the folder's ETag, so an ETag
      // that matches last tick means nothing moved — skip the expensive recursive
      // PROPFIND and reuse the cached signature. _WEBDAV_FULL_EVERY forces a full
      // listing periodically regardless, covering servers that don't propagate.
      try {
        const st = await client.stat(base);
        const etag = st && (st.etag || (st.data && st.data.etag));
        this._twWdTicks = (this._twWdTicks || 0) + 1;
        const forceFull = this._twWdTicks % SyncManager._WEBDAV_FULL_EVERY === 0;
        if (etag && !forceFull && etag === this._twWdEtag && this._twWdSig !== undefined) {
          return this._twWdSig;                       // folder ETag unchanged → remote unchanged
        }
        const sig = this._remoteSignature(await this._webdavTwowayList(client, base));
        this._twWdEtag = etag || undefined;
        this._twWdSig = sig;
        return sig;
      } catch (_) {
        // No usable stat (folder absent yet, or a server without one): fall back to
        // the recursive listing — same answer as before, just not cheaper.
        const sig = this._remoteSignature(await this._webdavTwowayList(client, base));
        this._twWdSig = sig;
        return sig;
      }
    }

    if (transport === 'legacy') {
      // _syncTwoway rsyncs to <path>/amelie — fingerprint THAT, not the whole
      // mount, or unrelated files sitting beside it would fake a change every
      // tick and the cheap question would never save a thing.
      const root = tw.path || tw.subPath;
      if (!root) return null;
      const dir = path.join(root, 'amelie');
      // Not created yet is a real, empty state — not an unreachable one.
      if (!fs.existsSync(dir)) return this._remoteSignature({});
      const out = {};
      for (const f of this._getAllLocalFiles(dir, '')) {
        try { out[f.relPath] = fs.statSync(f.absPath).mtimeMs; } catch (_) {}
      }
      return this._remoteSignature(out);
    }

    const smb = this._twowaySambaConn();
    const base = String(smb?.remoteSubPath || tw.subPath || '').trim();
    if (!smb || !base) return null;
    return this._remoteSignature(await this._smbListRecursive(smb, base));
  }

  /** Stable fingerprint of a remote listing: every path with its mtime. */
  _remoteSignature(map) {
    const keys = Object.keys(map || {}).sort();
    return keys.length + '|' + keys.map(k => k + ':' + map[k]).join('|');
  }

  // How long a manual backup will wait for a run already in flight: longer than
  // any pass has a right to take, short enough that the button still answers.
  static get _TURN_WAIT_MS() { return 5 * 60 * 1000; }

  /** Wait for whatever is in flight to finish. True once the engine is free. */
  async _awaitTurn(maxWaitMs = SyncManager._TURN_WAIT_MS) {
    const until = Date.now() + maxWaitMs;
    while (this._busy() && Date.now() < until) {
      await new Promise(r => setTimeout(r, 250));
    }
    return !this._busy();
  }

  /**
   * Backup entry point.
   *
   * A SCHEDULED run that collides with a sync stands down, as it always has: it
   * costs one interval and the next one covers it.
   *
   * A MANUAL one WAITS. It used to be refused with "Already syncing", and that
   * was the entire answer the button gave — no copy, and the run gone until the
   * next hour. Against a remote slow enough that a two-way pass outlasts its own
   * 30-second timer the engine is never idle, so that was not the odd unlucky
   * press: it was every press, for a local .tar.gz that needs no network at all
   * (the 2026-09-10 report). `_backupWaiting` holds the next slot while we wait
   * so the two-way timer cannot take it first.
   */
  async runBackup({ force = false, manual = force, target = null } = {}) {
    if (!manual || !this._busy()) return await this._runBackup({ force, manual, target });
    this._backupWaiting = true;
    try {
      if (!await this._awaitTurn()) {
        return { success: false, error: 'Sincronizzazione ancora in corso: backup non eseguito. Riprova, oppure disattiva temporaneamente il sync.' };
      }
      return await this._runBackup({ force, manual, target });
    } finally {
      this._backupWaiting = false;
    }
  }

  // Scheduled backup (one-way: local → remote, plus WireGuard/WebDAV).
  // force=true (manual "Esegui backup ora") always runs; scheduled runs skip
  // when the vault hasn't changed since the last successful backup.
  // `manual` decides only the wording in the notifications bell, and defaults to
  // following `force` (the "Back up now" button is the usual forced run). The
  // first backup of a freshly enabled destination forces WITHOUT being manual —
  // nobody pressed anything — so it must be able to say so.
  // `target` ('local' | 'remote' | null): which destination(s) to write. The daily
  // schedule fires one destination at a time so each can run at its own hour; null
  // (manual button, interval mode) writes every enabled destination as before.
  async _runBackup({ force = false, manual = force, target = null } = {}) {
    if (this._syncPausedPlaintext()) return { success: false, skipped: true, plaintextOpen: true, error: 'Cifratura a riposo disattivata: backup in pausa per non esporre i file in chiaro. Riattiva "Cifra i file a riposo".' };
    if (this._busy()) return { success: false, error: 'Already syncing' };
    // No enabled destination → don't pretend "backup complete". Tell the user.
    const s = this.config.sync || {};
    const anyEnabled = !!((s.local?.enabled && s.local?.path) || this._sambaConfig() || s.webdav?.enabled);
    if (!anyEnabled) {
      this._setStatus('idle');
      return { success: false, noDestination: true,
        error: 'Nessuna destinazione di backup attiva: attivane una (Locale, Samba, VPN o WebDAV) nelle impostazioni Backup.' };
    }
    // A destination is on, but NO FORMAT is selected, so every enabled one would
    // run and write nothing. Same rule as "no destination" right above: don't
    // pretend "backup complete". This is reachable without ever choosing it —
    // importing a VPN config clears the format toggles, which are global, so a
    // Local destination configured long before can be left armed with no format
    // (serekkr, 2026-10-09: local on, folder+archive off, every run reporting
    // ok while `~/Documents/amelie-backups` stayed empty for a day).
    // The Samba branch in _runBackupInner skips quietly on the same state because
    // THERE it is a deliberate "no backup content over this link"; here it is the
    // whole run writing nothing, which the user has to be told about.
    const writesSomething = (d) => !!d && (d.folder !== false || !!d.archive || !!d.archiveOnly);
    const sc = this._sambaConfig();
    const anyFormat = (s.local?.enabled && s.local?.path && writesSomething(s.local))
      || (s.webdav?.enabled && writesSomething(s.webdav))
      || (sc?.enabled && writesSomething(sc));
    if (!anyFormat) {
      this._setStatus('idle');
      return { success: false, noFormat: true,
        error: 'Nessun formato di backup selezionato: accendi "Backup normale (cartella)" oppure "Backup archiviato (.tar.gz)" nelle impostazioni Backup.' };
    }
    // An empty vault is never copied — forced or not. See _vaultIsEmpty.
    if (this._vaultIsEmpty()) {
      console.log('[Sync] Vault empty — nothing to back up');
      // Said once for the scheduled passes (same collapsing as "unchanged"), every
      // time for a press of the button.
      if (manual || !this._emptyBackupNotified) {
        if (!manual) this._emptyBackupNotified = true;
        this._setStatus('ok', null, { op: 'backup', manual: !!manual, unchanged: true, empty: true, target: target || null });
      }
      // Moves the clock like any skip, or every app start would find a backup
      // overdue and say it again.
      this._stampBackupTime(target);
      return { success: true, skipped: true, empty: true };
    }
    // Nothing in the vault but the welcome note the app wrote itself: there is nothing
    // of the user's to copy yet. Every AUTOMATIC run skips it in silence — the first
    // copy after switching a destination on, the scheduled pass, and the catch-up that
    // fires at the next start because there is "no record of a previous backup".
    // Pressing "Back up now" still copies: that one was asked for.
    // (Not with the empty-vault branch above: that one SAYS "nothing to back up",
    // which here would be a notification about the app's own welcome note.)
    if (!manual && this._vaultIsOnlyWelcome()) {
      console.log('[Sync] Only the welcome note in the vault — nothing of the user\'s to back up yet');
      // The clock moves like any other skip, or every start would find a backup
      // overdue and come straight back here.
      this._stampBackupTime(target);
      this._setStatus('idle');
      return { success: true, skipped: true, onlyWelcome: true };
    }
    this._emptyBackupNotified = false;
    const sig = this._vaultSignature();
    if (!force && this._lastBackupSig && sig === this._lastBackupSig) {
      // Someone pressing the button is asking whether the copy is THERE, not
      // whether the vault changed. Go and look before refusing them: an unchanged
      // vault means the newest snapshot must hold exactly the files the vault
      // holds, so a destination that does not is one the copy never reached.
      // The scheduled passes keep the cheap answer — they run unattended, a
      // network hiccup would make them copy everything for nothing, and the next
      // real edit brings a missing destination back anyway.
      if (manual) {
        const missing = await this._lastBackupMissingFrom().catch(() => ['unknown']);
        if (missing.length) {
          console.log('[Sync] Vault unchanged, but the last copy is missing from: ' + missing.join(', ') + ' — backing up anyway');
          this._skipNotified = false;
          return await this._doBackup(sig, { manual, reason: 'missing', target });
        }
      }
      console.log('[Sync] Vault unchanged — automatic backup skipped');
      // Say so, once. A skip used to be entirely silent, which is indistinguishable
      // from a backup that never ran at all — the question this answers is "why is
      // there nothing new on the share?". Only the FIRST of a run of skips is
      // reported: an app left open all day over an untouched vault would otherwise
      // file the same line every hour and bury everything else in the bell.
      // A press of "Back up now" always gets an answer: the collapsing exists to
      // keep the hourly passes from filling the bell, and someone who just pushed
      // a button is owed a reply every time.
      if (manual || !this._skipNotified) {
        if (!manual) this._skipNotified = true;
        this._setStatus('ok', null, { op: 'backup', manual: !!manual, unchanged: true, target: target || null });
      }
      // A skip IS a run that reached a conclusion, so it moves the clock. Only
      // _recordBackupState used to, i.e. only a real copy — so once the vault had
      // been quiet for longer than the interval, `lastBackupAt` froze at the last
      // copy and EVERY app start found the backup overdue, ran the catch-up, found
      // nothing to do and filed another "Backup skipped". Open the app five times
      // in an hour and you got five of them, on an hourly schedule.
      // Only the time is written: vaultSig, dests and artifacts still describe the
      // last real copy, which is what "Back up now" goes and verifies.
      this._stampBackupTime(target);
      return { success: true, skipped: true, unchanged: true };
    }
    this._skipNotified = false;
    return await this._doBackup(sig, { manual, forced: force, target });
  }

  /** The copy itself, shared by a normal run and by one the verification forced. */
  async _doBackup(sig, { manual = false, forced = false, reason = null, target = null } = {}) {
    // Same rule as the two-way pass: a backup running every half minute must
    // not narrate itself in the bell. Manual runs and failures always do.
    const meta = { op: 'backup', manual: !!manual, target: target || null,
                   quiet: !manual && this._quietInterval(this._backupIntervalMinutes()) };
    this._setStatus('syncing', null, meta);
    this._progress({ op: 'backup', phase: 'running' });
    console.log('[Sync] Backup run...', forced ? '(forced)' : (reason === 'missing' ? '(copy was missing)' : ''));
    try {
      const results = await this._runBackupInner(target);
      this.lastSync = new Date().toISOString();
      // A destination that failed (e.g. Samba mount) is recorded as { error }
      // inside results without aborting the others. Surface those so the UI
      // doesn't report "complete" when a target actually failed.
      const errs = [];
      // Named as the user knows them (Settings), not by the internal key: "samba: …"
      // read like a log line.
      const DEST_NAME = { webdav: 'WebDAV', webdavArchive: 'WebDAV', samba: 'Samba', local: 'Local' };
      for (const [dest, r] of Object.entries(results)) {
        if (r && typeof r === 'object' && r.error) errs.push(`${DEST_NAME[dest] || dest}: ${r.error}`);
      }
      if (errs.length) {
        const msg = errs.join(' · ');
        this._setStatus('error', msg, meta);
        return { success: false, error: SyncManager._publicError(msg), results, lastSync: this.lastSync };
      }
      this._lastBackupSig = sig;   // remember success → skip next time if unchanged
      this._recordBackupState(sig, results, target);   // when, and what was written where
      // Tell the renderer WHICH destinations were written, so the notification can
      // name them. "Backup completed" alone is ambiguous when more than one
      // destination exists: a run that only wrote the local folder looked exactly
      // like one that also reached the share.
      meta.dests = SyncManager._writtenDests(results).map(d => (d === 'samba' && this._sambaConfig()?.kind === 'nfs' ? 'nfs' : d));
      this._setStatus('ok', null, meta);
      return { success: true, results, lastSync: this.lastSync, remade: reason === 'missing' || undefined };
    } catch (e) {
      console.error('[Sync] Backup failed:', e);
      this._setStatus('error', e.message, meta);
      return { success: false, error: SyncManager._publicError(e.message) };
    } finally {
      // Record that an attempt to THIS target concluded (success or failure), so the daily
      // scheduler won't re-fire it on the next 60 s poll — at most one try per slot.
      this._stampBackupTry(target);
      this._progress({ op: 'backup', final: true, total: 1 });
    }
  }

  /**
   * Fingerprint of WHERE a backup writes: which destinations are enabled, the
   * target each one points at, and the formats requested (a dated folder and/or
   * a .tar.gz). Compared across a config reload to decide whether the
   * "vault unchanged → skip" shortcut still covers what is now configured:
   * turning on a share, repointing one at another folder, or asking for the
   * archive alongside the folder all mean the previous run's output no longer
   * does. Deliberately ignores everything else in the config (frequency, how
   * many copies to keep, two-way sync) — those don't change what gets written.
   */
  _backupDestSignature(cfg) {
    const s = (cfg && cfg.sync) || {};
    const l = s.local || {}, w = s.webdav || {}, v = s.vpn || {}, sa = s.samba || {};
    const sl = SyncManager._asShare(s.sambaLan) || {};
    const smb = v.smb || {};
    const fmt = (d) => [d.folder !== false, !!d.archive, !!d.archiveOnly];
    return JSON.stringify([
      !!l.enabled, l.path || '', fmt(l),
      !!w.enabled, w.url || '', w.remotePath || '', fmt(w),
      !!v.enabled, smb.ip || v.peerIp || '', smb.share || '', smb.path || v.remotePath || '', fmt(v),
      !!sa.enabled, sa.host || sa.ip || '', sa.share || '', sa.remoteSubPath || '',
      !!sl.enabled, sl.host || sl.ip || '', sl.share || '', sl.remoteSubPath || '', fmt(sl),
    ]);
  }

  /**
   * One string per ENABLED destination, describing what it writes and where.
   * Comparing two of these lists tells whether the backup gained somewhere new
   * to write (a destination switched on, repointed, or asked for another format)
   * as opposed to merely losing one or being reconfigured in ways that don't
   * change its output.
   */
  _enabledDestTargets(cfg) {
    const s = (cfg && cfg.sync) || {};
    const out = [];
    const fmt = (d) => `folder=${d.folder !== false}:archive=${!!d.archive}:only=${!!d.archiveOnly}`;
    const l = s.local || {}, w = s.webdav || {}, v = s.vpn || {}, sa = s.samba || {};
    const sl = SyncManager._asShare(s.sambaLan) || {};
    if (l.enabled) out.push(`local|${l.path || ''}|${fmt(l)}`);
    if (w.enabled) out.push(`webdav|${w.url || ''}|${w.remotePath || ''}|${fmt(w)}`);
    if (sl.enabled) out.push(`samba|${sl.host || sl.ip || ''}|${sl.share || ''}|${sl.remoteSubPath || ''}|${fmt(sl)}`);
    if (v.enabled) {
      const smb = v.smb || {};
      out.push(`samba|${smb.ip || v.peerIp || ''}|${smb.share || ''}|${smb.path || v.remotePath || ''}|${fmt(v)}`);
    } else if (sa.enabled) {
      out.push(`samba|${sa.host || sa.ip || ''}|${sa.share || ''}|${sa.remoteSubPath || ''}|${fmt(v)}`);
    }
    return out;
  }

  /**
   * Which destinations actually WROTE in this run, as stable keys the renderer
   * turns into names ('local' | 'samba' | 'webdav'). A destination that was
   * skipped (e.g. Samba with both backup formats off) or returned an empty
   * result wrote nothing, so it must not be named — the notification would
   * otherwise claim a copy that doesn't exist.
   */
  static _writtenDests(results) {
    const wrote = (r) => !!r && !r.error && !r.skipped
      && (typeof r !== 'object' || Object.keys(r).length > 0);
    const out = [];
    if (wrote(results.local)) out.push('local');
    if (wrote(results.webdav) || wrote(results.webdavArchive)) out.push('webdav');
    if (wrote(results.samba)) out.push('samba');
    return out;
  }

  /**
   * Cheap fingerprint of the vault: file count + total size + newest mtime.
   * Any add/edit/delete changes it. Used to skip redundant scheduled backups.
   */
  _vaultSignature() {
    let count = 0, size = 0, maxMtime = 0;
    const walk = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else { try { const st = fs.statSync(p); count++; size += st.size; if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs; } catch (_) {} }
      }
    };
    walk(this.notesDir);
    // Attachments count as the vault changing. The backup copies them (putdir of
    // attachmentsDir alongside notes), but the fingerprint used to describe the
    // notes alone — so a batch of photos or recordings added without touching a
    // single note left the fingerprint identical, every scheduled run skipped,
    // and those files reached no destination until some note happened to change.
    walk(this.attachmentsDir);
    // Same reasoning for ToDo: a reminder added/edited without touching a note
    // must move the fingerprint, or the two-way tick would skip and never push it.
    walk(this.todoDir);
    return `${count}:${size}:${Math.round(maxMtime)}`;
  }

  // Scheduled two-way sync (read remote + update local + push).
  // `manual` distinguishes the toolbar Sync button from the scheduled run — only
  // the label in the notifications bell depends on it.
  async runTwoway({ manual = false, _retry = 0 } = {}) {
    if (this._syncPausedPlaintext()) return { success: false, skipped: true, plaintextOpen: true, error: 'Cifratura a riposo disattivata: sync in pausa per non esporre i file in chiaro sullo share. Attiva "Cifra i file a riposo" nelle impostazioni Vault per sincronizzare.' };
    if (this._busy()) return { success: false, error: 'Already syncing' };
    // A manual backup holding the next slot gets it — see runBackup.
    if (!manual && this._backupWaiting) return { success: false, error: 'Backup waiting' };
    if (!this.config.sync?.twoway?.enabled) return { success: false, error: 'Two-way disabled' };
    // Any pass that actually starts replaces a retry still waiting (see the catch below).
    if (this._twowayRetryTimer) { clearTimeout(this._twowayRetryTimer); this._twowayRetryTimer = null; }
    // An empty vault is not synced: against recorded baselines it would delete
    // the whole remote folder, and pulling it back undoes a fresh start. See
    // _vaultIsEmpty. Announced once for the timer passes, every time when pressed.
    if (this._vaultIsEmpty()) {
      console.log('[Sync] Vault empty — nothing to sync');
      if (manual || !this._emptyTwowayNotified) {
        if (!manual) this._emptyTwowayNotified = true;
        this._setStatus('ok', null, { op: 'twoway', manual: !!manual, unchanged: true, empty: true });
      }
      return { success: true, skipped: true, empty: true };
    }
    this._emptyTwowayNotified = false;
    // `quiet` rides along so the renderer can keep the bell shut for passes that
    // run every half minute — a line twice a minute is noise. An hourly pass, or
    // one the user asked for, is worth saying. A FAILING run always speaks.
    const meta = { op: 'twoway', manual: !!manual,
                   quiet: !manual && this._quietInterval(this._twowayIntervalMinutes()) };
    this._setStatus('syncing', null, meta);
    console.log('[Sync] Two-way run...');
    this._progress({ op: 'twoway', phase: 'listing', manual: !!manual });
    this._twowayLog = null;
    let moved = 0;
    const sigBefore = this._vaultSignature();
    try {
      const twoway = await this._syncTwoway();
      // The vault the server is known to match, for syncBeforeQuit(). Taken BEFORE the
      // pass, so an edit made while it ran still counts as unsent; a pass that wrote
      // here leaves it unknown.
      this._twCleanSig = (twoway && (twoway.awaitingPassword || twoway.downloaded || twoway.deleted || twoway.conflicts)) ? null : sigBefore;
      moved = (twoway && ((twoway.uploaded || 0) + (twoway.downloaded || 0) + (twoway.deleted || 0))) || 0;
      this.lastSync = new Date().toISOString();
      this._recordTwowayState();   // so the next start knows if one is overdue
      // Name where it synced, as a backup names what it wrote to. One remote at a
      // time here, so it is whichever transport the two-way is set to use.
      meta.dests = [this.config.sync?.twoway?.transport === 'webdav' ? 'webdav' : this._twowaySambaCandidate()?.kind === 'nfs' ? 'nfs' : 'samba'];
      // Nothing moved either way: say so, as a backup that found nothing to copy
      // does ("…skipped because nothing changed"). An automatic pass says it once
      // per quiet stretch, like the backup's skip, so an idle vault does not file
      // the same line at every pass.
      // What this pass changed ON THIS COMPUTER, so the renderer can refresh a note
      // you are LOOKING AT instead of leaving the old text on screen until you walk
      // to another note and come back (serekkr, 13/10/2026). Paths are relative to
      // notes/, which is what a tab carries. A conflict counts too: when the remote
      // wins, the file under the canonical name is replaced as well. Read HERE,
      // before _saveTwowayReport — that one consumes the log. A first pass can pull
      // hundreds; past 300 nothing is listed and the renderer re-reads the few notes
      // it has open instead, which is cheaper than sending the lot through IPC.
      const _down = (this._twowayLog || [])
        .filter(e => (e[0] === 'down' || e[0] === 'conflict') && String(e[1] || '').startsWith('notes/'))
        .map(e => String(e[1]).slice('notes/'.length));
      if (_down.length > 300) meta.refreshAll = true;
      else if (_down.length) meta.refreshed = _down;
      // The report of what it did: the bell shows its totals and opens it.
      const report = this._saveTwowayReport({ manual, dests: meta.dests });
      if (report) meta.report = report;
      if (!moved && !(twoway && twoway.conflicts)) {
        meta.unchanged = true;
        if (!manual) { if (this._twowaySkipNotified) meta.quiet = true; else this._twowaySkipNotified = true; }
      } else {
        this._twowaySkipNotified = false;
      }
      this._setStatus('ok', null, meta);
      this._progress({ op: 'twoway', final: true, total: moved });
      // The message after a press says the same numbers as the bell.
      const n = report && report.counts;
      const shown = n ? { ...twoway, uploaded: n.up, downloaded: n.down, deleted: n.delRemote + n.delLocal, conflicts: n.conflict } : twoway;
      return { success: true, results: { twoway: shown }, lastSync: this.lastSync };
    } catch (e) {
      this._progress({ op: 'twoway', final: true, total: 0, error: true });
      console.error('[Sync] Two-way failed:', e);
      // A pass can fail half-way: what it did do still gets a report.
      const report = this._saveTwowayReport({ manual, error: SyncManager._publicError(e.message) });
      if (report) meta.report = report;
      if (e.heldDeletes) meta.heldDeletes = e.heldDeletes;
      // Network not there YET (e.g. 21/12/2026 09:07, just after the PC woke: DNS
      // EAI_AGAIN, fine 15 min later): an automatic pass retries after 30 s and then
      // 60 s before saying "sync failed". Only network faults — a wrong password or a
      // missing folder speaks at once — and never a pass you pressed. Any other pass
      // that starts in the meantime cancels the retry.
      const delays = SyncManager.TWOWAY_RETRY_DELAYS_MS;
      if (!manual && _retry < delays.length && !e.heldDeletes && SyncManager._isNetworkFault(e.message)) {
        console.warn(`[Sync] Two-way: network not reachable, retry ${_retry + 1}/${delays.length} in ${delays[_retry] / 1000} s`);
        this._setStatus('idle', null, meta);
        this._twowayRetryTimer = setTimeout(() => {
          this._twowayRetryTimer = null;
          this.runTwoway({ manual: false, _retry: _retry + 1 }).catch(() => {});
        }, delays[_retry]);
        return { success: false, retrying: true, error: SyncManager._publicError(e.message) };
      }
      this._setStatus('error', e.message, meta);
      return { success: false, error: SyncManager._publicError(e.message) };
    }
  }

  // Longest Amelie stays alive, windowless, to finish the closing sync.
  static get QUIT_SYNC_MAX_MS() { return 60 * 1000; }

  /**
   * One last two-way pass when Amelie closes, only if the vault changed since the last
   * good one. The timer dies with the app: on 27/12/2026 a PDF added at 12:03 reached the
   * server at 14:33, when Amelie was next opened, and the phone could not have it before.
   *
   * NOT an upload per edit (serekkr: too many writes on the server): one pass per close.
   * Nothing to send → no request at all. A fixed daily time stays the user's choice.
   * Runs with no window, so a mass delete is answered 'cancel' and nothing is deleted.
   * Never throws, never outlasts `maxMs`; what did not go up goes at the next start.
   */
  async syncBeforeQuit({ maxMs = SyncManager.QUIT_SYNC_MAX_MS } = {}) {
    this._stopAutoSync();
    this._cancelFirstBackup();
    this._cancelCatchUp();
    const due = () => !!this.config?.sync?.enabled && this._twowayConfigured() && !this._twowayDailyTime()
      && !this._plaintextOpen && !this._vaultIsEmpty() && this._vaultSignature() !== this._twCleanSig;
    let timer = null;
    try {
      if (!due()) return { ran: false };
      const run = (async () => {
        // A pass already in flight may be sending the very change: let it end, look again.
        if (!(await this._awaitTurn(maxMs))) return { ran: false, timeout: true };
        if (!due()) return { ran: false };
        console.log('[Sync] Closing: sending the last changes...');
        // No retry timers: there is no later for this process.
        const r = await this.runTwoway({ manual: false, _retry: SyncManager.TWOWAY_RETRY_DELAYS_MS.length });
        return { ran: true, success: !!r.success, error: r.error };
      })();
      const limit = new Promise(r => { timer = setTimeout(() => r({ ran: true, success: false, timeout: true }), maxMs); });
      return await Promise.race([run, limit]);
    } catch (e) {
      console.error('[Sync] Closing sync failed:', e);
      return { ran: true, success: false, error: e.message };
    } finally { if (timer) clearTimeout(timer); }
  }

  /**
   * Normalize the WireGuard/Samba backup destination into a single shape.
   * The settings UI saves it under `sync.vpn` (with `vpn.smb.*`), while the
   * backup engine works in terms of a `samba` config. Support both, preferring
   * an explicit `sync.samba` if present, else mapping from `sync.vpn`.
   * Returns null when not enabled.
   */
  /**
   * Make the WireGuard tunnel follow the backup WireGuard flag — entirely via
   * NetworkManager:
   *   - option ON  → if the share isn't reachable, bring up the Amelie NM
   *                  connection (NM autoconnect usually already did it).
   *   - option OFF → bring the Amelie NM connection down.
   */
  /**
   * Which transport two-way sync uses: 'webdav' | 'samba' (a share on a network
   * we can already reach — no tunnel, ever) | 'vpn' (the same share through a
   * WireGuard/OpenVPN tunnel).
   *
   * Configs written before the two were split stored the VPN transport under
   * the name 'samba' — the name the LAN transport now carries. They are told
   * apart by `useWireGuard`, which those configs always saved alongside it, so
   * an existing VPN setup keeps its tunnel instead of quietly losing it.
   * The renderer's twowayTransportOf() must agree with this.
   */
  static _twowayTransport(tw) {
    const t = (tw && tw.transport) || '';
    if (t === 'webdav') return 'webdav';
    if (t === 'vpn')    return 'vpn';
    if (t === 'samba')  return (tw && tw.useWireGuard === false) ? 'samba' : 'vpn';
    // Nothing recorded: the oldest shapes. Either an early WireGuard setup that
    // only ever set the flag, or the bidirectional rsync against a mounted
    // folder — which must keep taking its own path, not be read as a share.
    return (tw && tw.useWireGuard) ? 'vpn' : 'legacy';
  }

  async ensureVpnTunnel() {
    const scfg = this._sambaConfig();
    const tw = this.config.sync?.twoway;
    // The tunnel should be up whenever EITHER the backup WG flag OR the two-way
    // sync flag (with a WG+Samba connection) is on — toggling the flag is what
    // activates the tunnel.
    // Only the VPN transport wants a tunnel — the LAN one must never raise one.
    const twoWantsUp = !!(tw && tw.enabled && SyncManager._twowayTransport(tw) === 'vpn' && this._twowaySambaConn());
    // A backup destination with BOTH formats off has nothing to write — don't
    // bring the tunnel up just for it (only two-way sync would, above).
    const backupHasContent = !!(scfg && !(scfg.folder === false && !scfg.archive && !scfg.archiveOnly));
    const wantUp = !!((scfg && scfg.enabled && scfg.useWireGuard && backupHasContent) || twoWantsUp);
    try {
      const { WireGuardManager } = require('./wireguardManager');
      // The "use the VPN only for sync" flag and the addresses it lets through,
      // read before any activation — every one goes through applySyncOnlyRouting.
      WireGuardManager.syncOnly = { enabled: !!this.config.sync?.vpn?.syncOnly, hosts: this._vpnSyncOnlyHosts() };
      const wg = new WireGuardManager();
      wg.loadSavedConf();
      // Flag or share changed while the tunnel is up: apply now, and reconnect so
      // the routes move — a modify alone only takes effect at the next activation.
      const active = await wg.nmActiveAmelie();
      if (active && ['set', 'reset'].includes(await wg.applySyncOnlyRouting(active))) {
        try { await wg._nmDown(); } catch (_) {}
      }
      // THE FLAG COMMANDS THE TUNNEL, in both directions: flag on → up (when
      // needed), flag off → down. Amelie's NM connections are imported with
      // autoconnect=no, so a down sticks (no flapping — the old reason for
      // never auto-downing no longer applies).
      if (wantUp) {
        // Bring the tunnel up ONLY if the share isn't reachable directly. On the
        // share's own LAN (e.g. at home) the direct route is used and the tunnel
        // stays down — routing LAN traffic through the VPN would hairpin out and
        // back (drastically slower, large uploads time out). Off its LAN (e.g. at
        // work) the share isn't directly reachable, so the tunnel comes up.
        const host = (scfg && (scfg.host || scfg.ip)) || (twoWantsUp && (() => { const c = this._twowaySambaConn(); return c && (c.host || c.ip); })());
        const mode = await wg.ensureBestPath(host || null);
        console.log('[Sync] VPN tunnel: path →', mode);
      } else {
        // Flag off → the VPN must be OFF (only touches amelie-named connections).
        const downed = await wg._nmDown();
        if (downed) console.log('[Sync] VPN tunnel: flag off → brought down');
      }
    } catch (e) {
      console.warn('[Sync] ensureVpnTunnel:', e.message);
    }
  }

  /**
   * Every share address that may travel through Amelie's VPN: the backup's VPN
   * destination and the two-way's VPN connection. These, and only these, are
   * routed into the tunnel when "use the VPN only for sync" is on.
   */
  _vpnSyncOnlyHosts() {
    const s = this.config.sync || {};
    const out = [];
    const add = (h) => { h = String(h || '').trim(); if (h && !out.includes(h)) out.push(h); };
    add(s.vpn?.smb?.ip); add(s.vpn?.peerIp);
    if (s.samba && s.samba.useWireGuard !== false) add(s.samba.host || s.samba.ip);
    const tw = s.twoway;
    if (tw && SyncManager._twowayTransport(tw) === 'vpn') {
      const c = this._twowaySambaConn();
      if (c) add(c.host || c.ip);
    }
    return out;
  }

  /**
   * A remote share saved as NFS is a folder the system has mounted; everything that works on
   * a Samba share works on it through _smb. Its folder stands in for the share's name, so
   * each folder keeps its own sync memory. The Samba fields beside it stay as they were.
   */
  static _asShare(o) {
    return o && o.kind === 'nfs' ? { ...o, host: 'nfs', ip: 'nfs', share: o.nfsDir || '', username: '', password: '' } : o;
  }

  _sambaConfig() {
    const s = this.config.sync || {};
    // Samba destination WITHOUT a VPN (own settings section): the share is on a
    // network we can already reach, so no tunnel is ever raised for it —
    // `useWireGuard: false` sends _runBackupInner straight to _syncSamba, and
    // keeps ensureVpnTunnel from bringing a tunnel up on its behalf. Checked
    // FIRST: only one remote destination can be enabled at a time.
    if (s.sambaLan && s.sambaLan.enabled) {
      const r = { ...SyncManager._asShare(s.sambaLan), useWireGuard: false };
      r.host = r.host || r.ip;
      r.ip   = r.ip   || r.host;
      r.password = this._decSecret(r.password);
      return r;
    }
    // The legacy `sync.samba` mirror holds only the connection — the backup
    // MODE prefs (folder snapshot / .tar.gz archive) live under sync.vpn.
    // Merge them in, or the toggles would be silently ignored on this path.
    if (s.samba && s.samba.enabled) {
      const v = s.vpn || {};
      const r = { folder: v.folder, archive: !!v.archive, archiveOnly: !!v.archiveOnly, ...s.samba };
      r.password = this._decSecret(r.password);
      return r;
    }
    const v = s.vpn;
    if (v && v.enabled) {
      const smb = v.smb || {};
      return {
        enabled:      true,
        useWireGuard: true,                         // the "vpn" destination = Samba over WireGuard
        host:         smb.ip || v.peerIp,
        ip:           smb.ip || v.peerIp,
        share:        smb.share,
        remoteSubPath: smb.path || v.remotePath || 'amelie/backup',
        username:     smb.username,
        password:     this._decSecret(smb.password),
        folder:       v.folder,            // false = folder snapshot OFF
        archive:      !!v.archive,
        archiveOnly:  !!v.archiveOnly,
        keepLast:     parseInt(v.keepLast) || parseInt(s.local?.keepLast) || 5,
      };
    }
    return null;
  }

  // Which stored connection two-way sync would use, BEFORE the password is
  // decrypted. Split out from _twowaySambaConn so "is there anywhere to sync
  // with" can be answered without a trip to the keyring on every reload, every
  // catch-up and every tick — and, more to the point, so it is answered by the
  // SAME selection the pass makes instead of a parallel chain of fallbacks.
  _twowaySambaCandidate() {
    const s = this.config.sync || {};
    const tw = s.twoway || {};
    // The Samba (LAN) method keeps its OWN share (twoway.smbLan) so it and the
    // VPN method can point at different servers. Everything else is unchanged.
    const lan = SyncManager._twowayTransport(tw) === 'samba' ? SyncManager._asShare(tw.smbLan) : null;
    if (lan && lan.kind === 'nfs') return lan;      // never another share in its place
    return (lan && (lan.host || lan.ip) ? lan : null)
      || tw.smb
      || (s.samba && (s.samba.host || s.samba.ip) ? s.samba : null)
      || (s.vpn && s.vpn.smb ? { ...s.vpn.smb, host: s.vpn.smb.ip || s.vpn.peerIp, ip: s.vpn.smb.ip || s.vpn.peerIp } : null);
  }

  // Samba connection used by TWO-WAY sync. Independent from the backup: prefer a
  // dedicated `sync.twoway.smb` (set up from the Sync tab, no backup enabled),
  // then fall back to the backup's Samba/VPN connection (legacy/shared setups).
  // Only needs host/share/credentials — no "enabled" flag required.
  _twowaySambaConn() {
    const tw = this.config.sync?.twoway || {};
    const cand = this._twowaySambaCandidate();
    if (!cand) return null;
    const host = cand.host || cand.ip;
    const share = cand.share;
    if (!host || !share) return null;
    return {
      enabled:       true,
      // Follows the chosen transport: the LAN method never travels a tunnel.
      useWireGuard:  SyncManager._twowayTransport(tw) === 'vpn',
      host, ip: host, share,
      username:      cand.username,
      password:      this._decSecret(cand.password),
      remoteSubPath: cand.remoteSubPath || cand.path || '',
      ...(cand.kind === 'nfs' ? { kind: 'nfs', nfsDir: cand.nfsDir } : {}),
    };
  }

  async _runBackupInner(target = null) {
    // target 'local' writes only the Local destination; 'remote' only WebDAV/Samba;
    // null (manual / interval) writes every enabled one, as before.
    const wantLocal  = !target || target === 'local';
    const wantRemote = !target || target === 'remote';
    const results = { webdav: null, samba: null, local: null };
    // WebDAV sync
    if (wantRemote && this.config.sync?.webdav?.enabled && (this.webdavClient || this._webdavSetupError)) {
      const wcfg = this.config.sync.webdav;
      // A WebDAV failure is recorded as THIS destination's error (one short sentence,
      // see _webdavFailureText) instead of escaping: it used to abort the whole run,
      // so the local and Samba copies were skipped too, and the bell showed the raw
      // "request to https://…/amelie-vault-….tar.gz failed, reason: connect
      // ECONNREFUSED …" line (serekkr 08/12/2026).
      try {
        if (!this.webdavClient) throw this._webdavSetupError;
        // Folder sync unless "archive only" OR the folder snapshot is explicitly off.
        if (wcfg.folder !== false && !wcfg.archiveOnly) results.webdav = await this._syncWebDAV();
        if (wcfg.archive) results.webdavArchive = await this._archiveToWebDAV();
      } catch (e) {
        console.error('[Sync] WebDAV backup failed:', e.message);
        results.webdav = { error: /^Backup:/.test(e.message || '') ? e.message : SyncManager._webdavFailureText(e) };
      }
    }
    // Local folder backup (one-way) (+ tar.gz if requested). A path is required — an
    // enabled-but-pathless local is skipped quietly instead of throwing (the gates above
    // already keep a pathless local from counting as a destination; this is defence).
    if (wantLocal && this.config.sync?.local?.enabled && this.config.sync.local.path) {
      results.local = await this._syncLocal();
    }
    // Samba / WireGuard share — config lives under sync.vpn (or legacy sync.samba).
    const scfg = this._sambaConfig();
    if (wantRemote && scfg && scfg.enabled) {
      // BOTH backup modes off (no folder snapshot, no archive) → nothing to
      // write. This is now a VALID state (the user can turn off both formats to
      // stop backup content), so SKIP quietly — no error notification, and don't
      // bring the tunnel up for nothing.
      if (scfg.folder === false && !scfg.archive && !scfg.archiveOnly) {
        results.samba = { skipped: true, reason: 'no-backup-mode' };
      } else if (scfg.useWireGuard) {
        try {
          // Pick the FASTEST path: if the share is reachable directly (you're on
          // its LAN, e.g. at home) use the direct route — going through the WG
          // tunnel would hairpin out to the internet and back, ~14000x slower,
          // and the large .tar.gz upload would time out. Only use the tunnel when
          // the share ISN'T directly reachable (e.g. at work, another network).
          const { WireGuardManager } = require('./wireguardManager');
          const wg = new WireGuardManager();
          wg.loadSavedConf();
          const host = scfg.host || scfg.ip;
          const mode = await wg.ensureBestPath(host);
          console.log('[Sync] Samba backup path →', mode);
          if (mode === 'tunnel' && host && !await wg._waitReachable(host, 445)) {
            results.samba = { error: 'Share non raggiungibile nel tunnel (riprova tra qualche secondo).' };
          } else if (mode === 'none') {
            results.samba = { error: 'Share non raggiungibile (né direttamente né via tunnel).' };
          } else {
            results.samba = await this._syncSamba(scfg);
          }
        } catch (e) {
          console.error('[Sync] WireGuard+Samba sync failed:', e.message);
          results.samba = { error: e.message };
        }
      } else {
        results.samba = await this._syncSamba(scfg);
      }
    }
    return results;
  }

  // Two-way sync. Three modes:
  //  - 'webdav': a WebDAV server (e.g. Nextcloud).
  //  - 'samba' / 'vpn': the SAME smbclient path over a Samba share (no mount) —
  //    they differ only in whether a tunnel may be raised to reach it.
  //  - legacy: a local/mounted folder path (bidirectional rsync engine).
  async _syncTwoway() {
    const cfg = this.config.sync?.twoway;
    if (!cfg || !cfg.enabled) throw new Error('Two-way: disabilitato');
    const transport = SyncManager._twowayTransport(cfg);

    // WebDAV transport (e.g. Nextcloud) — independent of Samba.
    if (transport === 'webdav' && cfg.webdav && cfg.webdav.url) {
      const out = await this._twowayWebdav(cfg.webdav);
      console.log('[Two-way] WebDAV', out);
      return out;
    }

    if (transport === 'samba' || transport === 'vpn') {
      // Two-way uses its OWN Samba connection, independent of the backup: you
      // can sync WITHOUT enabling any backup. Falls back to the backup's Samba
      // connection if a dedicated one isn't set (legacy setups).
      const smb = this._twowaySambaConn();
      if (!smb || !(smb.host || smb.ip) || !smb.share) throw new Error('Two-way: Samba non configurato (configuralo qui nel tab Sync).');
      // The sync folder is the connection's own remote folder (the "Cartella
      // remota" entered in setup). Legacy configs may still carry cfg.subPath.
      const sub = String(smb.remoteSubPath || cfg.subPath || '').trim();
      if (!sub) throw new Error('Two-way: indica la cartella remota nella connessione.');
      // Only the VPN method may raise a tunnel, and even then only when the
      // share isn't reachable directly. The LAN method never goes near one.
      if (transport === 'vpn') {
        try { const { WireGuardManager } = require('./wireguardManager'); const wg = new WireGuardManager(); const mode = await wg.ensureBestPath(smb.host || smb.ip); console.log('[Two-way] Path →', mode); } catch (_) {}
      }
      // Refuse a folder already claimed by Backup.
      if (await this._smbHasFile(smb, sub, SyncManager._MARK_BACKUP) || await this._smbHasFile(smb, sub, 'amelie-backup')) throw new Error('Two-way: questa cartella è usata per il BACKUP — scegline un\'altra o elimina il file ".amelie-backup".');
      const out = await this._twowaySamba(smb, sub);
      // Claim the folder for Sync.
      try { await this._smbWriteFile(smb, sub, SyncManager._MARK_SYNC); } catch (_) {}
      console.log('[Two-way] Samba', out);
      return out;
    }

    if (!cfg.path) throw new Error('Two-way: percorso remoto mancante');
    if (!fs.existsSync(cfg.path)) fs.mkdirSync(cfg.path, { recursive: true });
    const out = await this._syncToMountPoint(cfg.path, 'amelie', { twoway: true });
    console.log('[Two-way] done', out);
    return out;
  }

  // Self-describing marker files that claim a share folder for ONE purpose, so
  // the other purpose refuses it. Backup writes `amelie-backup`; Sync writes
  // `.amelie-sync`. Each explains how to repurpose the folder (delete the file).
  static get _MARK_BACKUP() { return '.amelie-backup'; }   // dotfile, like .amelie-sync (legacy 'amelie-backup' still honored)
  static get _MARK_SYNC()   { return '.amelie-sync'; }
  /** How many WebDAV requests ride together. See the transfer loop in _twowayWebdav. */
  static get _WEBDAV_PAR() { return 6; }
  // How much later than its own last recorded time a file must be to count as changed:
  // only room for a time that loses its fractions on the way (see _twowayDecide).
  static get _SAME_FILE_MS() { return 10; }
  static get _MARK_TEXT() {
    return {
      '.amelie-backup': 'This folder is used by Amelie as a BACKUP repository (notes, attachments, dated snapshots and .tar.gz archives).\nTo use this folder for another purpose, DELETE this file.\n',
      '.amelie-sync':  'This folder is used by Amelie for two-way SYNC of your notes.\nTo use this folder for another purpose, DELETE this file.\n',
    };
  }

  // ── SMB via the bundled `amelie-smb` helper (Go, SMB2/3 + encryption) ────────
  // Replaces the external `smbclient` binary: one static ~3.5MB binary shipped in
  // the AppImage → no install, no root, and SMB3 works even on encryption-required
  // servers. Credentials go through the ENVIRONMENT (never argv → never in ps/proc).

  /** Path of the bundled helper (packaged in <resources>/amelie-smb, or the repo
   * copy in dev). Returns null if missing. */
  _smbHelperBin() {
    if (this.__smbBin !== undefined) return this.__smbBin;
    const cands = [];
    try { if (process.resourcesPath) cands.push(path.join(process.resourcesPath, 'amelie-smb')); } catch (_) {}
    cands.push(path.join(__dirname, '..', '..', 'smb-helper', 'amelie-smb'));   // dev (not in the asar)
    this.__smbBin = null;
    for (const c of cands) { try { if (fs.existsSync(c)) { this.__smbBin = c; break; } } catch (_) {} }
    return this.__smbBin;
  }

  /** Run the helper with a subcommand. Credentials injected via env (not argv).
   * Returns stdout. Throws on failure (stderr in the message). */
  async _smb(cfg, args, opts = {}) {
    if (cfg.kind === 'nfs') return require('./nfsShare').run(cfg.nfsDir, args);   // same commands, same answers
    const bin = this._smbHelperBin();
    if (!bin) throw new Error('amelie-smb (SMB helper) non disponibile');
    const { execFile } = require('child_process');
    const execFileAsync = require('util').promisify(execFile);
    const env = {
      ...process.env,
      AMELIE_SMB_HOST:   String(cfg.host || cfg.ip || ''),
      AMELIE_SMB_PORT:   String(cfg.port || 445),
      AMELIE_SMB_SHARE:  String(cfg.share || ''),
      AMELIE_SMB_USER:   String(cfg.username || ''),
      AMELIE_SMB_PASS:   String(cfg.password || ''),
      AMELIE_SMB_DOMAIN: String(cfg.domain || 'WORKGROUP'),
    };
    try {
      const { stdout } = await execFileAsync(bin, args, {
        env, timeout: opts.timeout || 120000, maxBuffer: opts.maxBuffer || 64 * 1024 * 1024,
      });
      return stdout;
    } catch (e) {
      // Re-throw with a sentence instead of child_process's own. See _smbFailureText:
      // this message travels all the way to the notification bell.
      throw new Error(SyncManager._smbFailureText(e, env.AMELIE_SMB_HOST, env.AMELIE_SMB_SHARE));
    }
  }

  /**
   * Last stop before an error reaches the user: the home directory becomes `~`.
   *
   * Asked for on 2026-09-20 — "non mi piace che si vedeva il mio path". The SMB
   * helper's own failures are already rewritten into one short sentence
   * (_smbFailureText), but they are not the only way a path can surface: an fs or
   * tar error carries the file it choked on, and those messages are built by Node,
   * not here. Scrubbing at the exit covers every source at once, including the ones
   * added later, without having to guess their wording.
   *
   * Only the home prefix goes: `/home/me/Documents/vault/a.md` reads
   * `~/Documents/vault/a.md`, which still says which file and no longer says who.
   * split/join rather than a regex — a home directory can hold characters that
   * would otherwise have to be escaped.
   */
  static _webdavIs404(e) {
    const st = (e && (e.status || (e.response && e.response.status))) || 0;
    return st === 404 || /\b404\b/.test(String((e && e.message) || ''));
  }

  /**
   * A WebDAV failure in ONE short sentence, the WebDAV twin of _smbFailureText.
   * The webdav library throws "Invalid response: 507 Insufficient Storage" and
   * node-fetch "request to <whole URL> failed, reason: connect ECONNREFUSED …",
   * and both went to the bell as they were. The wordings are the main-process
   * sentences the renderer already translates (MAIN_ERROR_TEXTS in app.js), so
   * they read in the user's language.
   */
  /** A fault that can pass by itself: server/share not reachable (see the texts below). */
  static _isNetworkFault(msg) {
    return /NFS folder not connected|Server irraggiungibile|can't connect|timed out|non raggiungibile|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET|socket hang up|fetch failed|network timeout/i.test(String(msg || ''));
  }

  static _webdavFailureText(e) {
    const msg = String((e && e.message) || e || '');
    const code = String((e && (e.code || (e.cause && e.cause.code))) || '');
    const status = +((e && (e.status || (e.response && e.response.status))) || (msg.match(/\b(?:status code|Invalid response:)\s*(\d{3})\b/i) || [])[1] || 0);
    if (status === 507 || /insufficient storage|quota exceeded/i.test(msg)) return 'Spazio esaurito';
    if (status === 401) return 'Autenticazione fallita';
    if (status === 403) return 'Scrittura non permessa';
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|certificate/i.test(code + ' ' + msg)) return 'Certificato del server non valido';
    if (/^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET|EPIPE|UND_ERR_\w+)$/.test(code)
        || /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET|socket hang up|fetch failed|network timeout/i.test(msg))
      return 'Server irraggiungibile';
    if (status === 404) return 'Cartella non trovata';
    if (status >= 500) return `Errore del server (${status})`;
    if (status) return `Scrittura fallita (${status})`;
    return SyncManager._publicError(msg.split('\n')[0].slice(0, 120));
  }

  /** "<why> — file non trasferiti: N", for a two-way pass where files did not move. */
  static _xferFailText(f) {
    return `${f.first || 'Scrittura fallita'} — file non trasferiti: ${f.n}`;
  }

  static _publicError(msg) {
    const s = String(msg == null ? '' : msg);
    let home = '';
    try { home = require('os').homedir() || ''; } catch (_) {}
    return home && home !== '/' ? s.split(home).join('~') : s;
  }

  /**
   * Why a helper run failed, in ONE short line naming the host.
   *
   * promisify(execFile) rejects with `Command failed: <binary> <every argument>`
   * followed by the whole of stderr, and that string went straight into the bell:
   * a notification three lines long, opening with the absolute path of a binary,
   * that never actually said the server had not answered. Reported 2026-09-20 —
   * "command failed" reads like the app broke, not like the NAS is off.
   *
   * None of these wordings may repeat the verb of the head they are appended to.
   * "Sync failed: failed to connect to 192.168.30.10" says "failed" twice and reads
   * like two messages glued together — reported 2026-09-21. The head names what did
   * not work, this names WHY, so the sentence has to continue the head rather than
   * restate it: "Sync failed: can't connect to 192.168.30.10". The fallback for an
   * empty stderr was "sync failed on <host>", the same fault, and is now
   * "unknown error on <host>". samba-without-vpn pins the rule for every branch.
   *
   * The classification does not read go-smb2's prose, which is not stable: the Go
   * helper prints `SMBERR:<TOKEN>` for exactly this purpose (see smbErrToken in
   * smb-helper/main.go), and the same tokens are already read this way by the
   * connection test in wireguardManager.js. The wording is ENGLISH, matching the
   * notification head it is appended to ("Sync failed: …"); the Go helper's own
   * prose is Italian, which is half of why the old line read as two glued-together
   * messages. These strings do not go through i18n — no engine message does.
   *
   * Nothing secret can reach the text: credentials go to the helper through the
   * ENVIRONMENT, never argv, so neither the preamble nor stderr can carry a password.
   */
  static _smbFailureText(e, host, share) {
    const err = String((e && e.stderr) || '');
    const at = host ? ` to ${host}` : '';
    const on = host ? ` on ${host}` : '';
    // A timeout kills the child (SIGTERM, killed=true) and usually leaves stderr
    // empty, so it has to be recognised from the process, not from its output.
    if (e && e.killed) return `connection${at} timed out`;
    if (/dial tcp|i\/o timeout|no route to host|connection refused|network is unreachable|no such host|context deadline/i.test(err))
      return `can't connect${at}`;
    if (/SMBERR:BAD_NETWORK_NAME/.test(err)) return `share "${share || ''}" not found${on}`;
    if (/SMBERR:(LOGON_FAILURE|WRONG_PASSWORD|NO_SUCH_USER|ACCOUNT_RESTRICTION|ACCOUNT_DISABLED|ACCOUNT_LOCKED_OUT|PASSWORD_EXPIRED)/.test(err))
      return `wrong username or password${on}`;
    if (/SMBERR:ACCESS_DENIED/.test(err)) return `access denied${on}`;
    // STATUS_DISK_FULL / STATUS_QUOTA_EXCEEDED: the helper prints unnamed NTSTATUS
    // codes as hex, so no helper rebuild is needed to tell a full share apart.
    if (/SMBERR:(DISK_FULL|QUOTA_EXCEEDED|0xC000007F|0xC0000044)\b|no space left|disk full/i.test(err)) return `no space left on the share${on}`;
    // Anything unrecognised: the helper's OWN first line, capped — never the
    // "Command failed: <binary> <args>" preamble, which is the thing being removed.
    const first = err.split('\n').map(x => x.trim()).filter(x => x && !/^SMBERR:/.test(x))[0];
    return first ? first.slice(0, 120) : `unknown error${on}`;
  }

  /** Same as _smb but parses the JSON the helper prints (list/listr/stat). */
  async _smbJson(cfg, args, opts = {}) {
    const out = await this._smb(cfg, args, opts);
    try { return JSON.parse(out); } catch (_) { return null; }
  }

  /** Write a claim-marker file (with its README text) into a folder on the share. */
  async _smbWriteFile(cfg, subPath, filename) {
    // Write the claim marker ONCE, when it isn't already there.
    //
    // Its text is fixed and never changes, so rewriting it every backup bought
    // nothing — and it cost. `put` is atomic: the helper uploads to a temp name
    // beside the target and renames onto it, and because go-smb2's Rename will not
    // replace an existing file, it first has to DELETE the old one. On a share
    // where that delete is refused the rename then fails, the helper's own cleanup
    // of the temp is refused for the same reason, and every single backup left one
    // more `.amelie-backup.amelie-tmp-<pid>-<nanos>` lying on the share. The error
    // never surfaced: the call sites swallow it, and a marker is not worth failing
    // a backup over.
    //
    // A dated snapshot never hits this — its folder is new each run, so nothing has
    // to be replaced. The marker was the one file written over itself every time.
    try {
      if (await this._smbHasFile(cfg, subPath, filename)) return;
    } catch (_) { /* can't tell → fall through and try, as before */ }
    const tmp = path.join(os.homedir(), '.local', 'share', 'amelie', 'tmp');
    if (!fs.existsSync(tmp)) fs.mkdirSync(tmp, { recursive: true });
    const local = path.join(tmp, filename);
    try { fs.writeFileSync(local, SyncManager._MARK_TEXT[filename] || ''); } catch (_) {}
    const remote = String(subPath).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') + '/' + filename;
    // Logged, not swallowed: silence here is what kept the litter invisible.
    try { await this._smb(cfg, ['put', local, remote], { timeout: 30000 }); }
    catch (e) { console.warn(`[Samba] could not write the ${filename} marker:`, e && e.message); }
  }

  /** Does `subPath` on the share contain `filename`? (used for the backup/sync claim) */
  async _smbHasFile(cfg, subPath, filename) {
    const remote = String(subPath).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') + '/' + filename;
    try {
      const r = await this._smbJson(cfg, ['stat', remote], { timeout: 30000 });
      return !!(r && r.exists);
    } catch (_) { return false; }
  }

  /** WebDAV equivalents of _smbHasFile/_smbWriteFile — same backup/sync folder claim. */
  async _webdavHasFile(client, base, filename) {
    try { return !!(await client.exists(base.replace(/\/+$/, '') + '/' + filename)); } catch (_) { return false; }
  }
  async _webdavWriteFile(client, base, filename) {
    try { await client.putFileContents(base.replace(/\/+$/, '') + '/' + filename, SyncManager._MARK_TEXT[filename] || '', { overwrite: true }); } catch (_) {}
  }

  // ─── Archive (.tar.gz of the full vault: notes + attachments) ──────────────

  async createArchive(destDir) {
    if (!destDir) throw new Error('createArchive: destinazione mancante');
    const tar = require('tar');
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    // The SAME stamp the dated snapshot folders use (_dateStamp), so an archive and a
    // folder made by the same run are named alike: amelie-vault-2026-09-20_12-30-00.
    // This used to carry its own copy of the formatting, compressed to YYYYMMDD-HHMMSS,
    // so the two halves of one backup read as two different conventions in the same
    // directory. Older archives keep their old names — nothing is renamed on disk — and
    // both spellings are still recognised for retention (_ARCHIVE_RE).
    const file = path.join(destDir, `amelie-vault-${this._dateStamp()}.tar.gz`);
    const vaultDir = path.dirname(this.notesDir);   // <vault>; notes/ + attachments/ are siblings here
    // Bundle notes/ AND attachments/ (images, PDFs — they live at the vault root,
    // siblings of notes/, since the attachment-location migration). Without
    // attachments the .tar.gz would silently omit every image/PDF on restore.
    const entries = ['notes'];
    if (fs.existsSync(path.join(vaultDir, 'attachments'))) entries.push('attachments');
    // ToDos live at the vault root too (todo/<bucket>/…). Without them a restore
    // would silently drop the whole ToDo board. (When the vault is encrypted the
    // todo files are already encrypted on disk, so they ride along as-is.)
    if (fs.existsSync(path.join(vaultDir, 'todo'))) entries.push('todo');
    // Also bundle the envelope header (.amelie-vault.json) so a restored archive
    // on another PC carries the wrapped DEK + salt and can be unlocked.
    if (fs.existsSync(path.join(vaultDir, '.amelie-vault.json'))) entries.push('.amelie-vault.json');
    // Defence-in-depth: NEVER pack a credential/password file even if one somehow
    // sits inside the vault (they normally live in ~/.local/share/amelie, outside).
    await tar.c({ gzip: true, file, cwd: vaultDir, filter: (p) => !SyncManager._SENSITIVE_NAMES.has(String(p).split('/').pop()) }, entries);
    console.log('[Archive] Created', file);
    return file;
  }

  // Local backup to a folder (and/or .tar.gz). ONE-WAY: local → remote.
  // - "Archive only"   → just the .tar.gz (rotated by keepLast).
  // - normal folder    → a SNAPSHOT in a dated folder <path>/<YYYY-MM-DD>/
  //   containing notes/ and attachments/. Dated folders are rotated (keepLast)
  //   so daily snapshots don't accumulate forever.
  // - both flags       → does both the dated snapshot and the .tar.gz.
  async _syncLocal() {
    const cfg = this.config.sync.local;
    if (!cfg || !cfg.path) throw new Error('Local: percorso mancante');
    if (!fs.existsSync(cfg.path)) fs.mkdirSync(cfg.path, { recursive: true });
    const out = {};

    // .tar.gz archive (if "archive" or "archive only").
    if (cfg.archive || cfg.archiveOnly) {
      out.archive = path.basename(await this.createArchive(cfg.path));
      this._pruneArchives(cfg.path, cfg.keepLast);
    }

    // Dated folder snapshot (unless "archive only" OR the folder snapshot is
    // explicitly off — folder===false lets the user disable BOTH formats).
    if (cfg.folder !== false && !cfg.archiveOnly) {
      const dated = this._snapshotName();   // e.g. amelie-vault-2026-06-20_19-48-00
      out.folder = await this._syncToMountPoint(cfg.path, dated, { oneWay: true });
      out.folder.dateFolder = dated;
      this._pruneDatedFolders(cfg.path, cfg.keepLast);
    }

    // Clean up old layout (fixed amelie/inkwell folder, before dated snapshots).
    for (const stale of ['amelie', 'inkwell']) {
      const d = path.join(cfg.path, stale);
      try { if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
    }

    console.log('[Local] Backup done', out);
    return out;
  }

  /**
   * Timestamp YYYY-MM-DD_HH-MM-SS — names a snapshot folder. Including the time
   * means each backup is its own snapshot you can tell apart at a glance; since
   * scheduled backups are skipped when the vault is unchanged (_vaultSignature),
   * a new snapshot only appears when something actually changed.
   */
  _dateStamp() {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    // Formato leggibile all'italiana GGMMAAAA_HH_MM_SS (serekkr, 23/10/2026),
    // es. 23102026_11_50_00. I nomi scritti prima restano in giro sotto il vecchio
    // YYYY-MM-DD_HH-MM-SS, quindi retention e restore devono riconoscere entrambi:
    // _ARCHIVE_RE/_archiveStamp per gli archivi, _SNAPSHOT_RE/_snapshotStamp per le
    // cartelle. L'ordinamento della rotazione NON usa più il nome (col giorno davanti
    // l'ordine alfabetico non è cronologico) ma lo stamp parsato o l'mtime.
    return `${p2(d.getDate())}${p2(d.getMonth() + 1)}${d.getFullYear()}_${p2(d.getHours())}_${p2(d.getMinutes())}_${p2(d.getSeconds())}`;
  }

  // Snapshot folder name: the dated stamp carrying the SAME "amelie-vault-" prefix
  // the .tar.gz archives use, so folder and archive backups are named alike
  // (e.g. amelie-vault-2026-06-20_19-48-00).
  _snapshotName() { return `amelie-vault-${this._dateStamp()}`; }

  // Matches a snapshot folder name: the "amelie-vault-" prefix (optional, so legacy
  // date-only folders are still recognised) followed by EITHER the new readable
  // DDMMYYYY_HH_MM_SS stamp or the older YYYY-MM-DD[_HH-MM-SS]. Retention uses this
  // to clean up every layout.
  static get _SNAPSHOT_RE() { return /^(amelie-vault-)?(\d{8}_\d{2}_\d{2}_\d{2}|\d{4}-\d{2}-\d{2}(_\d{2}-\d{2}-\d{2})?)$/; }

  /**
   * A sortable YYYYMMDDHHMMSS lifted out of a snapshot FOLDER name (either spelling),
   * or null for a name that is not one of ours. Same reason as _archiveStamp: with the
   * day-first spelling the plain name does NOT sort chronologically, so retention must
   * compare the parsed stamp, never the name.
   */
  static _snapshotStamp(name) {
    const s = String(name || '').replace(/^amelie-vault-/, '');
    let m = /^(\d{2})(\d{2})(\d{4})_(\d{2})_(\d{2})_(\d{2})$/.exec(s);   // DD MM YYYY HH MM SS (new)
    if (m) return m[3] + m[2] + m[1] + m[4] + m[5] + m[6];
    m = /^(\d{4})-(\d{2})-(\d{2})(?:_(\d{2})-(\d{2})-(\d{2}))?$/.exec(s); // YYYY-MM-DD[_HH-MM-SS] (old)
    if (m) return m[1] + m[2] + m[3] + (m[4] || '00') + (m[5] || '00') + (m[6] || '00');
    return null;
  }

  /**
   * Retention for dated snapshot folders (YYYY-MM-DD) under baseDir: keep only the
   * newest `keepLast`, delete the rest. Strictly matches the date pattern so it
   * NEVER touches other folders (archives, the user's own subfolders, etc.).
   * keepLast falsy/0 → keep everything.
   */
  _pruneDatedFolders(baseDir, keepLast) {
    const n = parseInt(keepLast);
    if (!n || n < 1) return;
    try {
      const dirs = fs.readdirSync(baseDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && SyncManager._SNAPSHOT_RE.test(e.name))
        .map(e => ({ name: e.name, t: fs.statSync(path.join(baseDir, e.name)).mtimeMs }))
        .sort((a, b) => a.t - b.t)   // oldest first — by mtime, so the day-first name format doesn't matter
        .map(e => e.name);
      for (const name of dirs.slice(0, Math.max(0, dirs.length - n))) {
        try { fs.rmSync(path.join(baseDir, name), { recursive: true, force: true }); console.log('[Local] pruned old dated folder', name); } catch (_) {}
      }
    } catch (_) { /* retention is best-effort */ }
  }

  /**
   * Matches a vault archive under EITHER naming: the current
   * `amelie-vault-YYYY-MM-DD_HH-MM-SS.tar.gz` and the older
   * `amelie-vault-YYYYMMDD-HHMMSS.tar.gz` that destinations still hold from
   * before the rename. Both have to be recognised or the ones written under the
   * other spelling are never rotated and the folder grows without limit.
   */
  static get _ARCHIVE_RE() { return /^amelie-vault-(\d{4})-?(\d{2})-?(\d{2})[_-](\d{2})-?(\d{2})-?(\d{2})\.tar\.gz$/; }

  // New readable spelling: amelie-vault-DDMMYYYY_HH_MM_SS.tar.gz. Separate regex
  // because its groups are day-first and have to be REORDERED to sort.
  static get _ARCHIVE_RE_NEW() { return /^amelie-vault-(\d{2})(\d{2})(\d{4})_(\d{2})_(\d{2})_(\d{2})\.tar\.gz$/; }

  /**
   * A sortable YYYYMMDDHHMMSS lifted out of ANY spelling, or null for a name that is
   * not one of ours. Sorting the NAMES instead does the wrong thing the moment two
   * spellings share a directory (and the new day-first one does not sort at all):
   * `amelie-vault-2026-09-17_…`, `amelie-vault-20260917-…` and
   * `amelie-vault-23102026_…` do not agree digit-for-digit in chronological order.
   * Compare the parsed stamps, never the names. The new spelling is tried first; its
   * mandatory underscores keep it from ever matching an old hyphenated name.
   */
  static _archiveStamp(name) {
    const s = String(name || '');
    const mn = SyncManager._ARCHIVE_RE_NEW.exec(s);          // DD MM YYYY HH MM SS (new)
    if (mn) return mn[3] + mn[2] + mn[1] + mn[4] + mn[5] + mn[6];
    const m = SyncManager._ARCHIVE_RE.exec(s);               // YYYY MM DD HH MM SS (old)
    return m ? m.slice(1, 7).join('') : null;
  }

  // Retention: keep only the newest `keepLast` amelie-vault-*.tar.gz in dir.
  // keepLast falsy/0 → keep everything.
  _pruneArchives(dir, keepLast) {
    const n = parseInt(keepLast);
    if (!n || n < 1) return;
    try {
      const files = fs.readdirSync(dir)
        .filter(f => /^amelie-vault-.*\.tar\.gz$/.test(f))
        .map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t);   // newest first
      for (const { f } of files.slice(n)) {
        try { fs.unlinkSync(path.join(dir, f)); console.log('[Local] pruned old archive', f); } catch (_) {}
      }
    } catch (_) { /* retention is best-effort */ }
  }

  // Upload a vault .tar.gz to WebDAV
  /**
   * Carica un file su WebDAV a BLOCCHI (chunked), usando il protocollo di chunking di
   * Nextcloud/ownCloud, così un archivio grande non finisce in un unico PUT (che il server
   * può rifiutare con 413 per client_max_body_size, o far scadere per timeout).
   *   1. MKCOL  …/remote.php/dav/uploads/<user>/<transfer-id>          (apre la sessione)
   *   2. PUT    …/uploads/<user>/<transfer-id>/<offset>               (un chunk da 10 MB)
   *   3. MOVE   …/uploads/<user>/<transfer-id>/.file → …/files/<user>/<dest>  (assembla)
   * I chunk sono nominati con l'offset di byte, zero-padded a 16 cifre, così il server li
   * concatena nell'ordine giusto. Ritorna true se ha caricato via chunk, false se il server
   * NON è Nextcloud (il chiamante fa allora il PUT singolo). Su errore di protocollo lancia,
   * dopo aver ripulito la sessione, così il chiamante ripiega sul PUT singolo.
   * @param {string} localFile  percorso del file locale da caricare
   * @param {string} finalRelPath  percorso di destinazione RELATIVO alla base …/files/<user>
   * @param {{url:string,username:string,password:*}} wcfg  config WebDAV (backup o two-way)
   * @returns {Promise<boolean>}
   */
  async _webdavChunkedUpload(localFile, finalRelPath, wcfg) {
    const cfg = wcfg || this.config.sync.webdav;
    const filesBase = SyncManager._webdavBaseUrl(cfg.url, cfg.username);  // …/remote.php/dav/files/<user>
    // Solo Nextcloud/ownCloud hanno l'endpoint /uploads. Altri WebDAV → PUT singolo.
    if (!/\/remote\.php\/dav\/files\//i.test(filesBase)) return false;
    const uploadsBase = filesBase.replace(/\/remote\.php\/dav\/files\//i, '/remote.php/dav/uploads/');
    const transfer   = `amelie-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const sessionUrl = `${uploadsBase}/${transfer}`;
    const finalUrl   = `${filesBase}/${finalRelPath.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;
    const auth = 'Basic ' + Buffer.from(`${cfg.username || ''}:${this._decSecret(cfg.password) || ''}`).toString('base64');
    const CHUNK = 10 * 1024 * 1024;   // 10 MB: default del client Nextcloud, sotto ogni limite tipico
    const size  = fs.statSync(localFile).size;

    const req = (method, url, extraHeaders = {}, body = null) => new Promise((resolve, reject) => {
      let U; try { U = new URL(url); } catch (e) { return reject(e); }
      const mod = U.protocol === 'http:' ? require('http') : require('https');
      const r = mod.request({
        method, hostname: U.hostname, port: U.port || (U.protocol === 'http:' ? 80 : 443),
        path: U.pathname + U.search,
        headers: { Authorization: auth, 'User-Agent': 'Amelie', ...extraHeaders },
      }, res => {
        const bufs = []; res.on('data', d => bufs.push(d));
        res.on('end', () => {
          const sc = res.statusCode || 0;
          if (sc >= 200 && sc < 300) resolve({ statusCode: sc, body: Buffer.concat(bufs).toString() });
          else reject(new Error(`${method} ${U.pathname} → HTTP ${sc}`));
        });
      });
      r.on('error', reject);
      if (body) r.end(body); else r.end();
    });

    await req('MKCOL', sessionUrl);
    try {
      const fd = fs.openSync(localFile, 'r');
      try {
        const buf = Buffer.allocUnsafe(CHUNK);
        let offset = 0;
        while (offset < size) {
          const n = fs.readSync(fd, buf, 0, CHUNK, offset);
          if (n <= 0) break;
          const name = String(offset).padStart(16, '0');
          await req('PUT', `${sessionUrl}/${name}`,
            { 'Content-Type': 'application/octet-stream', 'Content-Length': String(n) },
            buf.subarray(0, n));
          offset += n;
        }
      } finally { fs.closeSync(fd); }
      // Assembla i chunk e sposta il file completo nella destinazione finale.
      await req('MOVE', `${sessionUrl}/.file`,
        { Destination: finalUrl, Overwrite: 'T', 'OC-Total-Length': String(size) });
    } catch (e) {
      try { await req('DELETE', sessionUrl); } catch (_) { /* best-effort cleanup */ }
      throw e;
    }
    console.log('[WebDAV] Archive uploaded in chunks:', finalRelPath, `(${Math.round(size / 1048576)} MB)`);
    return true;
  }

  async _archiveToWebDAV() {
    const tmpDir = path.join(os.homedir(), '.local', 'share', 'amelie', 'tmp');
    const file = await this.createArchive(tmpDir);
    const remoteDir = (this.config.sync.webdav.remotePath || '/amelie/backup').replace(/\/+$/, '') || '/amelie/backup';
    try { await this.webdavClient.createDirectory(remoteDir, { recursive: true }); } catch (_) {}
    // Refuse a folder claimed by SYNC (same rule as the Samba backup).
    if (await this._webdavHasFile(this.webdavClient, remoteDir, SyncManager._MARK_SYNC))
      throw new Error('Backup: questa cartella WebDAV è usata per la SYNC — elimina il file ".amelie-sync" per usarla come backup.');
    const remote = `${remoteDir}/${path.basename(file)}`;
    // Archivio grande (es. 84 MB): un singolo PUT sbatte contro i limiti del server
    // (nginx client_max_body_size → 413, o timeout del proxy) mentre il test e la sync
    // per-file passano (serekkr 12/11/2026). Carico a CHUNK da 10 MB con il protocollo
    // di chunking nativo di Nextcloud; se non è Nextcloud o il chunking fallisce, ripiego
    // sul PUT singolo (così non peggioro i server dove già andava).
    let chunked = false;
    try {
      try {
        chunked = await this._webdavChunkedUpload(file, remote.replace(/^\/+/, ''), this.config.sync.webdav);
      } catch (e) {
        console.warn('[WebDAV] chunked upload failed, falling back to single PUT:', e.message);
        chunked = false;
      }
      if (!chunked) {
        await this.webdavClient.putFileContents(remote, fs.readFileSync(file), { overwrite: true });
      }
    } finally {
      try { fs.unlinkSync(file); } catch (_) {}   // also when the upload failed
    }
    try { await this._webdavWriteFile(this.webdavClient, remoteDir, SyncManager._MARK_BACKUP); } catch (_) {}
    // Rotate old archives: keep only the newest `keepLast` .tar.gz. This was
    // MISSING (Local and Samba rotate theirs via _pruneArchives/_smbPruneArchives,
    // but the WebDAV archive path never pruned) — so webdav archives grew without
    // bound and "keep last N" was silently ignored (serekkr, 29/10/2026: 6 with
    // keep=5).
    try { await this._webdavPruneArchives(remoteDir, this.config.sync.webdav.keepLast); } catch (_) {}
    console.log('[WebDAV] Archive uploaded', remote);
    return path.basename(file);
  }

  /** Keep only the newest `keepLast` amelie-vault-*.tar.gz archives on WebDAV.
   *  keepLast falsy/0 → keep everything. Matches both name spellings via
   *  _archiveStamp and sorts by the PARSED stamp (the day-first name doesn't sort). */
  async _webdavPruneArchives(remoteDir, keepLast) {
    const n = parseInt(keepLast);
    if (!n || n < 1) return;
    const client = this.webdavClient;
    let items = [];
    try { items = await client.getDirectoryContents(remoteDir); } catch (_) { return; }
    const found = items
      .filter(it => it.type === 'file')
      .map(it => ({ name: it.basename, k: SyncManager._archiveStamp(it.basename) }))
      .filter(x => x.k);                                  // ours, in either spelling
    const sorted = found.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0)).map(x => x.name);  // oldest first
    const toDelete = sorted.slice(0, Math.max(0, sorted.length - n));
    for (const name of toDelete) {
      try { await client.deleteFile(`${remoteDir}/${name}`); console.log('[WebDAV] pruned old archive', name); }
      catch (_) { /* best-effort */ }
    }
    if (toDelete.length) console.log('[WebDAV] Rotation: removed', toDelete.length, 'old remote archives');
  }

  // ─── WebDAV Sync ──────────────────────────────────────────────────────────

  // WebDAV folder backup → a one-way dated SNAPSHOT, like Local and Samba:
  // uploads the vault into <remotePath>/<YYYY-MM-DD>/{notes,attachments} and
  // rotates old dated folders (keepLast). It's a backup (push only), so we never
  // pull remote → local here (two-way lives under sync.twoway).
  async _syncWebDAV() {
    const cfg = this.config.sync.webdav;
    const root = (cfg.remotePath || '/amelie/backup').replace(/\/+$/, '') || '/amelie/backup';
    const client = this.webdavClient;
    const dated = this._snapshotName();
    const base = `${root}/${dated}`;

    try { await client.createDirectory(root, { recursive: true }); } catch (_) {}
    // Refuse a folder claimed by SYNC (same rule as the Samba backup). Two-way
    // sync refuses a folder claimed by BACKUP — see _twowayWebdav.
    if (await this._webdavHasFile(client, root, SyncManager._MARK_SYNC))
      throw new Error('Backup: questa cartella WebDAV è usata per la SYNC — elimina il file ".amelie-sync" per usarla come backup.');

    for (const d of [root, base, `${base}/notes`, `${base}/attachments`]) {
      try { await client.createDirectory(d, { recursive: true }); } catch (_) { /* may exist */ }
    }

    // notes/ excludes the nested attachments dir (pushed separately as a sibling)
    // so the snapshot mirrors the Local/Samba layout.
    const noteFiles = this._getAllLocalFiles(this.notesDir, '').filter(f => !f.relPath.startsWith('attachments/'));
    const attFiles  = this._getAllLocalFiles(this.attachmentsDir, '');
    let uploaded = 0;
    const push = async (files, sub) => {
      for (const { relPath, absPath } of files) {
        const remoteFull = `${base}/${sub}/${relPath}`;
        try {
          await client.createDirectory(path.posix.dirname(remoteFull), { recursive: true }).catch(() => {});
          await client.putFileContents(remoteFull, fs.readFileSync(absPath), { overwrite: true });
          uploaded++;
        } catch (e) { console.warn('[WebDAV] Upload failed:', relPath, e.message); }
      }
    };
    await push(noteFiles, 'notes');
    await push(attFiles, 'attachments');

    // Envelope header alongside notes/ so the snapshot is restorable on a new PC.
    const hdrPath = this._vaultHeaderPath();
    if (fs.existsSync(hdrPath)) {
      try { await client.putFileContents(`${base}/.amelie-vault.json`, fs.readFileSync(hdrPath), { overwrite: true }); uploaded++; }
      catch (e) { console.warn('[WebDAV] header upload failed:', e.message); }
    }

    // Claim this folder for BACKUP so a future SYNC to the same folder refuses it.
    try { await this._webdavWriteFile(client, root, SyncManager._MARK_BACKUP); } catch (_) {}
    await this._webdavPruneDatedFolders(root, cfg.keepLast);
    console.log(`[WebDAV] Snapshot ${dated}: ↑${uploaded}`);
    return { uploaded, dateFolder: dated };
  }

  /** Keep only the newest `keepLast` YYYY-MM-DD snapshot folders on WebDAV. */
  async _webdavPruneDatedFolders(root, keepLast) {
    const n = parseInt(keepLast);
    if (!n || n < 1) return;
    const client = this.webdavClient;
    let items = [];
    try { items = await client.getDirectoryContents(root); } catch (_) { return; }
    const dated = items
      .filter(it => it.type === 'directory' && SyncManager._SNAPSHOT_RE.test(it.basename))
      .map(it => ({ n: it.basename, k: SyncManager._snapshotStamp(it.basename) }))
      .filter(x => x.k)
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))   // oldest first, by parsed stamp (name isn't chronological)
      .map(x => x.n);
    for (const name of dated.slice(0, Math.max(0, dated.length - n))) {
      try { await client.deleteFile(`${root}/${name}`); console.log('[WebDAV] pruned old dated folder', name); }
      catch (_) { /* best-effort */ }
    }
  }

  // ─── Samba Sync ───────────────────────────────────────────────────────────

  async _syncSamba(cfg = this._sambaConfig()) {
    if (!cfg) throw new Error('Samba: destinazione non configurata');

    const archOpts = { archive: !!cfg.archive, archiveOnly: !!cfg.archiveOnly };
    // Push over SMB with the bundled `amelie-smb` helper: userspace, no mount,
    // nothing left behind on the host. (A share the user pre-mounted themselves
    // is configured as a Local destination instead.)
    if (cfg.host && cfg.share) {
      return this._syncSambaDirect(cfg, archOpts);
    }
    throw new Error('Samba: no host/share configured');
  }

  /**
   * Push the vault to a Samba share using the system `smbclient` binary.
   * No mount, no extra npm dependency. Requires the share to be
   * reachable (same LAN, or a WireGuard/VPN tunnel up — e.g. via NetworkManager).
   */
  async _syncSambaDirect(cfg, archOpts = {}) {
    const host = cfg.host || cfg.ip;
    if (!host || !cfg.share) throw new Error('Samba: host/share mancante');
    const base = String(cfg.remoteSubPath || 'amelie/backup').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    // Refuse a folder already claimed by the two-way Sync.
    if (await this._smbHasFile(cfg, base, SyncManager._MARK_SYNC)) {
      throw new Error('Backup: questa cartella è usata per la SYNC — elimina il file ".amelie-sync" per usarla come backup.');
    }
    await this._smb(cfg, ['mkdirp', base]).catch(() => {});

    // Build the local tar.gz first (if requested) so we can upload it too.
    let archiveName = null, tmpDir = null, archiveBytes = null;
    if (archOpts.archive || archOpts.archiveOnly) {
      tmpDir = path.join(os.homedir(), '.local', 'share', 'amelie', 'tmp');
      archiveName = path.basename(await this.createArchive(tmpDir));
    }
    try {
      // Folder snapshot → dated subfolder <base>/<YYYY-MM-DD>/ (skipped in
      // "archive only" mode). putdir uploads each tree in ONE SMB session.
      let dateFolder = null;
      if (!archOpts.archiveOnly) {
        dateFolder = this._snapshotName();
        const snap = base + '/' + dateFolder;
        await this._smb(cfg, ['putdir', this.notesDir, snap + '/notes'], { timeout: 1800000 });
        await this._smb(cfg, ['putdir', this.attachmentsDir, snap + '/attachments'], { timeout: 1800000 });
        // Envelope header alongside notes/ so the snapshot is restorable on a new PC.
        if (fs.existsSync(this._vaultHeaderPath())) {
          await this._smb(cfg, ['put', this._vaultHeaderPath(), snap + '/.amelie-vault.json'], { timeout: 60000 }).catch(() => {});
        }
      }
      if (archiveName) {
        // Measure it before uploading: the local copy is deleted in the finally
        // below, and the size is what a later check compares against on the share.
        try { archiveBytes = fs.statSync(path.join(tmpDir, archiveName)).size; } catch (_) {}
        await this._smb(cfg, ['put', path.join(tmpDir, archiveName), base + '/' + archiveName], { timeout: 1800000 });
      }
      console.log('[Samba] push done', archiveName ? `(+ ${archiveName})` : '');

      // Remote retention: keep only the newest N .tar.gz on the share.
      if (archiveName && cfg.keepLast > 0) {
        try { await this._smbPruneArchives(cfg, base, cfg.keepLast); }
        catch (e) { console.warn('[Samba] remote archive rotation failed:', e.message); }
      }
      // Remote retention: keep only the newest N dated snapshot folders.
      if (dateFolder && cfg.keepLast > 0) {
        try { await this._smbPruneDatedFolders(cfg, base, cfg.keepLast); }
        catch (e) { console.warn('[Samba] dated folder rotation failed:', e.message); }
      }
      // Mark this as a BACKUP folder so the two-way Sync UI can refuse it.
      try { await this._smbWriteFile(cfg, base, SyncManager._MARK_BACKUP); } catch (_) {}
      return { method: 'smb', archive: archiveName || undefined, archiveBytes: archiveBytes || undefined, dateFolder: dateFolder || undefined };
    } finally {
      if (archiveName && tmpDir) { try { fs.unlinkSync(path.join(tmpDir, archiveName)); } catch (_) {} }
    }
  }

  /** Keep only the newest `keepLast` YYYY-MM-DD snapshot folders on the share. */
  async _smbPruneDatedFolders(cfg, subPath, keepLast) {
    const n = parseInt(keepLast);
    if (!n || n < 1) return;
    const list = await this._smbJson(cfg, ['list', subPath], { timeout: 30000 });
    if (!Array.isArray(list)) return;
    const found = [];
    for (const e of list) {
      // Keep only names that are a snapshot timestamp AND a directory (any spelling).
      if (e.dir && SyncManager._SNAPSHOT_RE.test(e.name || '')) found.push(e.name);
    }
    // By the PARSED stamp, oldest first — the day-first name doesn't sort chronologically.
    const sorted = [...new Set(found)]
      .map(n => ({ n, k: SyncManager._snapshotStamp(n) }))
      .filter(x => x.k)
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
      .map(x => x.n);
    const toDelete = sorted.slice(0, Math.max(0, sorted.length - n));
    for (const d of toDelete) { try { await this._smb(cfg, ['deltree', subPath + '/' + d], { timeout: 120000 }); } catch (_) {} }
    if (toDelete.length) console.log('[Samba] Rotation: removed', toDelete.length, 'old dated folders');
  }

  /**
   * Recursively list files under `base` on the share → { relPathUnderBase: mtimeMs }.
   *
   * THROWS when the share cannot be read. "Unreachable" and "empty" are
   * different answers and must STAY different — the same rule _twowayRemoteSignature
   * already states for every other transport, which this one quietly broke by
   * swallowing its error into `{}`.
   *
   * What that cost (2026-09-10): with the NAS off the network, the tick's cheap
   * question came back as an empty share every time, i.e. "everything over there
   * changed", so it started a FULL pass every 30 seconds — each one minutes long,
   * because every SMB call has to reach its timeout first. The engine was then
   * never idle, `_busy()` was true at every moment, and a local .tar.gz backup
   * that needs no network at all could not run again.
   *
   * An empty ARRAY from the helper is a real, empty folder: {} and no throw.
   */
  async _smbListRecursive(cfg, base, { withDirs = false } = {}) {
    const entries = await this._smbJson(cfg, ['listr', base], { timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
    // _smbJson answers null when the helper printed something that is not JSON —
    // a failure it may well have exited 0 on. Anything but an array means we did
    // not get a listing, which is not the same as getting an empty one.
    if (!Array.isArray(entries)) throw new Error(`Samba: impossibile leggere la cartella remota "${base}"`);
    const map = {};
    const dirs = [];
    for (const e of entries) {
      if (e.dir) { dirs.push(e.path); continue; }   // kept for the empty-folder sweep
      map[e.path] = +e.mtime || 0;      // path already relative to base, mtime already in ms
    }
    return withDirs ? { map, dirs } : map;
  }

  /**
   * Folders left on the share with nothing in them, deepest first.
   *
   * Deleting a file never removed the folder it was in, so a vault emptied on one PC
   * left the whole tree standing on the share: after serekkr's test on 12/10/2026,
   * 1233 files were deleted and 162 empty folders stayed, which is exactly what he
   * saw when he said the files were still there. A folder is only on the share
   * because a file was put in it (the helper's `put` creates the parents), so one
   * with no files left under it is a leftover, not something to keep.
   */
  static _emptyDirsDeepestFirst(dirs, filesLeft) {
    const keep = new Set();
    for (const f of filesLeft) {
      let d = path.posix.dirname(f);
      while (d && d !== '.' && d !== '/') { keep.add(d); d = path.posix.dirname(d); }
    }
    return dirs.filter(d => !keep.has(d)).sort((a, b) => b.split('/').length - a.split('/').length);
  }

  // Build a conflict-copy relative path:
  //   "notes/foo/bar.md" → "notes/foo/bar (conflitto 2026-06-21 1530-05).md".
  // `when` (ms) stamps the LOSING side's mtime so the copy is identifiable.
  _conflictRel(rel, when) {
    const dir  = path.posix.dirname(rel);
    const ext  = path.posix.extname(rel);
    const stem = path.posix.basename(rel, ext);
    const d = new Date(when || Date.now());
    const p2 = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
    const name = `${stem} (conflitto ${stamp})${ext}`;
    return dir === '.' ? name : `${dir}/${name}`;
  }

  // App METADATA files (basename starts with "."), e.g. notes/.amelie-order.json —
  // the sidebar tree order. They are rewritten on every device independently and
  // legitimately diverge, so the two-way "both changed" case would spawn a conflict
  // copy on EVERY pass — endless ".amelie-order (conflitto …).json" junk, never a
  // real note. For these, skip conflict copies and resolve last-write-wins instead
  // (the app already merges tree order on load). User notes are never dot-files, so
  // this never suppresses a conflict copy that matters (serekkr 06/12/2026).
  _isMetaRel(rel) {
    return path.posix.basename(String(rel || '')).startsWith('.');
  }

  /**
   * PURE per-file two-way decision (no I/O, unit-tested). Given the local mtime
   * `L`, remote mtime `R` (either undefined if absent), the last-sync baseline
   * `base` ({r,l} or null), whether this is the first sync of the share, and the
   * conflict-copy preference, return the action to take:
   *   adopt    — both present, assume in sync, just record the baseline
   *   skip     — neither side changed since baseline
   *   upload   — push local → remote
   *   download — pull remote → local
   *   conflict — both changed since baseline; {winner:'local'|'remote'} = newer
   *   delete-remote — file was deleted locally on purpose → remove it on the share
   *   delete-local  — file was deleted on the other PC → remove it here
   * With conflictCopies OFF a both-changed case degrades to last-write-wins
   * (upload if local is newer, else download) — the older edit is overwritten.
   * Delete propagation only fires when propagateDeletes is on AND the file had a
   * baseline (was in sync before); a delete never beats a concurrent edit on the
   * other side (that side's edit is resurrected instead).
   *
   * Two tolerances, because there are two questions. TOL is for L against R, two
   * different clocks. Against the BASELINE each side is compared with its own earlier
   * time, same file and same clock, so any later time is a change: with the 3 s
   * tolerance there, a note saved within 3 s of its last sync was skipped, and the skip
   * then recorded the new time as synced — that edit never left (16/12/2026).
   */
  _twowayDecide(L, R, base, firstRun, conflictCopies, propagateDeletes, TOL = 3000, SAME = SyncManager._SAME_FILE_MS) {
    const has = v => v != null;
    if (!has(L) && !has(R)) return { action: 'skip' };
    if (!has(L) && has(R)) {
      // Absent locally, present remotely. With delete-propagation + a baseline
      // (in sync before), a local disappearance = an on-purpose delete → remove
      // it on the share, UNLESS the remote changed since (edited elsewhere) →
      // resurrect that edit instead.
      if (propagateDeletes && base) return (R > base.r + SAME) ? { action: 'download' } : { action: 'delete-remote' };
      return { action: 'download' };
    }
    if (has(L) && !has(R)) {
      // Present locally, absent remotely (mirror): deleted on the other PC →
      // remove here, unless we edited it locally since the baseline → keep mine.
      if (propagateDeletes && base) return (L > base.l + SAME) ? { action: 'upload' } : { action: 'delete-local' };
      return { action: 'upload' };
    }
    // Both present. No baseline (first sync of the share, or a pre-existing
    // untracked file): we can't prove a concurrent edit, so resolve by
    // last-write-wins — never a conflict copy, that would be spurious.
    if (firstRun || !base) {
      if (Math.abs(L - R) <= TOL) return { action: 'adopt' };
      return L >= R ? { action: 'upload' } : { action: 'download' };
    }
    const localChanged  = L > base.l + SAME;
    const remoteChanged = R > base.r + SAME;
    if (!localChanged && !remoteChanged) return { action: 'skip' };
    if (localChanged && !remoteChanged)  return { action: 'upload' };
    if (!localChanged && remoteChanged)  return { action: 'download' };
    if (conflictCopies) return { action: 'conflict', winner: L >= R ? 'local' : 'remote' };
    return L >= R ? { action: 'upload' } : { action: 'download' };
  }

  /**
   * After a pass: give the files WE uploaded the server's own time as baseline, instead
   * of this PC's. Only those: pinning every file also marked as seen whatever another
   * device had written while the pass ran, and that edit never came down (16/12/2026).
   * No listing (`after` null) → keep our clock plus a margin, so a server a little ahead
   * does not look edited; the next pass settles it on the real time.
   */
  static _pinOurs(st, ours, after) {
    for (const rel of ours) {
      if (!st[rel] || typeof st[rel] !== 'object') continue;
      if (after && (rel in after)) st[rel].r = after[rel];
      else if (!after) st[rel].r += 3000;
    }
  }

  /** The time a file really has on this disk, or `fallback` if it cannot be read. */
  static _mtimeOr(abs, fallback) { try { return fs.statSync(abs).mtimeMs; } catch (_) { return fallback; } }

  /**
   * Would a pass deleting `n` of `total` files be a mass delete worth stopping for?
   * Twenty files or more, or at least five that are 10% of that side — or every one
   * of them, from two up. Deleting a note or a small folder never gets there; a big
   * clean-up or reorganisation does, and so does emptying a vault. It used to be "more
   * than half", and a clean-up of 455 files out of ~1235 (37%) went through without a
   * word (serekkr 10/12/2026: "non mi ha chiesto se voglio tenere i file o cancellare
   * i vecchi"; he chose ≥20 files or ≥10%). Same idea as Nextcloud's "all files
   * removed" prompt and rclone bisync's --max-delete.
   */
  static _isMassDelete(n, total) {
    if (n < 2) return false;
    return n >= total || n >= 20 || (n >= 5 && n >= total * 0.10);
  }

  /**
   * Stop a two-way pass that is about to delete most of one side, and ask.
   *
   * Runs on the full plan BEFORE anything is transferred, so every answer leaves
   * both sides exactly as they were until it is given:
   *   delete  — go ahead, the deletion was meant (a fresh start, a clean-up)
   *   restore — put the files back where they are missing instead of deleting
   *             them on the side that still has them
   *   cancel  — nothing happens; the pass throws with `heldDeletes`, and the next
   *             pass that finds the same plan asks again
   * Reported 2026-09-29: the user emptied the vault to start over while the
   * baselines still listed 1258 files, and the first new note would have removed
   * all of them from the NAS without a word.
   */
  // Returns the remote paths the user agreed to delete, so the caller can remember
  // them: whatever is still on the server at the next pass has to be deleted then,
  // not read as a new file and downloaded back. That is how three images serekkr had
  // deleted came back into an emptied vault (12/10/2026).
  async _holdMassDelete(plan, { remoteTotal, localTotal, target }) {
    const approvedRemote = [];
    for (const where of ['remote', 'local']) {
      const act = where === 'remote' ? 'delete-remote' : 'delete-local';
      // Every mass delete is asked about, every time — including the leftovers of one
      // already agreed to. Tried the other way on 12/10/2026 (remember the answer, do
      // not ask again for the same paths) and serekkr said no: "perché voglio che mi
      // chieda". Cancelling a lot of files on the other side is exactly the moment a
      // question is worth its interruption, and the memory of the approval is there to
      // decide WHAT to do with the leftovers, not to skip asking.
      const hits = plan.filter(p => p.d.action === act);
      const total = where === 'remote' ? remoteTotal : localTotal;
      if (!SyncManager._isMassDelete(hits.length, total)) continue;
      console.warn(`[Two-way] would delete ${hits.length} of ${total} files (${where}) — asking first`);
      this._progress({ op: 'twoway', phase: 'waiting', total: hits.length });
      const choice = await this._askMassDelete({ where, count: hits.length, total, target,
                                                 examples: hits.map(p => p.rel) });   // all of them: the list scrolls (17/12/2026)
      if (choice === 'delete') {
        if (where === 'remote') approvedRemote.push(...hits.map(h => h.rel));
        continue;
      }
      if (choice === 'restore') {
        for (const p of hits) p.d = { action: where === 'remote' ? 'download' : 'upload' };
        continue;
      }
      const e = new Error(`stopped before deleting ${hits.length} of ${total} files `
        + (where === 'remote' ? `on ${target}` : 'on this computer') + ' — nothing was changed');
      e.heldDeletes = { where, count: hits.length, total, target };
      throw e;
    }
    return approvedRemote;
  }

  /**
   * Ask the main window's renderer (it has the translations and the in-theme modal)
   * and wait for 'delete' | 'restore' | 'cancel'. No window, a window closed while
   * asking, or 30 minutes without an answer all mean 'cancel'. While a question is
   * open the engine counts as busy, so the 30-second timer cannot start a second
   * pass and a second question behind it.
   */
  _askMassDelete(info) {
    let win = null;
    try {
      win = (SyncManager.askWindow && SyncManager.askWindow()) || null;
      if (!win) win = require('electron').BrowserWindow.getAllWindows()[0] || null;
    } catch (_) {}
    if (!win || win.isDestroyed()) return Promise.resolve('cancel');
    if (!this._massDeleteAsks) this._massDeleteAsks = new Map();
    const id = `md-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      const onClosed = () => done('cancel');
      const timer = setTimeout(() => done('cancel'), 30 * 60 * 1000);
      const done = (choice) => {
        if (!this._massDeleteAsks.has(id)) return;
        this._massDeleteAsks.delete(id);
        clearTimeout(timer);
        try { win.removeListener('closed', onClosed); } catch (_) {}
        resolve(choice === 'delete' || choice === 'restore' ? choice : 'cancel');
      };
      this._massDeleteAsks.set(id, done);
      win.once('closed', onClosed);
      win.webContents.send('sync:massDelete', { id, ...info });
    });
  }

  /** The renderer's answer to _askMassDelete. */
  answerMassDelete(id, choice) {
    const done = this._massDeleteAsks && this._massDeleteAsks.get(id);
    if (done) done(choice);
  }

  /**
   * Two-way sync of the vault (notes + attachments) with a folder on the SMB
   * share, over smbclient (no mount). Per-file decision via _twowayDecide:
   * upload / download / skip, or — when "Copie-conflitto" is on and BOTH sides
   * changed — keep both (loser saved as a "(conflitto …)" copy, winner canonical).
   * Baselines (remote+local mtime) are stored per file so our own uploads don't
   * bounce back. Same-LAN time assumption.
   */
  async _twowaySamba(cfg, subPath) {
    // `service` string kept ONLY as the two-way-state key (same format as before,
    // so existing per-folder baselines survive this migration off smbclient).
    const service = '//' + (cfg.host || cfg.ip) + '/' + cfg.share;
    const base = String(subPath).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');   // forward-slash for amelie-smb
    // Ensure base + the two subfolders exist (mkdirp is recursive).
    try { await this._smb(cfg, ['mkdirp', base + '/notes']); } catch (_) {}
    try { await this._smb(cfg, ['mkdirp', base + '/attachments']); } catch (_) {}
    try { await this._smb(cfg, ['mkdirp', base + '/todo']); } catch (_) {}

    const remote = await this._smbListRecursive(cfg, base);
    const localNotes = this._getAllLocalFiles(this.notesDir, '').filter(f => !f.relPath.startsWith('attachments/')).map(f => ({ rel: 'notes/' + f.relPath, abs: f.absPath }));
    const localAtt   = this._getAllLocalFiles(this.attachmentsDir, '').map(f => ({ rel: 'attachments/' + f.relPath, abs: f.absPath }));
    const localTodo  = this._getAllLocalFiles(this.todoDir, '').map(f => ({ rel: 'todo/' + f.relPath, abs: f.absPath }));
    const local = [...localNotes, ...localAtt, ...localTodo];
    const localMap = {};
    for (const f of local) localMap[f.rel] = fs.statSync(f.abs).mtimeMs;
    const TOL = 3000;

    const held = await this._holdForPassword(local, Object.keys(remote), remote[SyncManager._HEADER],
      (to) => this._smb(cfg, ['get', base + '/' + SyncManager._HEADER, to], { timeout: 60000 }));
    if (held) return { method: 'smb-twoway', ...held };

    // SYNC STATE: smbclient's `put` stamps remote files with the UPLOAD time,
    // so after our own upload every remote file looks "newer" than the local
    // copy and the next sync would re-download the whole vault. The state file
    // remembers the remote mtime each file had when we last considered it in
    // sync — only files whose remote mtime moved PAST that baseline (edited
    // elsewhere) or missing locally get downloaded.
    const stateFile = path.join(os.homedir(), '.local', 'share', 'amelie', 'twoway-state.json');
    let allState = {};
    try { allState = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (_) {}
    const stateKey = `${service}/${base.replace(/\//g, '\\')}`;   // backslash base → same key as pre-migration
    const firstRun = !allState[stateKey];
    const st = allState[stateKey] || {};
    // Paths the user said to delete on the server in an earlier pass and that are
    // still there. Kept beside the baseline (own key, prefixed so it can never be
    // mistaken for a file) because the next pass has no other way to tell a file the
    // user killed from a file somebody else just added.
    const pendKey = `__massdel__${stateKey}`;
    const approvedDel = new Set(Array.isArray(allState[pendKey]) ? allState[pendKey] : []);

    // "Copie-conflitto" preference (sync.twoway.conflictCopies). Default ON
    // (no silent data loss) unless explicitly turned off.
    const conflictCopies = this.config?.sync?.twoway?.conflictCopies !== false;
    // Deletions ALWAYS propagate (delete on one PC → removed everywhere) — that's
    // normal sync behaviour, decoupled from the conflict-copies toggle. Protected
    // from a failed/empty remote listing by the anti-wipe guard below.
    const propagateDeletes = this.config?.sync?.twoway?.propagateDeletes !== false;

    // Baseline accessor: state entries are { r, l } (remote+local mtime at last
    // sync). Legacy entries were a bare number (remote-only) — read both fields
    // from it so an upgraded vault keeps working without a false conflict.
    const getBase = (rel) => {
      const v = st[rel];
      if (v == null) return null;
      if (typeof v === 'number') return { r: v, l: v };
      return { r: +v.r || 0, l: +v.l || 0 };
    };
    const absOf = (rel) => {
      const r = String(rel);
      const dir = this._dirForRel(r);
      const sub = this._subForRel(r);
      const p = path.join(dir, sub);
      // rel can come from the UNTRUSTED remote listing — a malicious/compromised
      // server could serve a name with `../` to write outside the vault. Confine
      // the resolved path to its notes/attachments/todo root.
      const root = path.resolve(dir);
      const res = path.resolve(p);
      if (res !== root && !res.startsWith(root + path.sep)) throw new Error('Unsafe sync path: ' + r);
      return p;
    };
    // Files that did not move. Each transfer swallows its own failure so one odd file
    // cannot stop the pass — but a pass where files failed (share full, connection
    // dropped half-way) must NOT end as a success: it is reported once at the end,
    // after the state is saved (serekkr 08/12/2026).
    const xferFail = { n: 0, first: null };
    const ours = new Set();   // uploaded by this pass: the only baselines carrying our clock
    const uploadRel = async (rel) => {
      // put creates the parent folders on the share automatically (mkdirp).
      try { await this._smb(cfg, ['put', absOf(rel), base + '/' + rel], { timeout: 600000 }); ours.add(rel); return true; }
      catch (e) { xferFail.n++; if (!xferFail.first) xferFail.first = e.message; return false; }
    };
    const downloadRel = async (rel, destAbs) => {
      const abs = destAbs || absOf(rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      if (!destAbs && this.beforeOverwrite) this.beforeOverwrite(abs);   // keeps the text it replaces (versions.js)
      try { await this._smb(cfg, ['get', base + '/' + rel, abs], { timeout: 600000 }); return true; }
      catch (e) { xferFail.n++; if (!xferFail.first) xferFail.first = e.message; return false; }
    };
    const deleteRemoteRel = async (rel) => {
      // Already gone = success too.
      try { await this._smb(cfg, ['del', base + '/' + rel], { timeout: 60000 }); return true; }
      catch (e) { return /NO_SUCH_FILE|NOT_FOUND|not exist|no such/i.test(e.message || ''); }
    };
    const deleteLocalRel = (rel) => {
      const abs = absOf(rel);
      try { fs.unlinkSync(abs); } catch (e) { if (e.code !== 'ENOENT') return false; }
      // Best-effort: prune now-empty parent dirs up to (but not including) the root.
      let dir = path.dirname(abs);
      const stopAt = this._dirForRel(rel);
      while (dir.startsWith(stopAt) && dir !== stopAt) {
        try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); else break; } catch (_) { break; }
        dir = path.dirname(dir);
      }
      return true;
    };
    // Push a freshly-created local conflict copy up so the other PC gets it too.
    const pushConflictCopy = async (cRel) => {
      const cAbs = absOf(cRel);
      if (!fs.existsSync(cAbs)) return;
      localMap[cRel] = fs.statSync(cAbs).mtimeMs;
      if (await uploadRel(cRel)) { uploaded++; st[cRel] = { r: Date.now(), l: localMap[cRel] }; }
    };

    // Union of every file seen on either side (markers/strays excluded).
    const allRels = new Set();
    for (const f of local) allRels.add(f.rel);
    for (const rel of Object.keys(remote)) {
      if (this._isVaultRel(rel)) allRels.add(rel);
    }

    // SAFETY: never let an empty remote listing turn into a mass local wipe.
    // A listing that FAILED now throws before it can reach this point, so what is
    // left to guard is one that came back successfully empty when it should not
    // have; if we've synced before (baselines exist) or have local files, that
    // still almost certainly means something went wrong on the other end → skip
    // delete propagation this run.
    let pd = propagateDeletes;
    if (pd) {
      const remoteCount = Object.keys(remote).filter(r => this._isVaultRel(r)).length;
      if (remoteCount === 0 && (Object.keys(st).length > 0 || local.length > 0)) {
        pd = false;
        console.warn('[Two-way] remote listing empty but baseline/local non-empty — skipping delete propagation this run (suspected listing failure)');
      }
    }

    // Decide everything first, so a mass delete can be stopped before any of it runs.
    const plan = [...allRels].map(rel => ({ rel, L: localMap[rel], R: remote[rel],
      d: this._twowayDecide(localMap[rel], remote[rel], getBase(rel), firstRun, conflictCopies && !this._isMetaRel(rel), pd, TOL) }));
    // A leftover of an approved mass delete is not a new file: delete it, do not
    // fetch it. Only while it is absent locally — if it is back on this PC, the user
    // put it back and it is theirs again.
    for (const p of plan) {
      if (approvedDel.has(p.rel) && localMap[p.rel] === undefined && p.d.action === 'download') {
        p.d = { action: 'delete-remote' };
      }
    }
    const approved = await this._holdMassDelete(plan, {
      remoteTotal: Object.keys(remote).filter(r => this._isVaultRel(r)).length,
      localTotal: local.length,
      target: `${cfg.host || cfg.ip}/${cfg.share}/${base}`,
    });
    for (const rel of approved || []) approvedDel.add(rel);

    let uploaded = 0, downloaded = 0, conflicts = 0, deleted = 0;
    // What this pass actually did, file by file — the sync report (see _saveTwowayReport).
    const log = this._twowayLog = [];
    const work = plan.filter(p => p.d.action !== 'adopt' && p.d.action !== 'skip').length;
    let step = 0;
    for (const { rel, L, R, d } of plan) {
      if (d.action !== 'adopt' && d.action !== 'skip') this._progress({ op: 'twoway', phase: 'transfer', done: ++step, total: work, action: d.action, file: rel });
      if (d.action === 'adopt' || d.action === 'skip') {
        st[rel] = { r: R || 0, l: L || 0 };
      } else if (d.action === 'upload') {
        if (await uploadRel(rel)) { uploaded++; log.push(['up', rel]); st[rel] = { r: Date.now(), l: L }; }
      } else if (d.action === 'download') {
        if (await downloadRel(rel)) { downloaded++; log.push(['down', rel]); try { const t = R / 1000; fs.utimesSync(absOf(rel), t, t); } catch (_) {} st[rel] = { r: R, l: SyncManager._mtimeOr(absOf(rel), R) }; }
      } else if (d.action === 'delete-remote') {
        if (await deleteRemoteRel(rel)) { deleted++; log.push(['del-remote', rel]); delete st[rel]; approvedDel.delete(rel); console.warn('[Two-way] deleted on share (propagated):', rel); }
      } else if (d.action === 'delete-local') {
        if (deleteLocalRel(rel)) { deleted++; log.push(['del-local', rel]); delete st[rel]; console.warn('[Two-way] deleted locally (propagated from other PC):', rel); }
      } else if (d.action === 'conflict') {
        const abs  = absOf(rel);
        // SPURIOUS-conflict guard: both mtimes moved past the baseline, but the
        // CONTENT can still be identical — e.g. the share received a byte-for-byte
        // copy from another device (the phone) with a fresh mtime. Fetch the remote
        // ONCE to a temp file and compare bytes; if equal it is NOT a real conflict,
        // so just re-adopt the baseline and keep ONE copy (no "(conflitto …)" junk).
        const tmpAbs = abs + '.conflict-tmp';
        let remoteOk = false;
        try { remoteOk = await downloadRel(rel, tmpAbs); } catch (_) {}
        let identical = false;
        if (remoteOk) {
          try { identical = fs.statSync(abs).size === fs.statSync(tmpAbs).size
                            && fs.readFileSync(tmpAbs).equals(fs.readFileSync(abs)); } catch (_) {}
        }
        if (identical) {
          try { fs.unlinkSync(tmpAbs); } catch (_) {}
          st[rel] = { r: R, l: L };           // in sync after all — just refresh the baseline
          log.push(['skip', rel]);
          continue;                           // no conflict copy, no transfer
        }
        // Real conflict (content differs, or the remote couldn't be read). Stamp the
        // conflict copy with the LOSING side's mtime.
        const cRel = this._conflictRel(rel, d.winner === 'local' ? R : L);
        const cAbs = absOf(cRel);
        fs.mkdirSync(path.dirname(cAbs), { recursive: true });
        if (d.winner === 'local') {
          // Local wins: preserve the remote version as a local conflict copy (reuse
          // the temp we already fetched); only if that succeeds overwrite remote.
          let preserved = false;
          if (remoteOk) { try { fs.renameSync(tmpAbs, cAbs); preserved = true; } catch (_) { try { fs.unlinkSync(tmpAbs); } catch (__) {} } }
          if (preserved) {
            if (await uploadRel(rel)) { uploaded++; st[rel] = { r: Date.now(), l: L }; }
            await pushConflictCopy(cRel);
            conflicts++; log.push(['conflict', rel, cRel]);
            console.warn('[Two-way] conflict on', rel, '→ kept both (local wins)');
          } else {
            console.warn('[Two-way] conflict on', rel, '→ could NOT preserve remote, skipped this round');
          }
        } else {
          // Remote wins: drop the temp, preserve local as a conflict copy (rename),
          // then pull remote to the canonical name. Restore on a failed download.
          try { fs.unlinkSync(tmpAbs); } catch (_) {}
          try { fs.renameSync(abs, cAbs); } catch (_) {}
          if (await downloadRel(rel)) {
            downloaded++; try { const t = R / 1000; fs.utimesSync(abs, t, t); } catch (_) {} st[rel] = { r: R, l: SyncManager._mtimeOr(abs, R) };
            await pushConflictCopy(cRel);
            conflicts++; log.push(['conflict', rel, cRel]);
            console.warn('[Two-way] conflict on', rel, '→ kept both (remote wins)');
          } else {
            try { fs.renameSync(cAbs, abs); } catch (_) {}   // restore: no data lost
            console.warn('[Two-way] conflict on', rel, '→ download failed, restored local, retry next run');
          }
        }
      }
    }

    // Clock-skew reconcile: our uploads recorded baseline.r = client Date.now(),
    // but the file's mtime on the SERVER uses the server clock. If the two differ
    // (NAS vs PC), an in-sync file would look "remote-changed" next run — which
    // would resurrect a local deletion (delete misread as a remote edit) or cause
    // spurious re-downloads. Re-list once and pin baseline.r to the REAL remote
    // mtime so subsequent comparisons are against the server's own clock.
    let pinned = false;
    try {
      const { map: after, dirs } = await this._smbListRecursive(cfg, base, { withDirs: true });
      SyncManager._pinOurs(st, ours, after);
      pinned = true;
      // …and while the listing is in hand, take away the folders nothing is left in.
      // They are only there because files were put in them, so an empty one is the
      // shadow of a deletion — 162 of them stood on serekkr's share after a vault was
      // emptied, which is what "the files are still there" looked like (12/10/2026).
      // Six at a time: each removal is its own SMB session, and 162 in a row is a
      // minute of nothing happening.
      const empties = SyncManager._emptyDirsDeepestFirst(dirs, Object.keys(after));
      if (empties.length) {
        console.log(`[Two-way] ${empties.length} cartelle rimaste vuote sulla share — le tolgo`);
        this._progress({ op: 'twoway', phase: 'transfer', done: 0, total: empties.length, action: 'delete-remote', file: '' });
        // Deepest first, and level by level: a parent can only go once its children
        // have, so the batches follow the depth instead of racing it.
        let done = 0;
        const byDepth = new Map();
        for (const d of empties) { const k = d.split('/').length; (byDepth.get(k) || byDepth.set(k, []).get(k)).push(d); }
        for (const depth of [...byDepth.keys()].sort((a, b) => b - a)) {
          const level = byDepth.get(depth);
          for (let i = 0; i < level.length; i += 6) {
            await Promise.all(level.slice(i, i + 6).map(async (d) => {
              try { await this._smb(cfg, ['del', base + '/' + d], { timeout: 60000 }); } catch (_) { /* someone put a file back */ }
              this._progress({ op: 'twoway', phase: 'transfer', done: ++done, total: empties.length, action: 'delete-remote', file: d });
            }));
          }
        }
      }
    } catch (_) {}
    if (!pinned) SyncManager._pinOurs(st, ours, null);

    // Envelope vault header (.amelie-vault.json) — transport it alongside notes/
    // and attachments/ so a 2nd PC syncing this share adopts the wrapped DEK +
    // salt and can unlock with just the password. Newer mtime wins; never deleted.
    const HDR = '.amelie-vault.json';
    const localHdr = this._vaultHeaderPath();
    const localHdrMtime = fs.existsSync(localHdr) ? fs.statSync(localHdr).mtimeMs : 0;
    const remoteHdrMtime = (HDR in remote) ? remote[HDR] : 0;
    if (localHdrMtime && (!remoteHdrMtime || localHdrMtime > remoteHdrMtime + TOL)) {
      try {
        await this._smb(cfg, ['put', localHdr, base + '/' + HDR], { timeout: 60000 });
        // Stamp local ≈ now so the freshly-uploaded remote copy isn't re-pulled next run.
        uploaded++; try { const t = Date.now() / 1000; fs.utimesSync(localHdr, t, t); } catch (_) {}
      } catch (_) {}
    } else if (remoteHdrMtime && localHdrMtime && remoteHdrMtime > localHdrMtime + TOL) {
      fs.mkdirSync(path.dirname(localHdr), { recursive: true });
      try {
        await this._smb(cfg, ['get', base + '/' + HDR, localHdr], { timeout: 60000 });
        downloaded++; try { const t = remote[HDR] / 1000; fs.utimesSync(localHdr, t, t); } catch (_) {}
      } catch (_) {}
    }

    // Persist the baseline for the next run.
    // What is still waiting to go from the server. Anything no longer there is done
    // with; the key disappears when the list empties, so this cannot grow for ever.
    for (const rel of [...approvedDel]) if (!(rel in remote)) approvedDel.delete(rel);
    if (approvedDel.size) allState[pendKey] = [...approvedDel]; else delete allState[pendKey];
    try { allState[stateKey] = st; fs.writeFileSync(stateFile, JSON.stringify(allState), 'utf8'); } catch (_) {}
    console.log(`[Two-way] Samba done: ↑${uploaded} ↓${downloaded}${deleted ? ` ✗${deleted} eliminati` : ''}${conflicts ? ` ⚠${conflicts} conflitti (entrambe le versioni tenute)` : ''}`);
    if (xferFail.n) throw new Error(SyncManager._xferFailText(xferFail));
    return { method: 'smb-twoway', uploaded, downloaded, deleted, conflicts };
  }

  // List every FILE recursively under a WebDAV base dir → { rel: mtimeMs }.
  // rel is the path relative to base (e.g. "notes/foo.md"). Returns {} on error.
  async _webdavTwowayList(client, base) {
    const out = {};
    const items = await client.getDirectoryContents(base, { deep: true });
    const baseN = base.replace(/\/+$/, '');
    for (const it of items) {
      if (it.type !== 'file') continue;
      let rel = decodeURIComponent(it.filename || '');
      if (rel.startsWith(baseN + '/')) rel = rel.slice(baseN.length + 1);
      else rel = rel.replace(/^\/+/, '');
      rel = rel.replace(/^\/+/, '');
      if (!rel) continue;
      out[rel] = new Date(it.lastmod).getTime();
    }
    return out;
  }

  /**
   * Two-way sync of the vault (notes + attachments) with a folder on a WebDAV
   * server (e.g. Nextcloud). Same engine as _twowaySamba — per-file _twowayDecide
   * (upload/download/skip, conflict-copies, delete propagation), per-file baseline
   * in twoway-state.json (keyed by webdav:url/base) so our own uploads don't bounce
   * back, anti-wipe guard on an empty/failed listing, clock-skew reconcile. Runs
   * entirely in main over the `webdav` client (no CSP/CORS — see [[amelie-webdav-test]]).
   */
  async _twowayWebdav(wcfg) {
    const url = (wcfg.url || '').trim();
    if (!url) throw new Error('Two-way WebDAV: URL mancante');
    const base = '/' + String(wcfg.remotePath || 'amelie/sync').replace(/^\/+|\/+$/g, '');
    const client = this._openWebdav(url, wcfg);
    // Folders, all of them, before the first PUT: one flat MKCOL each, shallowest
    // level first, six at a time — never { recursive: true } from inside an upload.
    //
    // Measured against the real Nextcloud on 13/10/2026: six uploads each asking for
    // their own folder with recursive:true RACE over the ancestors they share. One
    // wins the MKCOL and the others get a 405, and the webdav client gives up the
    // rest of its chain right there — so the deep folder is never made and every PUT
    // into it answers 404. Nine deep folders out of twelve went missing in the probe,
    // and a first pass over the real vault left 14 files on the floor (they went up
    // on the pass after, which is not the same as working). Under that contention a
    // recursive call cost 5,9 s on average; a flat MKCOL per folder, a level at a
    // time, costs about 360 ms.
    const dirsDone = new Set();
    const ensureDirs = async (dirs) => {
      const want = new Set();
      for (const dir of dirs) {
        let acc = '';
        for (const seg of String(dir).replace(/\/+$/, '').split('/')) {
          if (!seg) continue;
          acc += '/' + seg;
          if (!dirsDone.has(acc)) want.add(acc);
        }
      }
      if (!want.size) return;
      const byDepth = new Map();
      for (const d of want) { const k = d.split('/').length; if (!byDepth.has(k)) byDepth.set(k, []); byDepth.get(k).push(d); }
      for (const k of [...byDepth.keys()].sort((a, b) => a - b)) {
        const lvl = byDepth.get(k);
        for (let i = 0; i < lvl.length; i += SyncManager._WEBDAV_PAR) {
          await Promise.all(lvl.slice(i, i + SyncManager._WEBDAV_PAR).map(async (d) => {
            // 405/409 is the server saying it is already there — the answer we wanted.
            try { await client.createDirectory(d); }
            catch (e) { if (!/\b40[59]\b|method not allowed/i.test(e.message || '')) console.warn('[Two-way WebDAV] mkcol failed', d, e.message); }
            dirsDone.add(d);
          }));
        }
      }
    };

    // The listing comes FIRST: a folder it shows a file in is a folder that exists,
    // so an ordinary pass spends no request at all on folders, and the BACKUP marker
    // is read off the same answer instead of two more round trips.
    let remote = {}, listed = false;
    try { remote = await this._webdavTwowayList(client, base); listed = true; }
    catch (e) {
      console.warn('[Two-way WebDAV] list failed:', e.message); remote = {};
      // 404 = the sync folder does not exist yet (first pass): carry on and create it.
      // Anything else (server off, wrong password, bad certificate) used to carry on
      // too, every transfer then failed in silence, and the pass ended as a SUCCESS
      // with nothing moved — a server that was down read as "nothing to sync".
      if (!SyncManager._webdavIs404(e)) throw new Error(SyncManager._webdavFailureText(e));
    }
    if (listed) {
      const baseN = base.replace(/\/+$/, '');
      dirsDone.add(baseN);
      for (const rel of Object.keys(remote)) {
        const parts = String(rel).split('/'); parts.pop();
        let d = baseN;
        for (const seg of parts) { d += '/' + seg; dirsDone.add(d); }
      }
    }
    if (!listed || !Object.keys(remote).length) await ensureDirs([base + '/notes', base + '/attachments', base + '/todo']);

    // Refuse a folder already claimed by BACKUP (same rule as Samba). The backup
    // side refuses a folder claimed by SYNC (.amelie-sync) — see _syncWebDAV.
    if ((listed && (SyncManager._MARK_BACKUP in remote || 'amelie-backup' in remote)) ||
        (!listed && (await this._webdavHasFile(client, base, SyncManager._MARK_BACKUP) || await this._webdavHasFile(client, base, 'amelie-backup'))))
      throw new Error('Two-way: questa cartella WebDAV è usata per il BACKUP — scegline un\'altra o elimina il file ".amelie-backup".');

    const localNotes = this._getAllLocalFiles(this.notesDir, '').filter(f => !f.relPath.startsWith('attachments/')).map(f => ({ rel: 'notes/' + f.relPath, abs: f.absPath }));
    const localAtt   = this._getAllLocalFiles(this.attachmentsDir, '').map(f => ({ rel: 'attachments/' + f.relPath, abs: f.absPath }));
    const localTodo  = this._getAllLocalFiles(this.todoDir, '').map(f => ({ rel: 'todo/' + f.relPath, abs: f.absPath }));
    const local = [...localNotes, ...localAtt, ...localTodo];
    const localMap = {};
    for (const f of local) localMap[f.rel] = fs.statSync(f.abs).mtimeMs;
    const TOL = 3000;

    const held = await this._holdForPassword(local, Object.keys(remote), remote[SyncManager._HEADER],
      async (to) => fs.writeFileSync(to, Buffer.from(await client.getFileContents(base + '/' + SyncManager._HEADER, { format: 'binary' }))));
    if (held) return { method: 'webdav-twoway', ...held };

    const stateFile = path.join(os.homedir(), '.local', 'share', 'amelie', 'twoway-state.json');
    let allState = {};
    try { allState = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (_) {}
    const stateKey = `webdav:${url}/${base}`;
    const firstRun = !allState[stateKey];
    const st = allState[stateKey] || {};
    // Same memory as the Samba side (see there): what the user agreed to delete on
    // the server and is still up.
    const pendKey = `__massdel__${stateKey}`;
    const approvedDel = new Set(Array.isArray(allState[pendKey]) ? allState[pendKey] : []);
    const conflictCopies = this.config?.sync?.twoway?.conflictCopies !== false;
    const propagateDeletes = this.config?.sync?.twoway?.propagateDeletes !== false;

    const getBase = (rel) => { const v = st[rel]; if (v == null) return null; if (typeof v === 'number') return { r: v, l: v }; return { r: +v.r || 0, l: +v.l || 0 }; };
    const absOf = (rel) => {
      const r = String(rel);
      const dir = this._dirForRel(r);
      const sub = this._subForRel(r);
      const p = path.join(dir, sub);
      // rel can come from the UNTRUSTED remote listing — a malicious/compromised
      // server could serve a name with `../` to write outside the vault. Confine
      // the resolved path to its notes/attachments/todo root.
      const root = path.resolve(dir);
      const res = path.resolve(p);
      if (res !== root && !res.startsWith(root + path.sep)) throw new Error('Unsafe sync path: ' + r);
      return p;
    };
    const remoteOf = (rel) => base + '/' + rel;
    const xferFail = { n: 0, first: null };   // see _twowaySamba
    const ours = new Set();
    const uploadRel = async (rel) => {
      try {
        const abs = absOf(rel);
        const dir = rel.split('/').slice(0, -1).join('/');
        if (dir && !dirsDone.has(base + '/' + dir)) await ensureDirs([base + '/' + dir]);
        // File grandi (es. PDF/video allegati) → upload a CHUNK, come il backup: un allegato
        // oltre il limite del server (client_max_body_size / timeout) altrimenti fallisce il
        // suo singolo PUT (serekkr 12/11/2026, "se ho pdf grandi"). Le note piccole restano
        // al PUT singolo (niente overhead di 3 richieste per un file da pochi KB).
        let big = false;
        try { big = fs.statSync(abs).size > 10 * 1024 * 1024; } catch (_) {}
        if (big) {
          try {
            const ok = await this._webdavChunkedUpload(abs, (base + '/' + rel).replace(/^\/+/, ''), wcfg);
            if (ok) { ours.add(rel); return true; }   // caricato a chunk; se false (non Nextcloud) cade al PUT singolo
          } catch (e) {
            console.warn('[Two-way WebDAV] chunked upload failed, single PUT:', rel, e.message);
          }
        }
        await client.putFileContents(remoteOf(rel), fs.readFileSync(abs), { overwrite: true });
        ours.add(rel);
        return true;
      } catch (e) { console.warn('[Two-way WebDAV] upload failed', rel, e.message); xferFail.n++; if (!xferFail.first) xferFail.first = SyncManager._webdavFailureText(e); return false; }
    };
    const downloadRel = async (rel, destAbs) => {
      try {
        const abs = destAbs || absOf(rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const buf = await client.getFileContents(remoteOf(rel), { format: 'binary' });
        if (!destAbs && this.beforeOverwrite) this.beforeOverwrite(abs);   // keeps the text it replaces (versions.js)
        fs.writeFileSync(abs, Buffer.from(buf));
        return true;
      } catch (e) { console.warn('[Two-way WebDAV] download failed', rel, e.message); xferFail.n++; if (!xferFail.first) xferFail.first = SyncManager._webdavFailureText(e); return false; }
    };
    const deleteRemoteRel = async (rel) => {
      try { await client.deleteFile(remoteOf(rel)); return true; }
      catch (e) { if (/\b404\b|not found/i.test(e.message || '')) return true; console.warn('[Two-way WebDAV] delete failed', rel, e.message); return false; }
    };
    const deleteLocalRel = (rel) => {
      const abs = absOf(rel);
      try { fs.unlinkSync(abs); } catch (e) { if (e.code !== 'ENOENT') return false; }
      let dir = path.dirname(abs);
      const stopAt = this._dirForRel(rel);
      while (dir.startsWith(stopAt) && dir !== stopAt) {
        try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); else break; } catch (_) { break; }
        dir = path.dirname(dir);
      }
      return true;
    };
    let uploaded = 0, downloaded = 0, conflicts = 0, deleted = 0;
    // What this pass actually did, file by file — the sync report (see _saveTwowayReport).
    const log = this._twowayLog = [];
    const pushConflictCopy = async (cRel) => {
      const cAbs = absOf(cRel);
      if (!fs.existsSync(cAbs)) return;
      localMap[cRel] = fs.statSync(cAbs).mtimeMs;
      if (await uploadRel(cRel)) { uploaded++; st[cRel] = { r: Date.now(), l: localMap[cRel] }; }
    };

    const allRels = new Set();
    for (const f of local) allRels.add(f.rel);
    for (const rel of Object.keys(remote)) { if (this._isVaultRel(rel)) allRels.add(rel); }

    // Anti-wipe: an empty remote listing with existing baseline/local is almost
    // certainly a failed PROPFIND — don't propagate that as a mass delete.
    let pd = propagateDeletes;
    if (pd) {
      const remoteCount = Object.keys(remote).filter(r => this._isVaultRel(r)).length;
      if (remoteCount === 0 && (Object.keys(st).length > 0 || local.length > 0)) {
        pd = false;
        console.warn('[Two-way WebDAV] remote listing empty but baseline/local non-empty — skipping delete propagation this run');
      }
    }

    // Decide everything first, so a mass delete can be stopped before any of it runs.
    const plan = [...allRels].map(rel => ({ rel, L: localMap[rel], R: remote[rel],
      d: this._twowayDecide(localMap[rel], remote[rel], getBase(rel), firstRun, conflictCopies && !this._isMetaRel(rel), pd, TOL) }));
    // Same rule as the Samba side: a leftover of an approved mass delete goes, it
    // does not come back.
    for (const p of plan) {
      if (approvedDel.has(p.rel) && localMap[p.rel] === undefined && p.d.action === 'download') {
        p.d = { action: 'delete-remote' };
      }
    }
    let host = url;
    try { host = new URL(url).host; } catch (_) {}
    const approved = await this._holdMassDelete(plan, {
      remoteTotal: Object.keys(remote).filter(r => this._isVaultRel(r)).length,
      localTotal: local.length,
      target: host + base,
    });
    for (const rel of approved || []) approvedDel.add(rel);

    // Nothing to send: settle the baseline for everything already in step.
    for (const { rel, L, R, d } of plan) if (d.action === 'adopt' || d.action === 'skip') st[rel] = { r: R || 0, l: L || 0 };

    const moves = plan.filter(p => p.d.action !== 'adopt' && p.d.action !== 'skip');
    const work = moves.length;
    let step = 0;
    const tick = (action, file) => this._progress({ op: 'twoway', phase: 'transfer', done: ++step, total: work, action, file });

    const runOne = async ({ rel, L, R, d }) => {
      if (d.action === 'upload') {
        if (await uploadRel(rel)) { uploaded++; log.push(['up', rel]); st[rel] = { r: Date.now(), l: L }; }
      } else if (d.action === 'download') {
        if (await downloadRel(rel)) { downloaded++; log.push(['down', rel]); try { const t = R / 1000; fs.utimesSync(absOf(rel), t, t); } catch (_) {} st[rel] = { r: R, l: SyncManager._mtimeOr(absOf(rel), R) }; }
      } else if (d.action === 'delete-remote') {
        if (await deleteRemoteRel(rel)) { deleted++; log.push(['del-remote', rel]); delete st[rel]; approvedDel.delete(rel); console.warn('[Two-way WebDAV] deleted on server (propagated):', rel); }
      } else if (d.action === 'delete-local') {
        if (deleteLocalRel(rel)) { deleted++; log.push(['del-local', rel]); delete st[rel]; console.warn('[Two-way WebDAV] deleted locally (propagated):', rel); }
      }
      tick(d.action, rel);
    };

    // Six at a time. One file per request AND one request at a time is what made a
    // first pass over this vault a quarter of an hour: the server takes about a
    // second to answer and the line sat empty for all of it. Six is the measure the
    // Samba side already uses for its deletions — enough to fill the waiting, below
    // where a server starts answering 503.
    const PAR = SyncManager._WEBDAV_PAR;
    // Every folder the transfers will need, made first and in one go.
    await ensureDirs(moves.filter(p => p.d.action === 'upload' || p.d.action === 'conflict')
      .map(p => base + '/' + p.rel.split('/').slice(0, -1).join('/')));
    const plain = moves.filter(p => p.d.action !== 'conflict');
    for (let i = 0; i < plain.length; i += PAR) await Promise.all(plain.slice(i, i + PAR).map(runOne));

    // Conflicts stay one at a time: each one renames, downloads and uploads around
    // the SAME path, and there are never many of them.
    for (const { rel, L, R, d } of moves) {
      if (d.action === 'conflict') {
        tick(d.action, rel);
        const abs = absOf(rel);
        // SPURIOUS-conflict guard (see the Samba path): both mtimes moved but the
        // content may be identical. Fetch the remote once, compare bytes; if equal
        // it is not a real conflict — re-adopt the baseline, no "(conflitto …)" copy.
        const tmpAbs = abs + '.conflict-tmp';
        let remoteOk = false;
        try { remoteOk = await downloadRel(rel, tmpAbs); } catch (_) {}
        let identical = false;
        if (remoteOk) {
          try { identical = fs.statSync(abs).size === fs.statSync(tmpAbs).size
                            && fs.readFileSync(tmpAbs).equals(fs.readFileSync(abs)); } catch (_) {}
        }
        if (identical) {
          try { fs.unlinkSync(tmpAbs); } catch (_) {}
          st[rel] = { r: R, l: L };
          log.push(['skip', rel]);
          continue;
        }
        const cRel = this._conflictRel(rel, d.winner === 'local' ? R : L);
        const cAbs = absOf(cRel);
        fs.mkdirSync(path.dirname(cAbs), { recursive: true });
        if (d.winner === 'local') {
          let preserved = false;
          if (remoteOk) { try { fs.renameSync(tmpAbs, cAbs); preserved = true; } catch (_) { try { fs.unlinkSync(tmpAbs); } catch (__) {} } }
          if (preserved) {
            if (await uploadRel(rel)) { uploaded++; st[rel] = { r: Date.now(), l: L }; }
            await pushConflictCopy(cRel); conflicts++; log.push(['conflict', rel, cRel]);
            console.warn('[Two-way WebDAV] conflict on', rel, '→ kept both (local wins)');
          }
        } else {
          try { fs.unlinkSync(tmpAbs); } catch (_) {}
          try { fs.renameSync(abs, cAbs); } catch (_) {}
          if (await downloadRel(rel)) {
            downloaded++; try { const t = R / 1000; fs.utimesSync(abs, t, t); } catch (_) {} st[rel] = { r: R, l: SyncManager._mtimeOr(abs, R) };
            await pushConflictCopy(cRel); conflicts++; log.push(['conflict', rel, cRel]);
            console.warn('[Two-way WebDAV] conflict on', rel, '→ kept both (remote wins)');
          } else { try { fs.renameSync(cAbs, abs); } catch (_) {} }
        }
      }
    }

    // Clock-skew reconcile: pin baseline.r to the server's real mtime. Only what we
    // UPLOADED carries our own clock (Date.now()); a download already took the
    // server's. With nothing uploaded there is nothing to correct, and this second
    // full listing is not cheap — 9 MB of XML off a vault this size.
    let after = null;
    if (uploaded > 0) {
      try { after = await this._webdavTwowayList(client, base); } catch (_) {}
      SyncManager._pinOurs(st, ours, after);
    }

    // Envelope header (.amelie-vault.json) — newer mtime wins, never deleted.
    const HDR = '.amelie-vault.json';
    const localHdr = this._vaultHeaderPath();
    const localHdrMtime = fs.existsSync(localHdr) ? fs.statSync(localHdr).mtimeMs : 0;
    const remoteHdrMtime = (HDR in remote) ? remote[HDR] : 0;
    if (localHdrMtime && (!remoteHdrMtime || localHdrMtime > remoteHdrMtime + TOL)) {
      try { await client.putFileContents(base + '/' + HDR, fs.readFileSync(localHdr), { overwrite: true }); uploaded++; } catch (_) {}
    } else if (remoteHdrMtime && localHdrMtime && remoteHdrMtime > localHdrMtime + TOL) {
      try { fs.mkdirSync(path.dirname(localHdr), { recursive: true }); const buf = await client.getFileContents(base + '/' + HDR, { format: 'binary' }); fs.writeFileSync(localHdr, Buffer.from(buf)); const t = remoteHdrMtime / 1000; fs.utimesSync(localHdr, t, t); downloaded++; } catch (_) {}
    }

    for (const rel of [...approvedDel]) if (!(rel in remote)) approvedDel.delete(rel);
    if (approvedDel.size) allState[pendKey] = [...approvedDel]; else delete allState[pendKey];
    try { allState[stateKey] = st; fs.writeFileSync(stateFile, JSON.stringify(allState), 'utf8'); } catch (_) {}
    // Claim this folder for SYNC so a future BACKUP to the same folder refuses it.
    // Only if it is not already there: rewriting it every pass moves its mtime every
    // pass, and the remote listing is exactly what the timer watches for a change.
    if (!(SyncManager._MARK_SYNC in remote) && !(after && SyncManager._MARK_SYNC in after)) {
      try { await this._webdavWriteFile(client, base, SyncManager._MARK_SYNC); } catch (_) {}
    }
    console.log(`[Two-way] WebDAV done: ↑${uploaded} ↓${downloaded}${deleted ? ` ✗${deleted} eliminati` : ''}${conflicts ? ` ⚠${conflicts} conflitti` : ''}`);
    if (xferFail.n) throw new Error(SyncManager._xferFailText(xferFail));
    return { method: 'webdav-twoway', uploaded, downloaded, deleted, conflicts };
  }

  /** Keep only the newest `keepLast` amelie-vault-*.tar.gz on the share. */
  async _smbPruneArchives(cfg, subPath, keepLast) {
    const list = await this._smbJson(cfg, ['list', subPath], { timeout: 30000 });
    if (!Array.isArray(list)) return;
    const found = [...new Set(list.filter(e => !e.dir).map(e => e.name))]
      .map(n => ({ n, k: SyncManager._archiveStamp(n) }))
      .filter(x => x.k);                          // ours, in either spelling
    // By the PARSED stamp, oldest first — see _archiveStamp for why not by name.
    const sorted = found.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0)).map(x => x.n);
    const toDelete = sorted.slice(0, Math.max(0, sorted.length - keepLast));
    for (const f of toDelete) { try { await this._smb(cfg, ['del', subPath + '/' + f], { timeout: 60000 }); } catch (_) {} }
    if (toDelete.length) console.log('[Samba] Rotation: removed', toDelete.length, 'old remote archives');
  }

  async _syncToMountPoint(mountPath, subPath, opts = {}) {
    const remoteBase        = path.join(mountPath, subPath);
    const remoteNotes       = path.join(remoteBase, 'notes');
    const remoteAttachments = path.join(remoteBase, 'attachments');
    const remoteTodo        = path.join(remoteBase, 'todo');

    // Ensure remote folders exist (create on first sync)
    [remoteBase, remoteNotes, remoteAttachments, remoteTodo].forEach(d => {
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    });
    // todo/ is created on disk only when the first reminder is made; notes/ and
    // attachments/ always exist. Create it so rsync's source dir is never missing
    // (a missing source would fail the whole rsync and drop to file-by-file copy).
    if (!fs.existsSync(this.todoDir)) { try { fs.mkdirSync(this.todoDir, { recursive: true }); } catch (_) {} }

    // Archive only: skip copying the folder, just create the .tar.gz
    if (opts.archiveOnly) {
      const a = path.basename(await this.createArchive(remoteBase));
      return { method: 'archive-only', archive: a };
    }

    // Envelope vault header (.amelie-vault.json): push local → remote alongside
    // notes/ + attachments/; for two-way also pull a newer remote header back so
    // a 2nd PC adopts the wrapped DEK + salt. Lives at the base, never deleted.
    const localHdr = this._vaultHeaderPath();
    const remoteHdr = path.join(remoteBase, '.amelie-vault.json');
    if (!opts.oneWay) {
      const list = (dir, top) => this._getAllLocalFiles(dir, '').map(f => ({ rel: top + f.relPath, abs: f.absPath }));
      let time; try { time = fs.statSync(remoteHdr).mtimeMs; } catch (_) {}
      const held = await this._holdForPassword([...list(this.notesDir, 'notes/'), ...list(this.attachmentsDir, 'attachments/'), ...list(this.todoDir, 'todo/')],
        [...list(remoteNotes, 'notes/'), ...list(remoteAttachments, 'attachments/'), ...list(remoteTodo, 'todo/')].map(f => f.rel), time, async (to) => fs.copyFileSync(remoteHdr, to));
      if (held) return { method: 'held', ...held };
    }
    this._copyFileNewer(localHdr, remoteHdr);
    if (!opts.oneWay && fs.existsSync(localHdr)) this._copyFileNewer(remoteHdr, localHdr);

    // ── Strategy: LOCAL IS MASTER ─────────────────────────────────────────
    // The vault on disk is always the source of truth.
    // Samba is a remote BACKUP COPY — we push local → remote.
    // We never overwrite a local file with an older remote version.
    //
    // Rules:
    //   1. Local file exists, remote missing  → copy to remote
    //   2. Local file exists, remote older    → overwrite remote
    //   3. Local file missing, remote exists  → copy to local
    //      (another device wrote it — pull it in)
    //   4. Both exist, same mtime             → skip
    //   5. Both exist, remote newer           → copy to local
    //      (edited on another machine via the share)

    const rs = this._rsyncBin();   // bundled rsync, else system, else null

    if (rs) {
      try {
        // Push local → remote. For BACKUP (opts.oneWay) local is master, so
        // --delete mirrors removals to the backup. For TWO-WAY, the push must NOT
        // --delete: a file that exists only on the remote (created on another PC)
        // would otherwise be wiped BEFORE the pull could bring it in. Two-way then
        // pulls remote → local with --update (newer remote files come in, never
        // overwriting a newer local file).
        // execFileSync (args as an ARRAY, no shell) so a path with shell
        // metacharacters can never be interpreted — the paths reach rsync verbatim.
        const eo = { timeout: 120000, env: rs.env };
        const del = opts.oneWay ? ['--delete'] : [];
        const base = ['-az', '--update'];
        execFileSync(rs.bin, [...base, ...del, this.notesDir + '/', remoteNotes + '/'], eo);
        if (!opts.oneWay) execFileSync(rs.bin, [...base, remoteNotes + '/', this.notesDir + '/'], eo);
        execFileSync(rs.bin, [...base, ...del, this.attachmentsDir + '/', remoteAttachments + '/'], eo);
        if (!opts.oneWay) execFileSync(rs.bin, [...base, remoteAttachments + '/', this.attachmentsDir + '/'], eo);
        execFileSync(rs.bin, [...base, ...del, this.todoDir + '/', remoteTodo + '/'], eo);
        if (!opts.oneWay) execFileSync(rs.bin, [...base, remoteTodo + '/', this.todoDir + '/'], eo);
        console.log(`[Sync] rsync ${opts.oneWay ? 'one-way done (local → remote)' : 'two-way done (local is master)'} [${rs.label}]`);
        const r = { method: 'rsync', direction: opts.oneWay ? 'one-way' : 'two-way' };
        if (opts.archive) r.archive = path.basename(await this.createArchive(remoteBase));
        return r;
      } catch (e) {
        // rsync failed (e.g. bundled binary incompatible) → file-by-file copy below.
        console.warn('[Sync] rsync failed, falling back to file-by-file copy:', e.message);
      }
    }

    // Fallback: manual mtime-based copy (also reached if rsync threw above)
    let toRemote = 0, toLocal = 0;

    const syncDirs = [
      { local: this.notesDir,       remote: remoteNotes       },
      { local: this.attachmentsDir, remote: remoteAttachments },
      { local: this.todoDir,        remote: remoteTodo        },
    ];

    for (const { local, remote } of syncDirs) {
      // Push: local → remote (local is master)
      toRemote += this._copyNewer(local, remote);
      // Pull: remote → local only for two-way sync (not for one-way backup)
      if (!opts.oneWay) toLocal += this._copyNewer(remote, local);
    }

    console.log(`[Samba] Manual sync done: →remote ${toRemote}, →local ${toLocal}`);
    const rr = { method: 'manual', toRemote, toLocal };
    if (opts.archive) rr.archive = path.basename(await this.createArchive(remoteBase));
    return rr;
  }

  /**
   * Copy files from src to dst where src is newer than dst.
   * Never overwrites a dst file that is newer than src.
   */
  _copyNewer(srcDir, dstDir) {
    let count = 0;
    if (!fs.existsSync(srcDir)) return 0;
    const files = this._getAllLocalFiles(srcDir, '');
    for (const { relPath, absPath } of files) {
      const dstPath = path.join(dstDir, relPath);
      const srcMtime = fs.statSync(absPath).mtimeMs;
      let dstMtime = 0;
      try { dstMtime = fs.statSync(dstPath).mtimeMs; } catch(_) {}
      if (srcMtime > dstMtime) {
        const dir = path.dirname(dstPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(absPath, dstPath);
        // Preserve mtime so next sync detects no change
        const srcStat = fs.statSync(absPath);
        fs.utimesSync(dstPath, srcStat.atime, srcStat.mtime);
        count++;
      }
    }
    return count;
  }

  static get _HEADER() { return '.amelie-vault.json'; }

  /**
   * An encrypted vault on the server and notes still in clear here: nothing may go up before the
   * password is given and they are encrypted. The key header used to come down LAST, so the first
   * pass of a second PC put its notes on the server as they were, and took them off at the next one.
   *
   * Returns what the pass must answer when it has to stop here, null when it may go on.
   * `get(to)` writes the server's header in `to`; when that fails the pass fails, nothing sent.
   */
  async _holdForPassword(local, remoteRels, remoteTime, get) {
    const hdr = this._vaultHeaderPath(), isEnc = (r) => /\.(enc|amd)$/.test(r);
    const stop = (downloaded) => { this._awaitingPassword = true; return { uploaded: 0, downloaded, deleted: 0, conflicts: 0, awaitingPassword: true }; };
    this._awaitingPassword = false;
    if (fs.existsSync(hdr)) {
      const clear = ({ rel }) => !isEnc(rel) && !path.posix.basename(rel).startsWith('.') && (/^(attachments|todo)\//.test(rel) || /\.(md|draw)$/.test(rel));
      return this.vaultCrypto?.closed() && local.some(clear) ? stop(0) : null;
    }
    // A header beside notes in clear is what an encryption switched off elsewhere left behind.
    if (!remoteTime || !remoteRels.some(r => this._isVaultRel(r) && isEnc(r))) return null;
    const tmp = hdr + '.arriving';
    try {
      fs.mkdirSync(path.dirname(hdr), { recursive: true });
      await get(tmp);
      const header = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      // Switched off on this PC: the encrypted files still up there are about to be replaced.
      if (this.vaultCrypto?.left(header, remoteTime) && !local.some(f => isEnc(f.rel))) return null;
      fs.renameSync(tmp, hdr);
      fs.utimesSync(hdr, remoteTime / 1000, remoteTime / 1000);
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
    console.log('[Two-way] the vault on the server is encrypted: waiting for the password before sending anything');
    return stop(1);
  }

  // Absolute path of the envelope vault header (.amelie-vault.json). It lives in
  // the vault root (parent of notes/) and carries the wrapped DEK + salt, so
  // transporting it lets a 2nd PC adopt the key and unlock with just the password.
  _vaultHeaderPath() { return path.join(path.dirname(this.notesDir), '.amelie-vault.json'); }

  /** Copy a single file src→dst when src exists and is newer than dst (mtime). Preserves mtime. Best-effort. */
  _copyFileNewer(src, dst) {
    try {
      if (!fs.existsSync(src)) return false;
      const s = fs.statSync(src).mtimeMs;
      let d = 0; try { d = fs.statSync(dst).mtimeMs; } catch (_) {}
      if (s <= d) return false;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      const st = fs.statSync(src);
      fs.utimesSync(dst, st.atime, st.mtime);
      return true;
    } catch (_) { return false; }
  }

  // Files that must NEVER be transmitted in a backup or sync — credential /
  // password material. They live in the app-data dir (~/.local/share/amelie),
  // NOT in the vault, so they normally can't be reached by these walkers anyway;
  // this is defence-in-depth so even a stray copy inside the vault is skipped.
  // (NB: .amelie-vault.json — the envelope HEADER — is intentionally NOT here; it
  // holds only salt + KDF params + the AEAD-wrapped DEK, no password, and must
  // travel so another PC can unlock with the password. .amelie-order.json also
  // syncs by design.)
  static get _SENSITIVE_NAMES() {
    return new Set(['.passkey', '.salt', '.passphrase', 'settings.json', 'amelie.json', 'twoway-state.json']);
  }

  _getAllLocalFiles(dir, prefix) {
    const results = [];
    if (!fs.existsSync(dir)) return results;
    const walk = (current, rel) => {
      const items = fs.readdirSync(current, { withFileTypes: true });
      for (const item of items) {
        const relPath = rel ? `${rel}/${item.name}` : item.name;
        const absPath = path.join(current, item.name);
        if (item.isDirectory()) {
          walk(absPath, relPath);
        } else {
          if (item.name.endsWith('.amelie-tmp')) continue;              // a file still being written
          if (SyncManager._SENSITIVE_NAMES.has(item.name)) continue;   // never sync/back up credential files
          results.push({ relPath: prefix ? `${prefix}/${relPath}` : relPath, absPath });
        }
      }
    };
    walk(dir, '');
    return results;
  }

  _commandExists(cmd) {
    try {
      execSync(`which ${cmd}`, { stdio: 'ignore' });
      return true;
    } catch (_) {
      return false;
    }
  }

  // Directory holding the BUNDLED rsync (one file, needs only the C library), shipped
  // via electron-builder `extraResources` → <resources>/rsync. In dev it lives in
  // the repo at vendor/rsync. Returns null if not present.
  _bundledRsyncDir() {
    const cands = [];
    try { if (process.resourcesPath) cands.push(path.join(process.resourcesPath, 'rsync')); } catch (_) {}
    cands.push(path.join(__dirname, '..', '..', 'vendor', 'rsync'));   // dev (not in the asar)
    for (const c of cands) { try { if (fs.existsSync(path.join(c, 'rsync'))) return c; } catch (_) {} }
    return null;
  }

  // Pick an rsync that actually RUNS on this host: the bundled one first (its libs
  // are loaded via LD_LIBRARY_PATH so it's self-contained — works on Debian/RedHat/
  // Fedora/Arch with a recent glibc), else the distro's own rsync on PATH, else
  // null → the file-by-file copy fallback. Cached. Each candidate is probed with
  // `--version` so a glibc-incompatible bundled binary cleanly defers to system.
  _rsyncBin() {
    if (this.__rsyncBin !== undefined) return this.__rsyncBin;
    const { execFileSync } = require('child_process');
    const works = (bin, env) => { try { execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 8000, env }); return true; } catch (_) { return false; } };
    const dir = this._bundledRsyncDir();
    if (dir) {
      const bin = path.join(dir, 'rsync');
      const env = { ...process.env, LD_LIBRARY_PATH: dir + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : '') };
      if (works(bin, env)) { this.__rsyncBin = { bin, env, label: 'bundled' }; return this.__rsyncBin; }
    }
    if (works('rsync', process.env)) { this.__rsyncBin = { bin: 'rsync', env: process.env, label: 'system' }; return this.__rsyncBin; }
    this.__rsyncBin = null;
    return this.__rsyncBin;
  }

  // True if a sync/backup is genuinely in progress. A 'syncing' flag older than
  // 10 minutes is treated as stale (e.g. an upload that hung over the tunnel) so
  // a stuck flag can never lock the user out of all future backups.
  _busy() {
    // A mass-delete question is open: the pass is waiting on it, however long.
    if (this._massDeleteAsks && this._massDeleteAsks.size) return true;
    if (this.status !== 'syncing') return false;
    if (this._syncStartedAt && (Date.now() - this._syncStartedAt) > 10 * 60 * 1000) {
      console.warn('[Sync] stale "syncing" flag (>10min) — allowing a new backup');
      return false;
    }
    return true;
  }

  /**
   * Live progress for the sidebar's status line: what is running, which file, how
   * many are left. { op, phase: 'listing'|'waiting'|'transfer'|'running', done,
   * total, action, file } while it runs, { op, final: true, total, error } at the end.
   * Sent at most every 150 ms — a thousand small files would otherwise be a
   * thousand IPC messages — but the last of a run always goes out.
   */
  _progress(p) {
    const now = Date.now();
    const edge = p.final || p.phase !== 'transfer' || p.done === 1 || p.done === p.total;
    if (!edge && this._progressAt && now - this._progressAt < 150) return;
    this._progressAt = now;
    try {
      const { BrowserWindow } = require('electron');
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('sync:progress', p);
    } catch (_) {}
  }

  // `meta` tells the renderer WHAT finished — { op: 'backup' | 'twoway' | 'sync',
  // manual: true|false } — so it can log the right line in the notifications bell.
  // Without it every run looked identical and an automatic backup was
  // indistinguishable from a scheduled two-way sync.
  _setStatus(status, error = null, meta = null) {
    // Scrubbed HERE so no caller can forget: this is the one door every status,
    // and so every notification, goes through. See _publicError.
    error = error == null ? null : SyncManager._publicError(error);
    this.status = status;
    this.lastError = error;
    if (status === 'syncing') this._syncStartedAt = Date.now();
    // Notify renderer
    const { BrowserWindow } = require('electron');
    const wins = BrowserWindow.getAllWindows();
    wins.forEach(w => w.webContents.send('sync:statusUpdate', {
      status,
      error,
      lastSync: this.lastSync,
      // Last time a backup run reached a conclusion (a real copy OR a skip) — drives
      // the per-destination "Ultimo backup" lines in the Backup settings. Local and
      // Remote are tracked apart so each can run on its own daily time.
      lastBackupAt:      (this._syncState && this._syncState.lastBackupAt) || null,
      lastBackupAtLocal: (this._syncState && this._syncState.lastBackupAtLocal) || null,
      lastBackupAtRemote:(this._syncState && this._syncState.lastBackupAtRemote) || null,
      // Which destination this backup targeted ('local' | 'remote' | null = all) — the
      // renderer flashes "✓ Salvato" on the matching per-destination line.
      target: (meta && meta.target) || null,
      op: meta && meta.op ? meta.op : null,
      manual: !!(meta && meta.manual),
      // A pass frequent enough that announcing it would be noise.
      quiet: !!(meta && meta.quiet),
      // Destinations actually written (backup only) → named in the notification.
      dests: Array.isArray(meta && meta.dests) ? meta.dests : null,
      // A pass that found nothing to copy: reported, but worded as the no-op it is.
      unchanged: !!(meta && meta.unchanged),
      // …because the vault is empty: "nothing to back up / to sync".
      empty: !!(meta && meta.empty),
      // A two-way pass stopped before a mass delete: { where, count, total, target }.
      heldDeletes: (meta && meta.heldDeletes) || null,
      // Notes this pass rewrote on disk (relative to notes/) → the renderer reloads
      // the ones it has open. `refreshAll` means "too many to list, check yours".
      refreshed: (meta && meta.refreshed) || null,
      refreshAll: !!(meta && meta.refreshAll),
      // { id, counts } of the pass's report: the numbers on the notification and the link that
      // opens it. It was saved to disk and never sent, so neither ever showed (29/12/2026).
      report: (meta && meta.report) || null,
    }));
  }

}

module.exports = { SyncManager };
