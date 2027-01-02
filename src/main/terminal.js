// The terminal panel: a real shell (node-pty) in the folder of a note.
//
// Who may talk to it: ONLY the terminal.html frame of the main window. Notes arrive from
// sync and imports, so the page that shows them must never be able to type into a shell:
// it can ask for a terminal in a vault folder, nothing else. Every channel below checks
// the sender frame.
const { ipcMain, clipboard } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The panel has an address of its own: between two file:// pages Electron lets one reach
// into the other, and the notes page could have driven the shell (seen 30/12/2026).
const ORIGIN = 'amelie-term://app';
const PAGE_URL = ORIGIN + '/terminal.html';
const RENDERER = path.join(__dirname, '../renderer');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
const SERVED = /^\/(terminal\.(html|js|css)|vendor\/xterm\.bundle\.(js|css)|fonts\.css|fonts\/[\w-]+\.woff2)$/;
const HIGH = 400000, LOW = 100000;   // characters not yet drawn: pause / resume the shell

let _pty = null;
function loadPty() {
  if (_pty) return _pty;
  const packed = path.join(process.resourcesPath || '', 'node-pty');
  _pty = require(fs.existsSync(packed) ? packed : path.join(__dirname, '../../vendor/node-pty'));
  return _pty;
}

// The user's own environment, without what Electron and the AppImage launcher added:
// a program started from here must not load Amelie's libraries.
function shellEnv() {
  const env = { ...process.env };
  const app = env.APPDIR;
  if (app) {
    for (const k of Object.keys(env)) {
      if (k === 'APPDIR' || !String(env[k]).includes(app)) continue;
      const kept = String(env[k]).split(':').filter(p => p && !p.startsWith(app));
      if (kept.length) env[k] = kept.join(':'); else delete env[k];
    }
  }
  for (const k of Object.keys(env)) if (/^(ELECTRON_|AMELIE_TEST|APPDIR$|APPIMAGE$|ARGV0$|OWD$|CHROME_DESKTOP$|NODE_ENV$|NODE_OPTIONS$)/.test(k)) delete env[k];
  if (env.GTK_IM_MODULE === 'gtk-im-context-simple') delete env.GTK_IM_MODULE;   // set by main.js for Amelie alone
  env.TERM = 'xterm-256color'; env.COLORTERM = 'truecolor'; env.TERM_PROGRAM = 'Amelie';
  return env;
}

function userShell() {
  let sh = '';
  try { sh = os.userInfo().shell || ''; } catch (_) {}
  for (const s of [sh, process.env.SHELL, '/bin/bash', '/bin/sh']) {
    if (!s || /\/(nologin|false)$/.test(s)) continue;
    try { fs.accessSync(s, fs.constants.X_OK); return s; } catch (_) {}
  }
  return '/bin/sh';
}

/** getWindow() → main window; resolveDir(rel) → absolute folder inside the vault, or throws. */
function setupTerminal({ getWindow, resolveDir }) {
  const terms = new Map();   // id → { p, pending }
  let nextId = 1;

  const allowed = (e) => {
    const f = e.senderFrame, w = getWindow();
    return !!(f && w && !w.isDestroyed() && f.parent && f.parent === w.webContents.mainFrame
      && f.origin === ORIGIN
      && String(f.url).split(/[?#]/)[0] === PAGE_URL);
  };
  const kill = (id) => {
    const t = terms.get(id); if (!t) return;
    terms.delete(id);
    try { t.p.resume(); } catch (_) {}
    try { t.p.kill('SIGHUP'); } catch (_) {}
  };
  const killAll = () => { for (const id of [...terms.keys()]) kill(id); };
  const size = (n, d, max) => { n = Math.floor(Number(n)); return n >= 1 ? Math.min(n, max) : d; };

  ipcMain.handle('term:open', (e, o) => {
    if (!allowed(e)) return { error: 'denied' };
    try {
      const cwd = resolveDir(String((o && o.path) || ''));
      const shell = userShell(), frame = e.senderFrame, id = nextId++;
      const p = loadPty().spawn(shell, [], { name: 'xterm-256color', cwd,
        // bash: the prompt keeps the last two folders (~/.../a/b), the panel is narrow. ~/.bashrc still wins.
        env: { PROMPT_DIRTRIM: '2', ...shellEnv() },
        cols: size(o && o.cols, 80, 1000), rows: size(o && o.rows, 24, 1000) });
      const t = { p, pending: 0, paused: false };
      terms.set(id, t);
      const send = (ch, ...a) => { try { frame.send(ch, id, ...a); } catch (_) { kill(id); } };
      p.onData(d => {
        if (!terms.has(id)) return;
        t.pending += d.length;
        if (!t.paused && t.pending > HIGH) { t.paused = true; p.pause(); }
        send('term:data', d);
      });
      p.onExit(() => { if (terms.delete(id)) send('term:exit'); });
      return { id, cwd, shell: path.basename(shell) };
    } catch (err) { console.error('[terminal]', err.message); return { error: err.message }; }
  });
  ipcMain.on('term:write', (e, id, data) => {
    const t = allowed(e) && terms.get(id);
    if (t && typeof data === 'string') t.p.write(data);
  });
  ipcMain.on('term:drawn', (e, id, n) => {
    const t = allowed(e) && terms.get(id); if (!t) return;
    t.pending = Math.max(0, t.pending - (Number(n) || 0));
    if (t.paused && t.pending < LOW) { t.paused = false; t.p.resume(); }
  });
  ipcMain.on('term:resize', (e, id, cols, rows) => {
    const t = allowed(e) && terms.get(id);
    if (t) try { t.p.resize(size(cols, 80, 1000), size(rows, 24, 1000)); } catch (_) {}
  });
  ipcMain.on('term:kill', (e, id) => { if (allowed(e)) kill(id); });
  ipcMain.on('term:copy', (e, text) => { if (allowed(e) && typeof text === 'string' && text) clipboard.writeText(text); });
  ipcMain.handle('term:paste', (e) => (allowed(e) ? clipboard.readText() : ''));

  return {
    killAll,
    // Its few files, by name, and nothing else on disk.
    serve(protocol) {
      protocol.handle('amelie-term', async (req) => {
        const u = new URL(req.url);
        if (u.host !== 'app' || !SERVED.test(u.pathname)) return new Response('', { status: 404 });
        try { return new Response(await fs.promises.readFile(path.join(RENDERER, u.pathname)), { headers: { 'content-type': TYPES[path.extname(u.pathname)] } }); }
        catch (_) { return new Response('', { status: 404 }); }
      });
    },
    isTerminalUrl: (u) => String(u || '').split(/[?#]/)[0] === PAGE_URL,
    // No shell outlives the page that shows it.
    watch(win) {
      win.on('closed', killAll);
      win.webContents.on('render-process-gone', killAll);
      win.webContents.on('did-navigate', killAll);
    },
  };
}

module.exports = { setupTerminal, shellEnv };
