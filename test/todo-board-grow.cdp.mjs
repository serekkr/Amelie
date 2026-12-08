// ToDo Board: columns start at the window's foot and grow with the tasks, no fill.
// Throwaway vault under /tmp, no session bus.
//
//   run: node test/todo-board-grow.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-boardgrow'; const VAULT = `${HOME}/vault`; const PORT = 9413;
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
for (let i = 0; i < 25; i++) fs.writeFileSync(`${VAULT}/todo/today/t${String(i).padStart(2,'0')}.md`, `---\ncreated: 2026-12-01 10:00\n---\ntask ${i}`);
fs.writeFileSync(`${VAULT}/todo/today/multi.md`, `---\ncreated: 2026-12-01 10:00\n---\nprima riga\nseconda riga\nterza riga`);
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




// ── Board columns: start at the window's foot, grow with the tasks (serekkr 09/12/2026) ──
await ev(`showTodoView()`); await sleep(1500);
const g = await ev(`(() => { const secs = [...document.querySelectorAll('#todo-view-list.kanban .todo-section')]; const v = document.getElementById('todo-view');
  return { n: secs.length, h: secs.map(x => Math.round(x.getBoundingClientRect().height)), rows: secs.map(x => x.querySelectorAll('.todo-row').length), floor: Math.max(260, innerHeight - 300), scroll: v.scrollHeight > v.clientHeight,
    bg: secs.map(x => getComputedStyle(x).backgroundColor), bw: secs.map(x => ['Top','Right','Bottom','Left'].map(k => getComputedStyle(x)['border'+k+'Width']).join(' ')) }; })()`);
const full = g.rows.indexOf(Math.max(...g.rows));
say('25 tasks: the fullest column is taller than the normal view', g.h[full] > g.floor + 50, JSON.stringify(g));
say('the other columns keep at least the normal height', g.h.every(h => h >= g.floor - 1), JSON.stringify(g));
say('the page scrolls to reach the last task', g.scroll, JSON.stringify(g));
say('columns have no fill', g.bg.every(b => b === 'rgba(0, 0, 0, 0)' || b === 'transparent'), JSON.stringify(g.bg));
const last = await ev(`(() => { const rows = [...document.querySelectorAll('#todo-view-list.kanban .todo-row')]; const r = rows[rows.length - 1]; r.scrollIntoView(); const b = r.getBoundingClientRect(); return b.bottom <= innerHeight && b.top >= 0; })()`);
say('columns have no edge', g.bw.every(w => w === '0px 0px 0px 0px'), JSON.stringify(g.bw));
const cardBg = await ev(`(() => { const r = document.querySelector('#todo-view-list.kanban .todo-row'); const p = document.createElement('div'); p.style.background = 'var(--bg-2)'; document.body.appendChild(p); const want = getComputedStyle(p).backgroundColor; p.remove(); return [getComputedStyle(r).backgroundColor, want]; })()`);
say('task cards have the old column fill (--bg-2)', cardBg && cardBg[0] === cardBg[1], JSON.stringify(cardBg));
const cnt = await ev(`(() => { const c = document.querySelector('#todo-view-list .todo-sec-count'); const cs = getComputedStyle(c); const p = document.createElement('div'); p.style.color = 'var(--text-0)'; document.body.appendChild(p); const want = getComputedStyle(p).color; p.remove(); return { color: cs.color, want, bg: cs.backgroundColor, text: c.textContent }; })()`);
say('the column count is bright and on a pill', cnt && cnt.color === cnt.want && cnt.bg !== 'rgba(0, 0, 0, 0)' && /^\d+$/.test(cnt.text), JSON.stringify(cnt));
say('the last task can be scrolled into view', last === true, String(last));
const gapB = await ev(`(() => { const r = [...document.querySelectorAll('#todo-view-list.kanban .todo-row')].find(x => x.querySelector('.todo-chip')); if (!r) return null; return Math.round(r.querySelector('.todo-chip').getBoundingClientRect().top - r.querySelector('.todo-title').getBoundingClientRect().bottom); })()`);
say('Board: at least 8px between the task text and the date chip', gapB != null && gapB >= 8, String(gapB));
const icoX = await ev(`(() => { const r = [...document.querySelectorAll('#todo-view-list.kanban .todo-row')].find(x => x.querySelector('.todo-chip')); const c = r.querySelector('.todo-chip'); const rg = document.createRange(); rg.setStart(c.firstChild, 0); rg.setEnd(c.firstChild, 1); const m = document.createRange(); const meta = r.querySelector('.todo-meta'); m.setStart(meta.firstChild, 0); m.setEnd(meta.firstChild, 1); return Math.round(rg.getBoundingClientRect().left - m.getBoundingClientRect().left); })()`);
say('Board: the chip icon starts right above the C of Created', icoX != null && Math.abs(icoX) <= 2, String(icoX));
// ── the List view gets the same look (serekkr 09/12/2026) ──
await ev(`setTodoLayout ? setTodoLayout('list') : null`).catch?.(() => {});
await ev(`(() => { const b = document.querySelector('.tv-layout[data-layout="list"]'); if (b) b.click(); })()`); await sleep(800);
const L = await ev(`(() => { const secs = [...document.querySelectorAll('#todo-view-list:not(.kanban) .todo-section')]; const r = document.querySelector('#todo-view-list:not(.kanban) .todo-row'); const c = document.querySelector('#todo-view-list .todo-sec-count');
  const p = document.createElement('div'); p.style.background = 'var(--bg-2)'; document.body.appendChild(p); const bg2 = getComputedStyle(p).backgroundColor; p.remove();
  return { n: secs.length, bg: secs.map(x => getComputedStyle(x).backgroundColor), bw: secs.map(x => getComputedStyle(x).borderTopWidth + ' ' + getComputedStyle(x).borderLeftWidth), card: r && getComputedStyle(r).backgroundColor, bg2, cnt: c && getComputedStyle(c).backgroundColor }; })()`);
