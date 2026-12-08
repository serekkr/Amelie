// ToDo Archive: × moves a task to todo/archive/, the Archive view restores it or deletes it
// for real (serekkr 09/12/2026). Throwaway vault under /tmp, no session bus.
//
//   run: node test/todo-archive.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-archive'; const VAULT = `${HOME}/vault`; const PORT = 9414;
const PRESET = process.argv[2] === 'list';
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
const z2 = n => String(n).padStart(2, '0'), loc2 = d => `${d.getFullYear()}-${z2(d.getMonth()+1)}-${z2(d.getDate())}T${z2(d.getHours())}:${z2(d.getMinutes())}`;
fs.writeFileSync(`${VAULT}/todo/upcoming/comprare-latte.md`, `---\ncreated: 2026-12-01 10:00\ndue: ${loc2(new Date(Date.now() + 20*3600e3))}\nremind: ${loc2(new Date(Date.now() - 3600e3))}\n---\ncomprare latte\nseconda riga`);
fs.writeFileSync(`${VAULT}/todo/today/secondo.md`, `---\ncreated: 2026-12-01 10:00\n---\nsecondo`);
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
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




// ── Archive (serekkr 09/12/2026) ──
const A = `${VAULT}/todo/archive`;
await ev(`showTodoView()`); await sleep(1200);
await ev(`window.showConfirmModal = async () => true`);
say('the Archive button is visible', await ev(`getComputedStyle($('tv-archive-btn')).display !== 'none'`) === true);
const bellBefore = await ev(`_dueTodos().map(x => x.file).join(',')`);
await ev(`(() => { const r = [...document.querySelectorAll('#todo-view-list .todo-row')].find(x => x.querySelector('.todo-title').textContent.startsWith('comprare latte')); r.querySelector('.todo-row-btn.del').click(); })()`);
await sleep(1200);
const arch = fs.existsSync(A) ? fs.readdirSync(A) : [];
say('× moves the task to todo/archive/ (not deleted)', arch.includes('comprare-latte.md') && !fs.existsSync(`${VAULT}/todo/upcoming/comprare-latte.md`), JSON.stringify(arch));
const araw = arch.includes('comprare-latte.md') ? fs.readFileSync(`${A}/comprare-latte.md`, 'utf8') : '';
say('the archived file keeps its text and remembers where it came from', /^archived: \S+ upcoming$/m.test(araw) && araw.includes('comprare latte\nseconda riga'), araw);
say('it is gone from the board', await ev(`[...document.querySelectorAll('#todo-view-list .todo-title')].some(t => t.textContent.startsWith('comprare latte'))`) === false);
const bellAfter = await ev(`_dueTodos().map(x => x.file).join(',')`);
say('an archived task no longer rings in the bell', bellBefore.includes('comprare-latte') && !bellAfter.includes('comprare-latte'), bellBefore + ' → ' + bellAfter);
await ev(`$('tv-archive-btn').click()`); await sleep(1000);
const view = await ev(`(() => ({ rows: [...document.querySelectorAll('#todo-view-list .todo-row.archived')].map(r => [r.querySelector('.todo-title').textContent, r.querySelector('.todo-meta').textContent]), add: getComputedStyle($('todo-add-row')).display, active: $('tv-archive-btn').classList.contains('active') }))()`);
say('the Archive view lists it, with all its lines and "from Upcoming"', view.rows.length === 1 && view.rows[0][0] === 'comprare latte\nseconda riga' && /Upcoming/.test(view.rows[0][1]) && view.active && view.add === 'none', JSON.stringify(view));
await ev(`document.querySelector('#todo-view-list .todo-row.archived .todo-row-btn.restore').click()`); await sleep(1200);
const back = fs.existsSync(`${VAULT}/todo/upcoming/comprare-latte.md`) ? fs.readFileSync(`${VAULT}/todo/upcoming/comprare-latte.md`, 'utf8') : '';
say('Restore puts it back in Upcoming, without the archive line, archive empty', back.includes('comprare latte\nseconda riga') && !/archived:/.test(back) && /remind:/.test(back) && fs.readdirSync(A).length === 0, back);
// delete forever: archive both, then one forever, then empty the archive
await ev(`$('tv-archive-btn').click()`); await sleep(600);
await ev(`(async () => { await window.inkwell.todo.archive('upcoming', 'comprare-latte.md'); await window.inkwell.todo.archive('today', 'secondo.md'); })()`); await sleep(300);
await ev(`$('tv-archive-btn').click()`); await sleep(1000);
const geo = await ev(`(() => { const a = $('tv-archive-btn').getBoundingClientRect(), s = $('todo-layout-seg').getBoundingClientRect(), e = document.querySelector('.todo-archive-empty-btn').getBoundingClientRect(); return { after: Math.round(a.left - s.right), aH: Math.round(a.height), eH: Math.round(e.height), aF: getComputedStyle($('tv-archive-btn')).fontSize, eF: getComputedStyle(document.querySelector('.todo-archive-empty-btn')).fontSize }; })()`);
say('Archive sits right after the Board/List switch', geo && geo.after >= 4 && geo.after <= 12, JSON.stringify(geo));
say('Empty archive is a trash icon as tall as the Archive button, with its name as tooltip', geo && Math.abs(geo.aH - geo.eH) <= 2, JSON.stringify(geo));
say('the first archived task starts ≥40px below the trash button (room for its tooltip)', await ev(`(() => { const e = document.querySelector('.todo-archive-empty-btn').getBoundingClientRect(), r = document.querySelector('#todo-view-list .todo-row.archived').getBoundingClientRect(); return r.top - e.bottom; })()`) >= 40);
say('…and it has the icon and the tooltip', await ev(`(() => { const e = document.querySelector('.todo-archive-empty-btn'); return !!e.querySelector('svg') && /archiv/i.test(e.title) && e.textContent.trim() === ''; })()`) === true);
await ev(`document.querySelector('#todo-view-list .todo-row.archived .todo-row-btn.del').click()`); await sleep(1000);
say('Delete forever really deletes the file', fs.readdirSync(A).length === 1, JSON.stringify(fs.readdirSync(A)));
await ev(`document.querySelector('.todo-archive-empty-btn').click()`); await sleep(1200);
say('Empty archive deletes the rest', fs.readdirSync(A).length === 0, JSON.stringify(fs.readdirSync(A)));
await ev(`document.querySelector('.tv-layout[data-layout="board"]').click()`); await sleep(800);
say('the Board button leaves the Archive', await ev(`$('todo-view-list').classList.contains('kanban') && !$('tv-archive-btn').classList.contains('active')`) === true);
const bad = ok.filter(x => !x).length;
console.log(`\n${ok.length - bad}/${ok.length} passed`);
process.exit(bad ? 1 : 0);
