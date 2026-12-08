// The daily update check: one GET, one line in the bell, and nothing else.
//
// Amelie cannot install its own update (.run installer, no update channel), so this
// only ever SAYS a newer release exists. The network call itself is not exercised here
// — latestRelease() is stubbed — because what breaks in a feature like this is never
// the request: it is announcing the same version every morning, comparing "1.0.9"
// against "1.0.10" as strings, or filing an error notification when the machine simply
// has no internet.
//
//   run: npm run test:updatecheck     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-updchk'; const VAULT = `${HOME}/vault`; const PORT = 9393;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch { xvfb = false; if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no display'); process.exit(0); } }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.writeFileSync(`${VAULT}/notes/uno.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nuno\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, eargs, { cwd: REPO, env: { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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

// ── Version comparison: the string trap ──────────────────────────────────────
say('1.0.10 is newer than 1.0.9 (string compare says otherwise)',
  await ev(`cmpVersions('1.0.10','1.0.9')`) === 1, String(await ev(`cmpVersions('1.0.10','1.0.9')`)));
say('equal versions compare equal', await ev(`cmpVersions('1.0.82','1.0.82')`) === 0);
say('a shorter version is handled', await ev(`cmpVersions('1.1','1.0.99')`) === 1);
say('and rubbish does not crash it', await ev(`cmpVersions('','1.0.0')`) === -1);

// ── No automatic check (serekkr 08/12/2026) ─────────────────────────────────
// A privacy app must not call GitHub on its own: nothing runs at startup, there is no
// switch in Settings, and the only request is the About button, when it is pressed.
say('window.i18n loaded at all — i18n.js parsed',
  await ev(`typeof window.i18n === 'object' && typeof window.i18n.t === 'function'`) === true);
say('there is no automatic check any more',
  await ev(`['setupUpdateCheck','scheduleUpdateCheck','maybeCheckForUpdate'].every(f => typeof window[f] === 'undefined')`) === true);
say('and no switch for it in Settings', await ev(`!document.getElementById('cfg-update-check')`) === true);

// ── The button in About: it ASKS now, instead of opening a browser ───────────
// serekkr, 13/10/2026: "invece di mandarmi alla pagina github riusciamo a mandare un
// messaggio tipo update to v0.XX.X available". The decision is pure for the same
// reason as the one above; the click is then checked for landing in one of its states.
say('a newer release reads as an update', await ev(`updateCheckOutcome({version:'1.0.150'},'1.0.145')`) === 'newer');
say('the same version reads as up to date', await ev(`updateCheckOutcome({version:'1.0.145'},'1.0.145')`) === 'current');
say('a build NEWER than the last release is not told to go back',
  await ev(`updateCheckOutcome({version:'1.0.144'},'1.0.145')`) === 'current');
say('no answer from GitHub is a failure, not "up to date"',
  await ev(`updateCheckOutcome(null,'1.0.145')`) === 'failed');
say('and neither half missing passes for the other',
  await ev(`updateCheckOutcome({version:'1.0.150'}, '')`) === 'failed');

say('the About panel has a line to answer in, empty until asked',
  await ev(`(() => { const o = document.getElementById('about-update-result'); return !!o && o.textContent === ''; })()`) === true);
say('and the download button is hidden until you ask',
  await ev(`(() => { const g = document.getElementById('btn-get-update'); return !!g && g.style.display === 'none'; })()`) === true);
// The click itself: GitHub may or may not be reachable from here, so what is checked is
// that it ANSWERS on screen — in one of the three shapes — and never silently does
// nothing (which is what it did before: it opened a browser and left the panel blank).
await ev(`document.getElementById('btn-check-updates').click()`);
await sleep(6000);
const line = await ev(`document.getElementById('about-update-result').textContent`);
say('clicking it writes an answer into the panel', /^[✓✗↑]/.test(String(line || '')), JSON.stringify(line));
say('and the answer is one of the three it knows',
  /latest version|Update to|Could not reach|ultima versione|Aggiornamento|raggiungere/i.test(String(line || '')), JSON.stringify(line));

