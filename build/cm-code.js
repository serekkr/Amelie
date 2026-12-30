// The editor for code files: a plain CodeMirror, apart from the one for notes, so none of the
// note rules (tables, fences, markdown paste, links) ever touch a script.
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine, highlightActiveLineGutter } from '@codemirror/view';
import { EditorState, EditorSelection } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentMore, indentLess } from '@codemirror/commands';
import { StreamLanguage, syntaxHighlighting, indentUnit, bracketMatching } from '@codemirror/language';
import { search, searchKeymap, openSearchPanel, closeSearchPanel, setSearchQuery, getSearchQuery, SearchQuery, findNext, findPrevious } from '@codemirror/search';
import { tagHighlighter, tags as t } from '@lezer/highlight';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { python } from '@codemirror/legacy-modes/mode/python';
import { javascript, json, typescript } from '@codemirror/legacy-modes/mode/javascript';
import { standardSQL } from '@codemirror/legacy-modes/mode/sql';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { xml, html } from '@codemirror/legacy-modes/mode/xml';
import { css, sCSS, less } from '@codemirror/legacy-modes/mode/css';
import { c, cpp, java, csharp, kotlin } from '@codemirror/legacy-modes/mode/clike';
import { go } from '@codemirror/legacy-modes/mode/go';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { perl } from '@codemirror/legacy-modes/mode/perl';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { r } from '@codemirror/legacy-modes/mode/r';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { diff } from '@codemirror/legacy-modes/mode/diff';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { cmake } from '@codemirror/legacy-modes/mode/cmake';

const MODES = [
  [python, 'py pyw'], [shell, 'sh bash zsh fish env mk makefile'], [javascript, 'js mjs cjs jsx'], [typescript, 'ts tsx'], [json, 'json jsonc'],
  [standardSQL, 'sql'], [yaml, 'yaml yml'], [toml, 'toml'], [properties, 'ini conf cfg cnf properties service timer desktop'],
  [html, 'html htm vue'], [xml, 'xml'], [css, 'css'], [sCSS, 'scss'], [less, 'less'], [c, 'c h'], [cpp, 'cc cpp hpp cxx'], [java, 'java gradle'],
  [csharp, 'cs'], [kotlin, 'kt'], [go, 'go'], [rust, 'rs'], [ruby, 'rb gemfile vagrantfile'], [perl, 'pl pm'], [lua, 'lua'], [r, 'r'], [swift, 'swift'],
  [powerShell, 'ps1 psm1'], [diff, 'diff patch'], [dockerFile, 'dockerfile containerfile'], [cmake, 'cmake'],
];
const BY_EXT = new Map(MODES.flatMap(([m, names]) => names.split(' ').map(n => [n, m])));
const extOf = (name) => { const n = String(name).toLowerCase(), i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1) : n; };

// The same colours as the code blocks of the notes (--hl-* in style.css).
const colours = tagHighlighter([
  { tag: t.comment, class: 'cm-hl-comment' }, { tag: t.keyword, class: 'cm-hl-keyword' }, { tag: t.tagName, class: 'cm-hl-keyword' },
  { tag: [t.string, t.special(t.string), t.regexp], class: 'cm-hl-string' }, { tag: t.number, class: 'cm-hl-number' },
  { tag: [t.atom, t.bool, t.null], class: 'cm-hl-atom' }, { tag: [t.definition(t.variableName), t.modifier], class: 'cm-hl-def' },
  { tag: t.standard(t.variableName), class: 'cm-hl-builtin' }, { tag: [t.meta, t.processingInstruction], class: 'cm-hl-meta' },
  { tag: [t.propertyName, t.attributeName], class: 'cm-hl-property' }, { tag: t.typeName, class: 'cm-hl-type' },
  { tag: t.special(t.variableName), class: 'cm-hl-var2' }, { tag: t.inserted, class: 'cm-hl-string' }, { tag: t.deleted, class: 'cm-hl-atom' },
]);