say('List: sections without fill and without edge', L && L.n > 0 && L.bg.every(b => b === 'rgba(0, 0, 0, 0)') && L.bw.every(w => w === '0px 0px'), JSON.stringify(L));
say('List: cards with the old column fill, count on a pill', L && L.card === L.bg2 && L.cnt && L.cnt !== 'rgba(0, 0, 0, 0)', JSON.stringify(L));
const chipPos = await ev(`(() => { const r = [...document.querySelectorAll('#todo-view-list:not(.kanban) .todo-row')].find(x => x.querySelector('.todo-chip')); if (!r) return null; const t = r.querySelector('.todo-title').getBoundingClientRect(), lh = parseFloat(getComputedStyle(r.querySelector('.todo-title')).lineHeight), c = r.querySelector('.todo-chip').getBoundingClientRect(), m = r.querySelector('.todo-main').getBoundingClientRect(); return { dy: Math.round(Math.abs((c.top + c.bottom) / 2 - (t.top + lh / 2))), cRight: Math.round(m.right - c.right), tLeft: Math.round(t.left - m.left) }; })()`);
say('List: the due chip is level with the task\'s first line, at the right', chipPos && chipPos.dy <= 4 && chipPos.cRight <= 2, JSON.stringify(chipPos));
const ml = await ev(`(() => { const t = [...document.querySelectorAll('#todo-view-list .todo-title')].find(x => x.textContent.startsWith('prima riga')); if (!t) return null; return { text: t.textContent, lines: Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)) }; })()`);
say('a 3-line task shows all three lines', ml && ml.text === 'prima riga\nseconda riga\nterza riga' && ml.lines >= 3, JSON.stringify(ml));
const lvl = await ev(`(() => { const r = [...document.querySelectorAll('#todo-view-list:not(.kanban) .todo-row')].find(x => x.querySelector('.todo-chip')); const c = r.querySelector('.todo-chip').getBoundingClientRect(); const bs = [...r.querySelectorAll('.todo-row-btn')].map(b => b.getBoundingClientRect()); return bs.map(b => Math.round((b.top + b.bottom) / 2 - (c.top + c.bottom) / 2)); })()`);
say('List: the hover buttons are level with the date chip', lvl && lvl.length && lvl.every(d => Math.abs(d) <= 2), JSON.stringify(lvl));
// few tasks: no scrollbar, columns reach the foot (serekkr 09/12/2026 23:44)
await ev(`(async () => { for (const f of (await window.inkwell.todo.list()).today.map(x => x.file)) if (/^t\\d/.test(f)) await window.inkwell.todo.remove('today', f); })()`);
await ev(`document.querySelector('.tv-layout[data-layout="board"]').click()`); await sleep(1000);
for (const open of [false, true]) {
  if (open) { await ev(`addTodo ? addTodo() : null`); await sleep(800); }
  const f = await ev(`(() => { const v = $('todo-view'); const secs = [...document.querySelectorAll('#todo-view-list.kanban .todo-section')]; const vb = v.getBoundingClientRect().bottom; return { sh: v.scrollHeight, ch: v.clientHeight, gap: Math.round(vb - Math.max(...secs.map(x => x.getBoundingClientRect().bottom))), add: !!document.querySelector('#todo-add-row .todo-editor') }; })()`);
  say(`few tasks${open ? ' (New task open)' : ''}: no scrollbar, columns reach near the foot`, f && f.sh <= f.ch && f.gap >= 0 && f.gap <= 80 && f.add === open, JSON.stringify(f));
}
{ const v = await ev(`(() => { const c = document.createElement('span'); c.className = 'todo-chip overdue'; document.getElementById('todo-view-list').appendChild(c); const b = getComputedStyle(c).backgroundColor, col = getComputedStyle(c).color; c.className = 'todo-chip'; const b2 = getComputedStyle(c).backgroundColor; c.remove(); return [b, col, b2]; })()`);
  say('Overdue chip has the same grey pill as the others (no red mask), text stays red', v && v[0] === v[2] && v[2] !== 'rgba(0, 0, 0, 0)' && v[1] !== 'rgba(0, 0, 0, 0)', JSON.stringify(v)); }
