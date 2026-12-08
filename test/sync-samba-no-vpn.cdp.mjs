// Setting up a Samba destination must not need a VPN, and saving its share
// must not turn it back into one. (UI realigned to the unified Backup tab, 12/2026.)
//
// Two faults, both found by hand and neither reachable from the unit suite —
// one lived in the renderer, the other in the MAIN process:
//
//   1. The Samba method had no panel of its own: it shared the VPN wizard, and
//      the share fields were hidden behind the "already configured" summary —
//      so its screen showed nothing to fill in, and the VPN screen had lost its
//      import options. Each method now owns its panel.
//   2. `wg:saveSyncConnection` in main.js hardcoded `useWireGuard = true`. It
//      saves a CONNECTION, not a method — so the moment the share fields were
//      saved, a Samba (LAN) setup silently became a VPN one again. That one is
//      invisible in the UI: it only shows up later, as a tunnel being raised.
//
// Against the old code the first checks find the Samba screen empty and the
// VPN screen without its import options, and the last two find useWireGuard
// flipped back to true.
//
//   run: npm run test:syncsamba     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-syncsamba'; const VAULT = `${HOME}/vault`; const PORT = 9397;
const SETTINGS = `${HOME}/.local/share/amelie/settings.json`;
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    console.log('SKIP: no xvfb-run and no display (dnf install xorg-x11-server-Xvfb)');
    process.exit(0);
  }
}
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 120000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.writeFileSync(`${VAULT}/notes/nota.md`, '---\ncreated: 2026-08-28 10:00\n---\n\ntesto\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
// A share left over from an earlier setup, and NO VPN imported: the VPN section
// must still offer the import wizard rather than a collapsed "Modifica" summary.
fs.writeFileSync(SETTINGS, JSON.stringify({ autoSaveSeconds: 30, sync: {
  enabled: false,
  twoway: { enabled: false, transport: 'samba', transportView: 'samba', useWireGuard: false,
            smb: { host: '192.168.30.9', ip: '192.168.30.9', share: 'vecchia', remoteSubPath: 'amelie/sync' } },
} }));

const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, eargs, { cwd: REPO, env: { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
let err = ''; child.stderr.on('data', d => { err += d; });
let target = null;
for (let i = 0; i < 40 && !target; i++) { await sleep(500); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page' && /index\.html/.test(t.url)); } catch (_) {} }
if (!target) { console.error('no app\n' + err.slice(-1200)); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const ev = x => new Promise(res => { const my = ++id; pending.set(my, m => res(m.result?.result?.value)); ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })); setTimeout(() => { if (pending.delete(my)) res(null); }, 30000); });
await sleep(2000);
const results = []; const check = (n, p, d = '') => { results.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : `\n        ${d}`}`); };
const readCfg = () => { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch (e) { return { _readError: e.message }; } };

// ── 1. The Samba destination shows ITS OWN fields and test, no VPN needed ───
// Since the Backup/VPN/Sync rework (Dec 2026) there is no separate Sync tab:
// Backup is ONE tab with a destination selector (Local / Samba / WebDAV), and
// for Samba the VPN is OPTIONAL — an import card under the share fields, used
// only once a profile is loaded (remoteHasVpn). The original fault (the Samba
// method showing nothing to fill in, the VPN screen losing its import options)
// maps onto that screen as: share fields + the DIRECT Samba test present, no
// VPN-only test while no VPN is loaded, and the import options still reachable
// instead of a collapsed "configured" summary.
await ev(`(() => { const b = document.getElementById('btn-settings') || document.querySelector('[data-action="settings"]'); if (b) b.click(); return !!b; })()`);
await sleep(700);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`);
await sleep(700);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="samba"]').click()`);
await sleep(1200);
{
  const s = await ev(`(() => {
    const vis = (e) => { if (typeof e === 'string') e = document.getElementById(e); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ visibilityProperty: true }); };
    return { kind: document.getElementById('cfg-remote-kind')?.value,
             sambaBlock: vis('remote-samba-block'),
             sambaIp: vis(document.querySelector('.ip-group[data-ip="cfg-smb-ip"]') || document.getElementById('cfg-smb-ip')),
             sambaShare: vis('cfg-smb-share'),
             sambaTest: vis('btn-sb-test-bottom'), lanTest: (document.getElementById('remote-samba-lantest')?.style.display !== 'none'),
             vpnTest: vis('wstep-4'), wgRow: vis('tc-wg'), wgImport: vis('wstep-1'), importBtn: vis('wg-import-title'),
             summary: vis('wg-configured'), wizard: vis('wg-wizard'), webdav: vis('remote-webdav-block') };
  })()`);
  check('the Samba destination shows its share fields (IP, share) and its own test',
    !!s && s.kind === 'samba' && s.sambaBlock && s.sambaIp && s.sambaShare && s.sambaTest && s.lanTest && !s.webdav, JSON.stringify(s));
  check('with no VPN loaded there is no VPN-only test or WireGuard row', !!s && !s.vpnTest && !s.wgRow, JSON.stringify(s));
  check('the VPN import options are still offered on that screen', !!s && s.wgImport && s.importBtn, JSON.stringify(s));
  // With a leftover share but no VPN on disk the VPN part is NOT "configured":
  // showing the collapsed summary there hid the only way to import one.
  check('a saved share with no VPN imported does not collapse it to the summary',
    !!s && !s.summary && s.wizard, JSON.stringify(s));
}
{
  // Merely LOOKING at the Samba destination (the click saves settings) must not
  // turn the leftover LAN sync into a VPN one.
  const tw = readCfg().sync?.twoway || {};
  check('viewing the Samba destination keeps the sync method samba / no WireGuard',
    tw.transport === 'samba' && tw.useWireGuard === false, JSON.stringify({ transport: tw.transport, useWireGuard: tw.useWireGuard }));
}

