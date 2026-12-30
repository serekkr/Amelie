// Encryption turned on and off on 784 notes while the app is killed at different moments: every
// note must still be there, whole, in one form or the other, and readable after the next start.
// (needs xvfb-run; PORT=, APP=<unpacked binary>)
import fs from 'node:fs'; import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
const REPO = process.cwd(), APP = process.env.APP || '', PORT = Number(process.env.PORT) || 9449, PASS = 'password-prova';
const HOME = `${process.env.HOME}/.cache/amelie-crash-test-${PORT}`, VAULT = `${HOME}/vault`, N = `${VAULT}/notes`, MANY = 784;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); } catch { console.log('SKIP: no xvfb-run'); process.exit(0); }
let bad = 0, n = 0; const check = (name, ok, d = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n        ${JSON.stringify(d)}`}`); };
const until = async (f, ms) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await f(); if (v) return v; await sleep(5); } return v; };
fs.rmSync(HOME, { recursive: true, force: true });
const text = (i) => `Nota numero ${i}\n${'riga con accènti\n'.repeat(1 + i % 200)}fine ${i}`, name = (i) => `c${i % 30}/n${i}`;
for (let i = 0; i < 30; i++) fs.mkdirSync(`${N}/c${i}`, { recursive: true });
for (let i = 0; i < MANY; i++) fs.writeFileSync(`${N}/${name(i)}.md`, `---\ncreated: 2026-09-01 10:00\nmodified: 2026-09-01 10:00\n---\n\n${text(i)}\n`);
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ sync: { enabled: false } }));
let child, ws; const stop = () => { try { ws?.close(); } catch {} try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
setTimeout(() => { console.error('TIMEOUT'); stop(); process.exit(2); }, 100000);
async function start() {
  child = spawn('xvfb-run', ['-a', APP || `${REPO}/node_modules/electron/dist/electron`, ...(APP ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'],
    { cwd: REPO, env: { ...process.env, HOME, AMELIE_TEST: '1', ELECTRON_RUN_AS_NODE: undefined, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: 'disabled:' }, detached: true, stdio: 'ignore' });
  const t = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.type === 'page' && /index\.html/.test(x.url)); } catch { return null; } }, 20000);
  ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
  const ev = async (x) => { const m = await new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })); }); return m.result?.exceptionDetails ? 'ERR ' + m.result.exceptionDetails.exception?.description?.split('\n')[0] : m.result?.result?.value; };
  await until(() => ev(`typeof loadTree === 'function' && !!window.inkwell?.vault`), 15000); await sleep(400);
  return ev;
}
const files = () => fs.readdirSync(N, { recursive: true });
const forms = () => { const s = new Set(files()); let md = 0, enc = 0; const lost = []; for (let i = 0; i < MANY; i++) { const a = s.has(name(i) + '.md'), b = s.has(name(i) + '.enc'); if (a) md++; if (b) enc++; if (!a && !b) lost.push(i); } return { md, enc, lost, tmp: [...s].filter((f) => f.endsWith('.amelie-tmp')).length }; };
const allRead = async (ev) => { const wrong = await ev(`(async () => { const out = []; for (let i = 0; i < ${MANY}; i++) { const t = await window.inkwell.readNote('c' + (i % 30) + '/n' + i + '.md').catch((e) => 'ERR ' + e.message); const s = typeof t === 'string' ? t : JSON.stringify(t); if (!s.includes('Nota numero ' + i + '\\n') && !s.includes('Nota numero ' + i + '\\\\n') || !s.includes('fine ' + i)) out.push([i, s.slice(0, 80)]); } return out; })()`); return wrong; };
try {
  let ev = await start();
  const seen = new Set();
  // When to kill: as soon as the first copies appear, while the originals are being replaced, later.
  for (const [job, when, wait] of [['enable', 'tmp', 0], ['enable', 'tmp', 40], ['enable', 'swap', 0], ['disable', 'tmp', 0], ['disable', 'swap', 0]]) {
    if (job === 'disable') { const r = await ev(`window.inkwell.vault.unlock('${PASS}').then((r) => r.ok)`); await until(() => forms().enc === MANY && forms().md === 0, 10000); if (r !== true) throw new Error('unlock ' + r); }
    const from = job === 'enable' ? 'enc' : 'md';
    ev(`window.inkwell.vault.${job}Encryption('${PASS}')`).catch(() => {});
    await until(() => { const f = forms(); return when === 'tmp' ? f.tmp > 0 : f[from] > 0; }, 15000); await sleep(wait); stop();
    await sleep(300); const f = forms(); seen.add(f.tmp ? 'copies written' : f.md && f.enc ? 'half replaced' : 'finished');
    check(`${job}, killed (${when}+${wait} ms): no note missing`, f.lost.length === 0, f); console.log(`      left: ${f.md} in clear, ${f.enc} encrypted, ${f.tmp} copies`);
    ev = await start();
    const on = JSON.parse(fs.readFileSync(`${HOME}/.local/share/amelie/amelie.json`, 'utf8')).encryption?.enabled;
    if (on) { const u = await ev(`window.inkwell.vault.unlock('${PASS}').then((r) => r.ok)`); check('  the password still opens it', u === true, u); }
    const wrong = await allRead(ev); check(`  all ${MANY} notes readable, whole`, Array.isArray(wrong) && wrong.length === 0, Array.isArray(wrong) ? wrong.slice(0, 3) : wrong);
    if (job === 'enable') { const r = await ev(`window.inkwell.vault.disableEncryption('${PASS}').then((r) => r.ok || r.code)`); if (when !== 'swap') { const g = forms(); check('  turned off: all in clear, no copies left', r === true && g.md === MANY && !g.enc && !g.tmp, [r, g]); } else await ev(`window.inkwell.vault.enableEncryption('${PASS}').then((r) => r.ok)`); }
  }
  console.log('      moments hit:', [...seen].join(', ')); check('at least one kill landed in the middle', seen.has('copies written') || seen.has('half replaced'), [...seen]);
} catch (e) { check('run', false, e.stack); } finally { stop(); await sleep(400); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
