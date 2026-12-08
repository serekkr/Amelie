// Hover on the backup Frequency / Time fields says the day and hour of the next automatic
// backup (serekkr 09/12/2026). Throwaway vault and config under /tmp, no session bus.
//
//   run: node test/next-backup-hover.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-nextbk'; const VAULT = `${HOME}/vault`; const PORT = 9403;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch { xvfb = false; if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no display'); process.exit(0); } }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.mkdirSync(`${VAULT}/todo/today`, { recursive: true }); fs.mkdirSync(`${VAULT}/todo/upcoming`, { recursive: true });
const z = n => String(n).padStart(2, '0'), loc = d => `${d.getFullYear()}-${z(d.getMonth()+1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`;
const now = new Date(), past = new Date(now - 2*3600e3), dueSoon = new Date(+now + 20*3600e3), dueFar = new Date(+now + 3*86400e3);
// rang 2h ago, due in 20h (the user's case, 09/12/2026)
fs.writeFileSync(`${VAULT}/todo/today/dentista.md`, `---\ncreated: 2026-12-01 10:00\ndue: ${loc(dueSoon)}\nremind: ${loc(past)}\n---\ndentista`);
// rang 2h ago, due in 3 days: the reminder has rung, so it belongs in the bell too
fs.writeFileSync(`${VAULT}/todo/upcoming/lontano.md`, `---\ncreated: 2026-12-01 10:00\ndue: ${loc(dueFar)}\nremind: ${loc(past)}\n---\nlontano`);
fs.writeFileSync(`${VAULT}/todo/today/altro.md`, `---\ncreated: 2026-12-01 10:00\n---\naltro`);
fs.writeFileSync(`${VAULT}/notes/uno.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nuno\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
// last backup 1 hour ago: Daily → the next time slot not yet covered, Weekly → ~a week on.
fs.writeFileSync(`${HOME}/.local/share/amelie/sync-state.json`, JSON.stringify({ lastBackupAtLocal: new Date(Date.now() - 3600e3).toISOString() }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: true, local: { enabled: true, path: `${HOME}/bk`, intervalMinutes: 10080, dailyTime: '09:30' } } }));
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, eargs, { cwd: REPO, env: { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
let target = null;
for (let i = 0; i < 40 && !target; i++) { await sleep(500); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page' && /index\.html/.test(t.url)); } catch (_) {} }
if (!target) { console.error('no app'); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (m, p) => new Promise(res => { const my = ++id; pending.set(my, r => res(r.result)); ws.send(JSON.stringify({ id: my, method: m, params: p })); setTimeout(() => { if (pending.delete(my)) res(null); }, 15000); });
const ev = x => send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }).then(r => r?.result?.value);
await sleep(3000);
const ok = []; const say = (n, p, d = '') => { ok.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : '  — ' + d}`); };





// ── Hover on backup Frequency shows the next backup (serekkr 09/12/2026) ─────
// The visible control is the dark dropdown (the real <select> is hidden), so hover THAT,
// and each row of its open list answers for its own frequency (Daily vs Weekly).
await ev(`(() => { const s = $('cfg-remote-kind'); if (s) { s.value = 'local'; } })()`);
const RX = /^(Next backup|Prossimo backup): [A-Z]\S+ \d\d\/\d\d\/\d{4} \d\d:\d\d$/;
await ev(`document.querySelector('.kc-sel[data-for="cfg-local-interval"]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
await sleep(800);
const t = await ev(`document.querySelector('.kc-sel[data-for="cfg-local-interval"]').title`);
say('the visible Frequency button has the tooltip with weekday, date and hour', RX.test(t || ''), t);
await ev(`$('cfg-local-dailytime').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
await sleep(600);
say('the Time field says the same', await ev(`$('cfg-local-dailytime').title`) === t, await ev(`$('cfg-local-dailytime').title`));
await ev(`document.querySelector('.kc-sel[data-for="cfg-local-interval"] .kc-sel-btn').click()`);
await sleep(1000);
const rows = await ev(`(() => { const o = {}; document.querySelectorAll('.kc-sel-pop[data-for="cfg-local-interval"] .kc-sel-item').forEach(i => o[i.dataset.v] = i.title); return o; })()`) || {};
say('opening the dropdown: the Daily row has its own tooltip', RX.test(rows['1440'] || ''), JSON.stringify(rows));
say('the Weekly row has its own tooltip', RX.test(rows['10080'] || ''), JSON.stringify(rows));
const dt = s => { const m = /(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)$/.exec(s || ''); return m ? new Date(+m[3], +m[2]-1, +m[1], +m[4], +m[5]).getTime() : NaN; };
const gap = (dt(rows['10080']) - dt(rows['1440'])) / 86400e3;
say('Weekly is ~6 days after Daily (last backup 1h ago)', gap >= 5.9 && gap <= 7.1, `${gap} days — ${rows['1440']} / ${rows['10080']}`);
say('saved setting is Weekly, so the button agrees with the Weekly row', t === rows['10080'], `${t} / ${rows['10080']}`);
const bad = ok.filter(x => !x).length;
console.log(`\n${ok.length - bad}/${ok.length} passed`);
process.exit(bad ? 1 : 0);