// ── 2. Saving the share writes it ───────────────────────────────────────────
const saved = await ev(`window.inkwell.wg.saveSyncConnection(
  { ip: '192.168.30.11', share: 'saturn', path: 'amelie/sync', username: 'u', password: 'p' })
  .then(r => r && r.ok === true).catch(e => 'threw: ' + e.message)`);
check('saveSyncConnection accepts the LAN share', saved === true, `returned ${JSON.stringify(saved)}`);
await sleep(700);
{
  const smb = readCfg().sync?.twoway?.smb || {};
  check('the share is on disk', smb.host === '192.168.30.11' && smb.share === 'saturn' && smb.remoteSubPath === 'amelie/sync',
    JSON.stringify(smb));
}

// ── 3. …and does NOT convert the method back to VPN ─────────────────────────
{
  const tw = readCfg().sync?.twoway || {};
  check('saving the share leaves useWireGuard false', tw.useWireGuard === false,
    `useWireGuard = ${tw.useWireGuard} (true = the main process overwrote the chosen method)`);
  check('and leaves the transport on samba', tw.transport === 'samba', `transport = ${tw.transport}`);
}

// ── 4. Saving through the CURRENT UI (Save button) keeps it a LAN sync ──────
// The Backup tab no longer calls saveSyncConnection: the Save button goes
// through saveSettings → buildSyncConfig. Same promise, checked on that path.
await ev(`(() => {
  const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
  set('cfg-smb-ip', '192.168.30.12'); set('cfg-smb-share', 'mercury');
  set('cfg-smb-user', 'u2'); set('cfg-smb-pass', 'p2'); set('cfg-sync-folder', 'amelie/sync');
  const on = document.getElementById('cfg-sync-on'); on.checked = true; on.dispatchEvent(new Event('change', { bubbles: true }));
  return true; })()`);
await sleep(900);
await ev(`document.getElementById('btn-save-remote').click()`);
await sleep(1200);
{
  const c = readCfg(); const tw = c.sync?.twoway || {}; const lan = tw.smbLan || {};
  check('the UI Save writes the LAN share for the sync',
    tw.enabled === true && lan.host === '192.168.30.12' && lan.share === 'mercury' && lan.remoteSubPath === 'amelie/sync',
    JSON.stringify({ enabled: tw.enabled, smbLan: lan }));
  check('…with transport samba and useWireGuard false, and no VPN backup switched on',
    tw.transport === 'samba' && tw.useWireGuard === false && !(c.sync?.vpn?.enabled),
    JSON.stringify({ transport: tw.transport, useWireGuard: tw.useWireGuard, vpn: c.sync?.vpn }));
}

// ── Report ──────────────────────────────────────────────────────────────────
const failed = results.filter(r => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {}
process.exit(failed ? 1 : 0);
