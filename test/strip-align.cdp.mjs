// The sidebar's action strip and the note's toolbar: their bottom rules meet
// when that is a small nudge, and otherwise the strip stays tight.
//
// They are two different stacks — search box + icon row on the left, title +
// dates + formatting tools on the right — so their bottom rules land at
// different heights. alignSidebarStrip() closes that gap at runtime by sharing
// extra padding above and below the icons (a constant would be right at exactly
// one icon size). But every pixel of that padding also pushes the note list
// down, and since 2026-10-30 (STRIP_PAD_MAX 48 -> 6, "buco grigio" reported with
// a screenshot) the app only does it when the gap is at most 6 pre-zoom px. The
// real gap with today's header (title row + "created" row lowered to 14px) is
// ~33px at 100% — so in normal use the strip keeps its authored, tight padding
// and the notes start right under the icons. This test pins BOTH halves:
//   - a big gap is left alone (no hollow strip, tree straight under the rule);
//   - a gap within the cap is still closed to within 1px, icons centred.
//
// It drives the real app at three icon sizes and on a note whose header
// carries extra rows, since that moves the toolbar without resizing it.
//
//   run: npm run test:align     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-stripalign'; const VAULT = `${HOME}/vault`; const PORT = 9393;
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
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.writeFileSync(`${VAULT}/notes/semplice.md`, '---\ncreated: 2026-08-27 10:00\n---\n\ntesto\n');
fs.writeFileSync(`${VAULT}/notes/con tag.md`,
  '---\ncreated: 2026-08-27 10:01\ntags: [lavoro, casa]\nsource: https://example.com/pagina\n---\n\ntesto #lavoro\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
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
const ev = x => new Promise(res => { const my = ++id; pending.set(my, m => res(m.result?.result?.value)); ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })); setTimeout(() => { if (pending.delete(my)) res(null); }, 20000); });
// Same channel, any domain: the narrow-window case below squeezes the viewport
// with Emulation rather than resizing the real window, which xvfb will not do.
const cdp = (method, params) => new Promise(res => { const my = ++id; pending.set(my, m => res(m.result)); ws.send(JSON.stringify({ id: my, method, params })); setTimeout(() => { if (pending.delete(my)) res(null); }, 20000); });
await sleep(1800);
const results = []; const check = (n, p, d) => { results.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : `\n        ${d}`}`); };

const CAP = 6;   // STRIP_PAD_MAX in app.js, pre-zoom px
const gap = () => ev(`(() => {
  const s = document.getElementById('sidebar-views'), t = document.getElementById('editor-toolbar');
  const tree = document.getElementById('file-tree');
  if (!s || !t) return null;
  const sr = s.getBoundingClientRect(), tb = t.getBoundingClientRect().bottom;
  const btn = s.querySelector('.sidebar-view-btn');
  const br = btn ? btn.getBoundingClientRect() : null;
  const cs = getComputedStyle(s);
  // One row of formatting buttons = the window is wide enough that the toolbar
  // has a row to line up with (the narrow case is handled further down).
  const tops = [...document.querySelectorAll('#toolbar-buttons > *')]
    .filter(e => e.getBoundingClientRect().height).map(e => e.getBoundingClientRect().top);
  return {
    gap: Math.round(tb - sr.bottom), strip: Math.round(sr.bottom), toolbar: Math.round(tb),
    zoom: parseFloat(cs.zoom) || 1,
    preZoomGap: +((tb - sr.bottom) / (parseFloat(cs.zoom) || 1)).toFixed(2),
    // The extra height has to be shared above and below the icons: dumping it
    // all underneath left them riding at the top of a tall empty strip.
    above: br ? Math.round(br.top - sr.top) : null,
    below: br ? Math.round(sr.bottom - br.bottom) : null,
    inline: s.style.paddingTop + '|' + s.style.paddingBottom,
    treeGap: tree ? Math.round(tree.getBoundingClientRect().top - sr.bottom) : null,
    oneRow: tops.length > 0 && Math.max(...tops) - Math.min(...tops) < 8,
  };
})()`);
// "Tight" = the authored padding, nothing written inline, and the note list
// starting directly under the rule (no grey hole between the icons and the tree).
const tight = g => !!g && g.inline === '|' && Math.abs(g.treeGap) <= 1;
const realign = () => ev(`(window.dispatchEvent(new Event('resize')), 1)`);

// Give the strip extra authored top padding so its rule ends `want` pre-zoom px
// above the toolbar's — a gap inside the cap, as a slightly different header or
// font would give — and check the app closes it. The probe is a stylesheet rule,
// so the inline padding alignSidebarStrip() writes still wins over it.
const nudged = async want => {
  await ev(`(() => { document.getElementById('probe-strip')?.remove();
    const s = document.getElementById('sidebar-views'); s.style.paddingTop = s.style.paddingBottom = ''; return 1; })()`);
  await realign(); await sleep(300);
  const g0 = await gap();
  const extra = Math.max(0, g0.preZoomGap - want);
  await ev(`(() => { const st = document.createElement('style'); st.id = 'probe-strip';
    st.textContent = 'html body #sidebar-views { padding-top: ${extra}px; }';
    document.head.appendChild(st); return 1; })()`);
  await realign(); await sleep(400);
  const g = await gap();
  await ev(`(document.getElementById('probe-strip')?.remove(), 1)`);
  await realign(); await sleep(400);
  const after = await gap();
  return { g0, g, after };
};

for (const [label, name] of [['a plain note', 'semplice'], ['a note carrying tags and a source', 'con tag']]) {
  await ev(`(async () => { const n = (state.notes||[]).find(x => x.name === ${JSON.stringify(name)}); if (n) await openNote(n); })()`);
  await sleep(1300);
  const g = await gap();
  check(`on ${label} the gap to the toolbar (${g && g.preZoomGap}px) is past the ${CAP}px cap, so the strip stays tight and the notes start right under it`,
    !!g && g.oneRow && g.preZoomGap > CAP && tight(g), JSON.stringify(g));
  const n = await nudged(3);
  check(`on ${label} a gap within the cap is closed: the two rules meet (gap ${n.g && n.g.gap}px) with the icons centred (${n.g && n.g.above}/${n.g && n.g.below})`,
    !!n.g && Math.abs(n.g.gap) <= 1 && Math.abs(n.g.above - n.g.below) <= 2, JSON.stringify(n));
}

// The gap moves with the icon-size setting, which is why it is measured at
// runtime rather than padded by a constant.
for (const z of [70, 130, 100]) {
  await ev(`applyAppearance({ ...loadAppearance(), toolbarZoom: ${z} }), 1`);
  await sleep(900);
  const g = await gap();
  const n = await nudged(4);
  check(`at icon size ${z}%: big gap left tight (${g && g.preZoomGap}px), small gap closed (gap ${n.g && n.g.gap}px, icons ${n.g && n.g.above}/${n.g && n.g.below}), and tight again once it grows`,
    !!g && g.oneRow && tight(g)
      && !!n.g && Math.abs(n.g.gap) <= 1 && Math.abs(n.g.above - n.g.below) <= 2
      && tight(n.after),
    JSON.stringify({ g, n }));
}

// …and never while the toolbar has wrapped. Narrow the window and the
// breadcrumb and the formatting row fold onto several lines, dropping the
// toolbar 100–200px: following that hollowed the sidebar out, leaving the five
// icons floating in the middle of an empty strip with the note list pushed off
// the top of the window (2026-09-22, v1.0.83 — 75.65px of padding a side, kept
// in localStorage and restored on every start). Past the cap the strip keeps
// its authored padding instead.
const pad = () => ev(`(() => {
  const s = document.getElementById('sidebar-views');
  const cs = getComputedStyle(s);
  return { top: Math.round(parseFloat(cs.paddingTop) || 0), bottom: Math.round(s.getBoundingClientRect().bottom) };
})()`);
const before = await gap();
const narrow = await (async () => {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 620, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(900);
  const p = await pad();
  await cdp('Emulation.clearDeviceMetricsOverride', {});
  await sleep(900);
  return p;
})();
check(`a window too narrow for one toolbar row leaves the strip alone (${narrow && narrow.top}px of padding, was 76)`,
  !!narrow && narrow.top <= 28, JSON.stringify(narrow));
const back = await gap();
const stored = await ev(`localStorage.getItem('amelie.strip-pad')`);
check(`and once the window is wide again the strip is exactly where it was (rule at ${back && back.strip}px, was ${before && before.strip}px), nothing stale remembered`,
  !!back && !!before && back.strip === before.strip && back.gap === before.gap && tight(back)
    && !(parseFloat(stored) > CAP), JSON.stringify({ before, back, stored }));

// The create row's icons keep their size and place when the sidebar is dragged wider
// (serekkr 17/12/2026: "devono rimanere fisse le dimensioni").
const icons = W => ev(`(async () => { document.getElementById('sidebar').style.width = ${W ? `'${W}px'` : "''"}; await new Promise(r => setTimeout(r, 300));
  return JSON.stringify([...document.querySelectorAll('#sidebar-views .sidebar-view-btn')].map(b => [b.getBoundingClientRect().left, b.getBoundingClientRect().width])); })()`);
const narrowIcons = await icons(0), wideIcons = await icons(620); await icons(0);
check(`the create row stays the same with the sidebar dragged wide (${narrowIcons})`, !!narrowIcons && JSON.parse(narrowIcons).every((x, i) => Math.abs(x[0] - JSON.parse(wideIcons)[i][0]) <= 1 && Math.abs(x[1] - JSON.parse(wideIcons)[i][1]) <= 1), JSON.stringify({ narrowIcons, wideIcons }));

console.log(`\n${results.every(Boolean) ? `all ${results.length} passed` : `${results.filter(Boolean).length}/${results.length} —`}`);
process.exit(results.every(Boolean) ? 0 : 1);
