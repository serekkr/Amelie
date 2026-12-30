// Previous versions of a note, a drawing or a code file.
//
// Before a save (or the sync) replaces a file, the text it held is put aside in
// <vault>/.amelie-versions/<path of the file>/<captured>-<text saved at>.ver — a dotfolder
// beside notes/, never listed and never synced. At most one every 10 minutes per file; all of
// the last 24 hours, then the last of each day for as long as chosen (30 days unless changed).
//
// It is a net under the notes, so it must never be what makes them fall: nothing in here
// throws towards a save, it only logs.
const fs = require('fs');
const path = require('path');

const GAP = 10 * 60 * 1000, DAY = 24 * 60 * 60 * 1000;
const MAX_ONE = 5 * 1024 * 1024, MAX_ALL = 50 * 1024 * 1024;   // drawings can carry pictures
const NAME = /^(\d{13})-(\d{12,13})\.ver(\.enc)?$/;

/**
 * deps: root() → the versions folder; diskPath(rel) → the real file; key() → data key or null;
 * locked() → encrypted vault with no key yet; encrypt/decrypt(text, key); body(text, rel) →
 * the text without the dates block; enabled(); days() → how long they are kept.
 */
function createVersions(deps) {
  const last = new Map();      // rel → when a version was last taken
  const mine = new Set();      // rel → written here since then
  const quiet = (what, f, otherwise) => { try { return f(); } catch (e) { console.warn('[versions]', what, e && e.message); return otherwise; } };

  function dirOf(rel) {
    const root = path.resolve(deps.root()), d = path.resolve(root, String(rel || ''));
    if (!d.startsWith(root + path.sep)) throw new Error('Invalid path');
    return d;
  }
  function entries(dir) {
    let names; try { names = fs.readdirSync(dir); } catch (_) { return []; }
    return names.map((name) => { const m = NAME.exec(name); return m && { name, at: +m[1], time: +m[2], enc: !!m[3] }; })
      .filter(Boolean).sort((a, b) => b.at - a.at);
  }
  function textOf(dir, e) {
    const raw = fs.readFileSync(path.join(dir, e.name), 'utf8');
    return e.enc ? deps.decrypt(raw, deps.key()) : raw;
  }
  function put(file, data) {
    fs.writeFileSync(file + '.tmp', data, { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }

  function prune(dir, now = Date.now()) {
    const days = new Set(), keepFor = deps.days() * DAY; let total = 0, i = 0;
    for (const e of entries(dir)) {
      const file = path.join(dir, e.name), age = now - e.at, day = new Date(e.at).toDateString();
      const size = quiet('size', () => fs.statSync(file).size, 0);
      let keep = age < DAY || (age < keepFor && !days.has(day));
      if (keep && i++ && total + size > MAX_ALL) keep = false;
      if (!keep) { fs.unlinkSync(file); continue; }
      days.add(day); total += size;
    }
  }

  /** Puts the file as it is NOW on disk aside. True when there is nothing left to lose. */
  function capture(rel, force, next) {
    if (!deps.enabled() || deps.locked()) return false;
    const now = Date.now();
    if (!force && now - (last.get(rel) || 0) < GAP) return false;
    const disk = deps.diskPath(rel);
    let st; try { st = fs.statSync(disk); } catch (_) { return false; }
    if (!st.isFile() || st.size > MAX_ONE) return false;
    const key = deps.key(), raw = fs.readFileSync(disk, 'utf8');
    const text = disk.endsWith('.enc') ? deps.decrypt(raw, key) : raw;
    const body = deps.body(text, rel);
    if (next !== undefined && deps.body(next, rel) === body) return false;   // the save changes nothing
    const dir = dirOf(rel), had = entries(dir)[0];
    const same = !body.trim() || (had && quiet('compare', () => deps.body(textOf(dir, had), rel) === body, false));
    if (!same) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      put(path.join(dir, `${now}-${Math.round(st.mtimeMs)}.ver${key ? '.enc' : ''}`), key ? deps.encrypt(text, key) : text);
      quiet('prune', () => prune(dir, now));
    }
    last.set(rel, now); mine.delete(rel);
    return true;
  }

  function walk(dir, onDir) {
    let items; try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const it of items) if (it.isDirectory()) walk(path.join(dir, it.name), onDir);
    onDir(dir);
  }
  function merge(from, to) {
    if (!fs.existsSync(to)) { fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 }); fs.renameSync(from, to); return; }
    for (const it of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, it.name), b = path.join(to, it.name);
      if (it.isDirectory()) merge(a, b); else fs.renameSync(a, b);
    }
    fs.rmdirSync(from);
  }

  return {
    /** Before a save of `next` over `rel`. A save that cuts most of the text does not wait its turn. */
    beforeSave(rel, next) {
      quiet('save', () => {
        let size = 0; try { size = fs.statSync(deps.diskPath(rel)).size; } catch (_) { return; }
        const cut = !deps.diskPath(rel).endsWith('.enc') && size - Buffer.byteLength(next, 'utf8') > Math.max(200, size / 2);
        capture(rel, cut, next);
        mine.add(rel);
      });
    },
    /** Before the sync replaces it: at once if you wrote in it since the last version. */
    beforeSync(rel) { quiet('sync', () => capture(rel, mine.has(rel))); },
    /** Before a restore: throws, because going on would lose what is on screen. */
    beforeRestore(rel) {
      if (deps.locked()) throw new Error('locked');
      if (!fs.existsSync(deps.diskPath(rel))) return;
      if (fs.statSync(deps.diskPath(rel)).size > MAX_ONE) throw new Error('too big');
      const on = deps.enabled; deps.enabled = () => true;
      try { capture(rel, true); } finally { deps.enabled = on; }
    },
    list(rel) {
      const dir = dirOf(rel);
      return entries(dir).map((e) => ({ id: e.name, time: e.time, size: quiet('size', () => fs.statSync(path.join(dir, e.name)).size, 0) }));
    },
    read(rel, id) {
      const dir = dirOf(rel), e = entries(dir).find((x) => x.name === id);
      if (!e) throw new Error('No such version');
      return deps.body(textOf(dir, e), rel);
    },
    /** A note or a whole folder moved: its versions go along. */
    rename(from, to) {
      quiet('rename', () => {
        const a = dirOf(from), b = dirOf(to);
        last.clear();
        if (a !== b && fs.existsSync(a)) merge(a, b);
      });
    },
    /** Encryption turned on, off, or its key changed. Never leaves a file half written. */
    convert(fromKey, toKey) {
      quiet('convert', () => walk(deps.root(), (dir) => {
        for (const e of entries(dir)) quiet('convert ' + e.name, () => {
          if (e.enc ? !fromKey : !toKey) return;
          const file = path.join(dir, e.name), raw = fs.readFileSync(file, 'utf8');
          const text = e.enc ? deps.decrypt(raw, fromKey) : raw;
          const to = path.join(dir, e.name.replace(/\.enc$/, '') + (toKey ? '.enc' : ''));
          put(to, toKey ? deps.encrypt(text, toKey) : text);
          if (to !== file) fs.unlinkSync(file);
        });
      }));
    },
    /** Old ones out, empty folders too; any version left in clear in an encrypted vault is closed. */
    tidy() {
      quiet('tidy', () => {
        const key = deps.key();
        walk(deps.root(), (dir) => {
          quiet('prune', () => prune(dir));
          if (key) for (const e of entries(dir)) if (!e.enc) quiet('close', () => {
            const f = path.join(dir, e.name);
            put(f + '.enc', deps.encrypt(fs.readFileSync(f, 'utf8'), key)); fs.unlinkSync(f);
          });
          try { fs.rmdirSync(dir); } catch (_) {}   // only goes when empty
        });
      });
    },
    clear() { fs.rmSync(deps.root(), { recursive: true, force: true }); last.clear(); },
    usage() {
      let count = 0, bytes = 0;
      walk(deps.root(), (dir) => { for (const e of entries(dir)) { count++; bytes += quiet('size', () => fs.statSync(path.join(dir, e.name)).size, 0); } });
      return { count, bytes };
    },
  };
}
module.exports = { createVersions };