// ── The address, so you know where updates come from ─────────────────────────
// serekkr, 13/10/2026: "fai vedere anche il url … così la gente lo sa il link dove
// andare per scaricare aggiornamenti". A version number nobody can act on is half
// the message.
// The textual address under the button was removed on request (serekkr 05/11/2026):
// the button already opens it. The line must stay hidden after a check.
say('a check does NOT show the address as text (the button opens it)', await ev(`(() => {
  const u = document.getElementById('about-update-url');
  return !u || (u.style.display === 'none' && u.textContent === '');
})()`) === true, await ev(`(document.getElementById('about-update-url')||{}).textContent`));
say('the address goes away with the rest when you leave', await ev(`(() => {
  resetAboutUpdateLine();
  const u = document.getElementById('about-update-url');
  return u.textContent === '' && u.style.display === 'none';
})()`) === true);
// Put an answer back for the panel-lifetime checks below.
await ev(`document.getElementById('btn-check-updates').click()`);
await sleep(6000);

// ── What "get it" offers ─────────────────────────────────────────────────────
// A release that carries the .run is offered as the FILE — the browser downloads the
// installer instead of landing you on a page to hunt on — and the label says so.
const tgt = (o) => ev(`JSON.stringify(updateDownloadTarget(${o}))`).then(JSON.parse);
{
  const t = await tgt(`{version:'1.0.150', url:'https://github.com/serekkr/Amelie/releases/tag/v1.0.150', asset:'https://github.com/serekkr/Amelie/releases/download/v1.0.150/amelie_1.0.150.run'}`);
  say('a release with the installer offers the file', /amelie_1\.0\.150\.run$/.test(t.href), JSON.stringify(t));
  say('and the button says "download the update"', t.label === 'about.download_update', JSON.stringify(t));
}
{
  const t = await tgt(`{version:'1.0.150', url:'https://github.com/serekkr/Amelie/releases/tag/v1.0.150'}`);
  say('one without it offers its page', /\/tag\/v1\.0\.150$/.test(t.href), JSON.stringify(t));
  say('and the button says so instead', t.label === 'about.open_releases', JSON.stringify(t));
}
say('no release at all falls back to the list of releases',
  (await tgt('null')).href === 'https://github.com/serekkr/amelie/releases');

// ── After a check, the row is whole ──────────────────────────────────────────
// serekkr, 13/10/2026, looking at it with nothing newer to fetch: the button and the
// address belong on screen whatever the answer — a panel that hides where the app
// comes from until the day there is an update hides it almost always.
say('the button is on screen after a check, even with nothing newer',
  await ev(`(() => { const g = document.getElementById('btn-get-update'); return !!g && g.style.display !== 'none'; })()`) === true);
// After an answer "Check for updates" goes away: only the download stays (serekkr 08/12/2026).
say('"Check for updates" is gone after an answer, in the same row as the download',
  await ev(`(() => { const a = document.getElementById('btn-check-updates'), b = document.getElementById('btn-get-update');
    return a.parentElement === b.parentElement && a.style.display === 'none'; })()`) === true);
say('its label says what it will do when there is nothing to fetch',
  (await ev(`document.querySelector('#btn-get-update span').textContent`) || '').length > 0,
  await ev(`document.querySelector('#btn-get-update span').textContent`));

// ── The answer does not outlive the panel ────────────────────────────────────
// serekkr, 13/10/2026: "dopo aver fatto check for update non sparisce la scritta
// neanche dopo che chiudo la schermata options". It is about a moment, not a setting.
say('the line is there right after a check',
  (await ev(`document.getElementById('about-update-result').textContent`)).length > 0);
say('closing and reopening Settings clears it', await ev(`(async () => {
  document.getElementById('settings-modal').style.display = 'none';
  await openSettings();
  const o = document.getElementById('about-update-result');
  const g = document.getElementById('btn-get-update');
  return o.textContent === '' && g.style.display === 'none';
})()`) === true);
say('and so does walking back into About', await ev(`(() => {
  const o = document.getElementById('about-update-result');
  const g = document.getElementById('btn-get-update');
  o.textContent = '↑ something from before'; g.style.display = '';
  resetAboutUpdateLine();
  return o.textContent === '' && g.style.display === 'none';
})()`) === true);
say('and leaving About brings "Check for updates" back',
  await ev(`(() => { const a = document.getElementById('btn-check-updates'); a.style.display = 'none'; resetAboutUpdateLine(); return a.style.display === ''; })()`) === true);

console.log(`\n${ok.every(Boolean) ? `all ${ok.length} passed` : `${ok.filter(Boolean).length}/${ok.length}`}`);
process.exit(ok.every(Boolean) ? 0 : 1);
