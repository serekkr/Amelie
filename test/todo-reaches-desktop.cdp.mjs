// A ToDo reminder must really get to the desktop: the app runs on a private D-Bus with a stand-in
// notification service that records what it is asked to show. Nothing appears on the real desktop.
// run: npm run test:tododesktop
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn, spawnSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), P0 = +(process.env.PORT || 9780), H = `/tmp/amelie-tododesk-${P0}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (spawnSync('python3', ['-c', 'import dbus, gi']).status) { console.log('SKIP: python3 dbus/gi missing'); process.exit(0); }
const p2 = (x) => String(x).padStart(2, '0'), local = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; };
fs.rmSync(H, { recursive: true, force: true }); for (const d of ['notes', 'todo/today', 'todo/upcoming', 'todo/done']) fs.mkdirSync(`${H}/vault/${d}`, { recursive: true }); fs.mkdirSync(`${H}/.local/share/amelie`, { recursive: true });
fs.writeFileSync(`${H}/vault/notes/nota.md`, '# nota\n');
const H1 = 3600e3, todo = (b, n, o) => fs.writeFileSync(`${H}/vault/todo/${b}/${n}.md`, `---\n${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${n}\n`), now = Date.now();
todo('today', 'Persa mentre era chiusa', { remind: local(now - 2 * H1), due: local(now + 5 * H1) }); todo('today', 'Troppo vecchia', { remind: local(now - 9 * 24 * H1) });
todo('done', 'Gia fatta', { remind: local(now - H1) }); todo('upcoming', 'Senza promemoria', { due: local(now + H1) }); todo('upcoming', 'Fra un mese', { remind: local(now + 30 * 24 * H1) });
fs.writeFileSync(`${H}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: `${H}/vault`, encryption: { enabled: false } })); fs.writeFileSync(`${H}/.local/share/amelie/settings.json`, JSON.stringify({ language: 'en', sync: { enabled: false } }));
// No service folders: nothing of the real desktop can be started from here.
fs.writeFileSync(`${H}/bus.conf`, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd"><busconfig><type>session</type><listen>unix:path=${H}/bus</listen><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`);
const kids = [], run = (c, a, o = {}) => { const k = spawn(c, a, { stdio: 'ignore', ...o }); kids.push(k); return k; }, D = 600 + (P0 % 200), LOG = `${H}/notifiche.log`, ADDR = `unix:path=${H}/bus`;
let app; const kill = () => { try { process.kill(-app.pid, 'SIGKILL'); } catch {} }, stop = () => { kill(); kids.forEach((k) => k.kill()); }; process.on('exit', stop); setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 75000).unref();
run('dbus-daemon', [`--config-file=${H}/bus.conf`, '--nofork']); run('Xvfb', [`:${D}`, '-screen', '0', '1300x850x24']); await sleep(600);
run('python3', [path.join(REPO, 'test/fake-notifications.py'), LOG], { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: ADDR } }); await sleep(900);
const seen = () => fs.readFileSync(LOG, 'utf8').trim().split('\n').map((x) => JSON.parse(x)), shown = (t) => seen().filter((x) => x.show && x.title.includes(t));
let bad = 0, n = 0; const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(d)}`); };
const until = async (f, ms) => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > e) return v; await sleep(150); } };
async function start(PORT) {
  const env = { ...process.env, HOME: H, DISPLAY: `:${D}`, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: ADDR, AMELIE_TEST: '1' }; delete env.XDG_CONFIG_HOME; delete env.ELECTRON_RUN_AS_NODE;
  app = spawn(process.env.APP || `${REPO}/node_modules/electron/dist/electron`, [...(process.env.APP ? [] : [REPO]), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'], { env, stdio: 'ignore', detached: true });
  const t = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => /index\.html/.test(x.url)); } catch {} }, 20000);
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m.result); };
  const ev = async (x) => (await new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })); })).result?.value;
  await until(() => ev(`!document.documentElement.hasAttribute('data-booting') && !!_todoTick`), 15000); return ev;
}
try {
  check('the stand-in service is listening', seen()[0]?.ready === true);
  let ev = await start(P0); await until(() => shown('Persa').length, 6000);
  check('rang while Amelie was closed: shown at the next start', shown('Persa').length === 1, seen());
  check('it says when it is due and stays until dismissed', /^Due date: \d/.test(shown('Persa')[0]?.body) && shown('Persa')[0]?.urgency === 2 && shown('Persa')[0]?.timeout === 0, shown('Persa'));
  check('nothing for: done, no reminder, too old, still to come', seen().filter((x) => x.show).length === 1, seen());
  const at = Math.ceil((Date.now() + 7000) / 1000) * 1000; await ev(`(async () => { await window.inkwell.todo.create('today', 'Chiama il tecnico', '${local(at + H1)}', '', '${local(at)}'); await refreshTodoAlerts(); })()`);
  await sleep(2500); check('a new one does not ring early', shown('Chiama').length === 0); await until(() => shown('Chiama').length, 12000);
  const late = shown('Chiama')[0]?.at * 1000 - at; check(`rings at its time (${Math.round(late)} ms after)`, shown('Chiama').length === 1 && late >= -50 && late < 2000, [late, shown('Chiama')]);
  check('and lights the bell', +(await ev(`document.getElementById('notif-badge').textContent`)) >= 1);
  const at2 = Math.ceil((Date.now() + 5000) / 1000) * 1000; await ev(`(async () => { await window.inkwell.todo.create('today', 'Cancellata prima', '', '', '${local(at2)}'); await refreshTodoAlerts(); const it = Object.values(await window.inkwell.todo.list()).flat().find((x) => /Cancellata/.test(x.title)); await window.inkwell.todo.archive(it.bucket, it.file); await refreshTodoAlerts(); })()`);
  await sleep(6500); check('one deleted before its time stays quiet', shown('Cancellata').length === 0, shown('Cancellata'));
  await ev('refreshTodoAlerts()'); await sleep(500); check('each rings once', shown('Chiama').length === 1 && shown('Persa').length === 1);
  check('Amelie never takes one off the screen by itself', !seen().some((x) => x.close), seen().filter((x) => x.close));
  // Clicking them on the desktop, the older one last: with a note on screen, then from the archive.
  const click = (t) => spawnSync('dbus-send', [`--bus=${ADDR}`, '--dest=org.freedesktop.Notifications', '--type=method_call', '--print-reply', '/org/freedesktop/Notifications', 'test.Fake.Click', `uint32:${shown(t)[0].show}`]).status;
  const lit = () => ev(`document.querySelector('#todo-view-list .todo-row.from-notif .todo-title')?.textContent || ''`), board = () => ev(`document.getElementById('todo-view').style.display`), badge = async () => +(await ev(`document.getElementById('notif-badge').textContent`)) || 0;
  await ev(`openNote(flattenTree(state.notes).find((x) => x.path === 'nota.md'))`); await sleep(500); const b0 = await badge(), was = await board();
  const st = click('Chiama'); await until(lit, 5000); check('a click on the desktop opens the board on that task', st === 0 && was !== 'flex' && await board() === 'flex' && /Chiama il tecnico/.test(await lit()), [st, was, await board(), await lit()]);
  check('and counts as read in the bell', await badge() === b0 - 1, [b0, await badge()]);
  await sleep(2700); check('the light goes off by itself', await lit() === '');
  await ev(`_todoArchiveView = true; renderTodoView()`); await sleep(300); await ev(`typeof gc === 'function' && gc()`); click('Persa'); await until(lit, 5000); check('from the archive too, and for the first one shown', /Persa/.test(await lit()), await lit());
  check('no more tabs than one for the board', await ev(`tabs.filter((t) => t.type === 'todo').length`) === 1);
  await sleep(1500); await ev('window.close()').catch?.(() => {}); await sleep(1500); kill(); await sleep(500);
  ev = await start(P0 + 1); await sleep(2500); check('nor again after a restart', seen().filter((x) => x.show).length === 2, seen().filter((x) => x.show));
} catch (e) { check('run', false, e.stack); }
stop(); await sleep(300); fs.rmSync(H, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