// Board editor: the due date is shown whole (not cut with …)
await ev(`document.querySelector('.tv-layout[data-layout="board"]').click()`); await sleep(600);
await ev(`(() => { const t = document.querySelector('#todo-view-list.kanban .todo-row .todo-title'); t.click(); })()`); await sleep(900);
const tr = await ev(`(() => { const ed = document.querySelector('#todo-view-list.kanban .todo-editor'); if (!ed) return null; const w = ed.querySelector('.dp-wrap'); const sp = w.querySelector('span') || w; const b = w.querySelector('button') || w;
  const p = document.createElement('div'); p.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + getComputedStyle(sp).font; p.textContent = '11/12/2026, 16:30'; document.body.appendChild(p); const need = p.getBoundingClientRect().width; p.remove();
  return { need: Math.round(need), have: Math.round(sp.getBoundingClientRect().width), fieldW: Math.round(w.getBoundingClientRect().width), cardW: Math.round(ed.getBoundingClientRect().width) }; })()`);
say('Board editor: the due-date field is wide enough for "11/12/2026, 16:30"', tr && tr.fieldW >= tr.need + 40 && tr.fieldW >= tr.cardW - 30, JSON.stringify(tr));
{ const v = await ev(`(async () => { const L = await window.inkwell.todo.list(); const f = L.today[0].file; await window.inkwell.todo.move(f, 'today', 'done'); await renderTodoView(); const c = document.querySelector('#todo-view-list .todo-row.done .todo-check'); const cs = getComputedStyle(c); const o = document.querySelector('#todo-view-list .todo-row:not(.done) .todo-check'); return { txt: c.textContent, bg: cs.backgroundColor, bc: cs.borderTopColor, open: o && getComputedStyle(o).borderTopColor, bw: cs.borderTopWidth, col: cs.color }; })()`);
  say('a done task: the same thin circle as an open one, with a green ✓, no fill', v && v.txt === '✓' && v.bg === 'rgba(0, 0, 0, 0)' && v.bc === v.open && v.bw !== '0px' && v.col !== v.bc, JSON.stringify(v)); }
const bad = ok.filter(x => !x).length;
console.log(`\n${ok.length - bad}/${ok.length} passed`);
process.exit(bad ? 1 : 0);
