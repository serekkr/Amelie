// The terminal panel's own page: an isolated frame under the notes (see src/main/terminal.js).
// The notes page can only ask, by message, to open a folder or to change colours.
(() => {
  const api = window.amelieTerminal;
  const { Terminal, FitAddon } = window.AmelieXterm;
  const $ = (id) => document.getElementById(id);
  const tabs = [];
  let active = null, look = null, labels = {};

  const DARK = { black: '#484f58', red: '#ff7b72', green: '#7ee787', yellow: '#e3b341', blue: '#79c0ff', magenta: '#d2a8ff', cyan: '#76e3ea', white: '#c9d1d9',
    brightBlack: '#8b949e', brightRed: '#ffa198', brightGreen: '#a5f3ae', brightYellow: '#f2cc60', brightBlue: '#a5d6ff', brightMagenta: '#e2c5ff', brightCyan: '#b3f0ff', brightWhite: '#ffffff' };
  const LIGHT = { black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#7d4e00', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
    brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#4b535d' };
  const theme = () => look ? { ...(look.light ? LIGHT : DARK), background: look.bg, foreground: look.fg, cursor: look.fg, cursorAccent: look.bg,
    selectionBackground: look.light ? '#0969da44' : '#79c0ff55' } : {};

  const toParent = (type) => window.parent.postMessage({ amelieTerminal: type }, '*');
  const fit = (t) => { if (t && !t.el.hidden && t.el.clientWidth > 20 && t.el.clientHeight > 20) t.fit.fit(); };
  function show(t) {
    active = t;
    for (const x of tabs) { x.el.hidden = x !== t; x.tab.classList.toggle('active', x === t); }
    if (t) { fit(t); t.term.focus(); t.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  function close(t) {
    const i = tabs.indexOf(t); if (i < 0) return;
    tabs.splice(i, 1);
    if (t.id) api.kill(t.id);
    t.term.dispose(); t.el.remove(); t.tab.remove();
    if (!tabs.length) { active = null; toParent('empty'); }
    else if (active === t) show(tabs[Math.min(i, tabs.length - 1)]);
  }
  const paste = async (t) => { const s = await api.paste(); if (s) t.term.paste(s); };

  async function open(path) {
    const el = document.createElement('div'); el.className = 'term'; $('terms').append(el);
    const tab = document.createElement('div'); tab.className = 'tab';
    const name = document.createElement('span'); name.textContent = '…';
    const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.title = labels.close || '';
    tab.append(name, x); $('tabs').append(tab);
    const term = new Terminal({ fontFamily: "'JetBrains Mono', 'DejaVu Sans Mono', 'Liberation Mono', monospace", fontSize: 14, scrollback: 5000, cursorBlink: true, theme: theme(),
      linkHandler: { activate() {} } });   // links in the output are text: nothing opens by itself
    const t = { id: 0, el, tab, term, fit: new FitAddon() };
    tabs.push(t);
    term.loadAddon(t.fit); term.open(el);
    term.attachCustomKeyEventHandler((e) => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || !['KeyC', 'KeyV'].includes(e.code)) return true;
      e.preventDefault();
      if (e.type === 'keydown') { if (e.code === 'KeyV') paste(t); else api.copy(term.getSelection()); }
      return false;
    });
    tab.addEventListener('mousedown', (e) => { if (e.target !== x) { e.preventDefault(); show(t); } });
    x.addEventListener('click', () => close(t));
    show(t);
    const r = await api.open({ path, cols: term.cols, rows: term.rows });
    if (!tabs.includes(t)) { if (r.id) api.kill(r.id); return; }   // closed while starting
    if (r.error) { name.textContent = '!'; term.write(String(r.error).replace(/[\x00-\x1f\x7f]/g, ' ')); return; }
    t.id = r.id;
    name.textContent = r.cwd.split('/').pop() || '/'; tab.title = r.cwd;
    term.onData((d) => api.write(t.id, d));
    term.onResize((s) => api.resize(t.id, s.cols, s.rows));
    api.resize(t.id, term.cols, term.rows);
    for (const d of early.get(t.id) || []) draw(t, d);
    early.delete(t.id);
    if (ended.delete(t.id)) close(t);
  }
  // The shell can speak before open() has answered: keep what it said.
  const early = new Map(), ended = new Set();
  const draw = (t, d) => t.term.write(d, () => api.drawn(t.id, d.length));
  api.onData((id, d) => {
    const t = tabs.find(x => x.id === id);
    if (t) draw(t, d); else early.set(id, [...(early.get(id) || []), d]);
  });
  api.onExit((id) => { const t = tabs.find(x => x.id === id); if (t) { t.id = 0; close(t); } else ended.add(id); });

  $('close-all').addEventListener('click', () => { for (const t of [...tabs]) close(t); });
  new ResizeObserver(() => fit(active)).observe($('terms'));
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || !e.data) return;
    const m = e.data;
    if (m.look) {
      look = m.look; labels = m.labels || {};
      const s = document.documentElement.style;
      for (const [k, v] of Object.entries({ '--bg': look.bg, '--fg': look.fg, '--bar': look.bar, '--accent': look.accent })) s.setProperty(k, v);
      $('close-all').title = labels.closeAll || '';
      for (const t of tabs) t.term.options.theme = theme();
    }
    if (typeof m.open === 'string') open(m.open);
  });
  document.fonts.load("14px 'JetBrains Mono'").catch(() => {}).finally(() => toParent('ready'));
})();