// What the file indents with already; else what its language expects.
function unitOf(text, name) {
  const m = text.slice(0, 20000).match(/^(\t| {2,8})(?=\S)/m);
  if (m) return m[1];
  const e = extOf(name);
  return /^(go|mk|makefile)$/.test(e) ? '\t' : /^(js|mjs|cjs|jsx|ts|tsx|json|jsonc|ya?ml|html?|css|scss|less|xml|vue|rb)$/.test(e) ? '  ' : '    ';
}
const tabKey = {
  key: 'Tab', shift: indentLess,
  run(view) {
    const { state } = view;
    if (state.selection.ranges.some(x => !x.empty)) return indentMore(view);
    const unit = state.facet(indentUnit);
    view.dispatch(state.changeByRange(x => {
      const line = state.doc.lineAt(x.head), n = unit === '\t' ? 1 : unit.length - ((x.head - line.from) % unit.length);
      const insert = unit === '\t' ? '\t' : ' '.repeat(n);
      return { changes: { from: x.head, insert }, range: EditorSelection.cursor(x.head + insert.length) };
    }), { userEvent: 'input', scrollIntoView: true });
    return true;
  },
};

export function createCodeEditor(parent, { onEdit, onState, labels }) {
  const panel = (view) => {
    const dom = document.createElement('div'); dom.className = 'code-search';
    const input = document.createElement('input'); input.type = 'text'; input.spellcheck = false; input.setAttribute('main-field', 'true');
    const btn = (text, title, run) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title; b.addEventListener('click', () => { run(view); }); return b; };
    const L = labels();
    input.placeholder = L.find; input.value = getSearchQuery(view.state).search;
    input.addEventListener('input', () => { view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: input.value, literal: true })) }); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); (e.shiftKey ? findPrevious : findNext)(view); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSearchPanel(view); view.focus(); }
    });
    dom.append(input, btn('↑', L.prev, findPrevious), btn('↓', L.next, findNext), btn('✕', '', (v) => { closeSearchPanel(v); v.focus(); }));
    return { dom, top: true, mount: () => input.select() };
  };
  // A new state for a text: its own undo history, so Ctrl+Z never crosses files.
  const makeState = (text, name, { readOnly = false, anchor = 0 } = {}) => {
    // Line endings stay as they are: all \r\n → that is the separator; anything else splits on
    // \n and a stray \r stays in its line.
    const n = (text.match(/\n/g) || []).length, crlf = (text.match(/\r\n/g) || []).length;
    const sep = crlf && crlf === n && !/\r(?!\n)/.test(text) ? '\r\n' : '\n';
    const mode = BY_EXT.get(extOf(name)), unit = unitOf(text, name);
    let state = EditorState.create({ doc: text, extensions: [
      EditorState.lineSeparator.of(sep),
      EditorView.clipboardInputFilter.of((s) => s.replace(/\r\n?|\n/g, sep)),
      EditorState.readOnly.of(readOnly),
      lineNumbers(), history(), drawSelection(), highlightActiveLine(), highlightActiveLineGutter(), bracketMatching(),
      indentUnit.of(unit), EditorState.tabSize.of(unit === '\t' ? 4 : unit.length),
      mode ? StreamLanguage.define(mode) : [], syntaxHighlighting(colours),
      search({ top: true, createPanel: panel }),
      keymap.of([tabKey, ...searchKeymap.filter(k => k.key === 'F3' || k.key === 'Mod-g'), ...historyKeymap, ...defaultKeymap]),
      EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
      EditorView.updateListener.of((u) => { onState(u.state); if (u.docChanged) onEdit(); }),
    ] });
    if (anchor) state = state.update({ selection: { anchor: Math.min(anchor, state.doc.length) } }).state;
    return state;
  };
  const view = new EditorView({ parent, state: makeState('', '') });
  return { view, makeState, textOf: (state) => state.sliceDoc(), find: () => openSearchPanel(view) };
}
