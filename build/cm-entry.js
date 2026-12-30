// Amelie ↔ CodeMirror 6 bridge. Bundled to src/renderer/vendor/cm.bundle.js
// (see `npm run build:cm`). Exposes a small, textarea-like API on window.AmelieCM
// so app.js can drive CodeMirror without importing ESM modules directly.
import { EditorView, keymap, lineNumbers, gutter, GutterMarker, drawSelection, highlightActiveLine, Decoration, ViewPlugin } from '@codemirror/view';
import { EditorState, Compartment, Transaction, RangeSetBuilder, StateField, StateEffect } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, undo, redo, indentWithTab, indentMore, indentLess, deleteCharBackward, deleteCharForward, insertNewline } from '@codemirror/commands';

// Tab INSERTS a tab at the caret, where the user put it, instead of indenting the whole
// line. CM's stock `indentWithTab` runs `indentMore`, which adds indentation at the LINE
// START regardless of caret position — so typing at the end of a line and pressing Tab
// pushed a tab to the FRONT of the line ("demo@example.com<Tab>" → tab davanti alla riga,
// serekkr 17/11/2026). A MULTI-LINE selection still indents (the genuinely useful case);
// a caret, or a selection within one line, gets a literal tab where it sits. Shift-Tab
// keeps dedent.
const insertTabOrIndent = {
  key: 'Tab',
  run: (view) => {
    const { state } = view;
    const multiLine = state.selection.ranges.some(r =>
      r.from !== r.to && state.doc.lineAt(r.from).number !== state.doc.lineAt(r.to).number);
    if (multiLine) return indentMore(view);
    view.dispatch(state.update(state.replaceSelection('\t'), { scrollIntoView: true, userEvent: 'input' }));
    return true;
  },
  shift: indentLess,
};
import { StringStream } from '@codemirror/language';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { python } from '@codemirror/legacy-modes/mode/python';
import { javascript, json, typescript } from '@codemirror/legacy-modes/mode/javascript';
import { sql } from '@codemirror/legacy-modes/mode/sql';

// NOTE: the markdown language / whole-doc syntax highlighting is deliberately NOT used
// — that Lezer parser was the sole O(doc)-per-keystroke cost, and outside code blocks
// the source stays PLAIN (formatting is seen only in view/preview mode). INSIDE fenced
// code blocks we DO colour the code, but with cheap per-LINE stream tokenizers
// (@codemirror/legacy-modes) driven manually over ONLY the visible code lines — so the
// cost is O(viewport), never O(doc). Language is chosen by the fence's tag (```bash …).

// Enter starts the next line at COLUMN 0 — in prose, which is what this editor mostly
// holds. defaultKeymap binds Enter to insertNewlineAndIndent, a code-editor default:
// with no language configured (the markdown parser is deliberately absent, see the note
// at the top) it has no indent service to ask, so it falls back to copying the current
// line's leading whitespace. Type "  vvvvv", press Enter, and the caret lands under the
// v's instead of at the margin — reported 2026-09-20 against a note that had grown a
// staircase of inherited spaces nobody typed.
//
// INSIDE a fenced code block it used to stand aside and let the default indent-copying
// run, on the theory that "there the indentation is the point". Taken out on 2026-10-16:
// serekkr pressed Enter after a wrapped shell flag and the next command started indented
// under it. Measured on the real bundle before changing anything: in prose, in a list and
// after an UNCLOSED fence the new line already landed at column 0; only inside a CLOSED
// fence did it inherit the current line's leading spaces — 1 space in, 1 space out; 2 in,
// 2 out. That is exactly the "uno o due spazi" he reported.
// So Enter is now column 0 everywhere, with no exception. The cost, accepted knowingly:
// writing genuinely indented code in a note (YAML, Python) means re-indenting each line
// by hand. Notes here hold commands far more often than indented source.
// Sits AFTER fenceEnter in the keymap, so opening a block still auto-closes it.
const plainEnter = {
  key: 'Enter',
  run(view) {
    return insertNewline(view);
  },
};

// ── Code-block grey masks (virtualized: only visible lines decorated) ──────────
const cbLine  = Decoration.line({ class: 'cm-codeblock' });
const cbFirst = Decoration.line({ class: 'cm-codeblock cm-cb-first' });
const cbLast  = Decoration.line({ class: 'cm-codeblock cm-cb-last' });

// Detect ``` / ~~~ fenced blocks by a simple LINE SCAN (same rule as Amelie's
// legacy editor) — NOT the markdown syntax tree, whose semantic parse greys the
// wrong regions when fences are indented inside lists. Whole-doc scan is O(lines)
// of cheap regex (no DOM/layout), recomputed only when the doc changes.
const FENCE_RE = /^\s*(```|~~~)/;
// Collect the line-START positions of every fence line whose line intersects
// [fromPos, toPos]. We track POSITIONS (not line numbers) so the list can be mapped
// through document changes incrementally — line numbers shift when lines are
// inserted/deleted above, positions map cleanly via ChangeSet.mapPos.
// ─── Line numbers that count VISUAL rows ─────────────────────────────────────
// CodeMirror's own lineNumbers() numbers LOGICAL lines: a paragraph that wraps over
// four rows shows its number on the first and leaves the other three blank. The user
// asked for what you see to be numbered — every row on screen gets the next number.
//
// The consequence, stated because it is real: these numbers describe the SCREEN, not
// the file. Widen the window and a paragraph that took four rows takes three, and every
// number below it changes.
//
// How: a gutter marker per logical line whose DOM is a COLUMN of numbers, one per row
// the line occupies. Both the row count and the starting number come from CodeMirror's
// own height map (block.height and block.top over the height of one row), so wrapping,
// scrolling and font changes are accounted for without measuring text here.
class VisualLineNumbers extends GutterMarker {
  constructor(first, rows, factor) { super(); this.first = first; this.rows = rows; this.factor = factor; }
  eq(other) { return other.first === this.first && other.rows === this.rows && other.factor === this.factor; }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-vlnums';
    for (let i = 0; i < this.rows; i++) {
      const d = document.createElement('div');
      d.textContent = String(this.first + i);
      // A heading's rows are taller: so are the rows of its numbers, or the number sits high
      // beside it and a second one lands between the two lines.
      if (this.factor !== 1) d.style.lineHeight = `calc(var(--editor-line-height) * ${this.factor})`;
      wrap.appendChild(d);
    }
    return wrap;
  }
}

// The running row number for each line ON SCREEN, counted cumulatively. Deriving it
// from block.top / rowHeight alone drifts: a code block carries a little padding above
// and below (see .cm-cb-first/.cm-cb-last), a fraction of a row each, and after a few of
// them the rounding slips by one — measured, a number was skipped in the middle of a
// long note. Counting rows one line after the next inside the viewport cannot skip;
// only the FIRST number is derived from the position, so any drift becomes a constant
// offset instead of a hole in the middle of the screen.
// A heading line is TALLER than a normal line because of its font-size (view-mode
// sizes, mirrored in edit mode), NOT because it soft-wrapped. So its block.height is
// ~1.9×/1.45×/1.15× the base line height; dividing by the BASE height would count it
// as 2 visual rows and print a doubled / skipped number in the gutter (serekkr,
// 29/10/2026). Divide by the line's OWN row height instead, so a non-wrapped heading
// is 1 row and a wrapped one still counts its wraps. A `#` inside a code block is a comment:
// not enlarged (headingSizePlugin skips it too), so a wrapped one counts every row.
function _headingRowFactor(view, block) {
  const line = view.state.doc.lineAt(block.from);
  const m = /^(#{1,6})(?:\s|$)/.exec(line.text);
  if (!m || _inFence(view.state.field(fenceField), line.from)) return 1;
  const l = m[1].length;
  return l === 1 ? 1.9 : l === 2 ? 1.45 : l === 3 ? 1.15 : 1;
}
const _visualRows = (block, lh, factor) => Math.max(1, Math.round(block.height / (lh * factor)));
// One plain row, from the stylesheet. Not view.defaultLineHeight: CodeMirror takes that from
// the first short line it finds on screen, and in a note that opens with a title that is the
// TITLE — 1.9 rows — so a paragraph over five rows got three numbers (17/12/2026).
function _rowHeight(view) {
  const h = parseFloat(getComputedStyle(view.contentDOM).lineHeight);
  return h > 0 ? h : (view.defaultLineHeight || 1);
}
const visualRowNumbers = ViewPlugin.fromClass(class {
  constructor(view) { this.first = new Map(); this.lh = _rowHeight(view); this.compute(view); }
  update(u) {
    if (!u.docChanged && u.geometryChanged) this.lh = _rowHeight(u.view);   // not at every key
    if (u.docChanged || u.viewportChanged || u.geometryChanged) this.compute(u.view);
  }
  compute(view) {
    const lh = this.lh;
    const blocks = view.viewportLineBlocks;
    const map = new Map();
    let n = blocks.length ? Math.round(blocks[0].top / lh) + 1 : 1;
    for (const b of blocks) {
      map.set(b.from, n);
      n += _visualRows(b, lh, _headingRowFactor(view, b));
    }
    this.first = map;
  }
});

function visualLineNumbers() {
  return [visualRowNumbers, gutter({
    class: 'cm-lineNumbers cm-vlnums-gutter',
    lineMarker(view, block) {
      const plugin = view.plugin(visualRowNumbers);
      const lh = plugin?.lh || view.defaultLineHeight || 1;
      const factor = _headingRowFactor(view, block);
      const rows = _visualRows(block, lh, factor);
      const first = plugin?.first.get(block.from) ?? (Math.round(block.top / lh) + 1);
      return new VisualLineNumbers(first, rows, factor);
    },
    // Recomputed when the geometry moves, not only when the text changes: a window
    // resize rewraps everything and therefore renumbers everything.
    lineMarkerChange: (u) => u.docChanged || u.viewportChanged || u.geometryChanged,
  })];
}

function scanFencePositions(doc, fromPos, toPos) {
  const first = doc.lineAt(fromPos).number, last = doc.lineAt(toPos).number, out = [];
  for (let ln = first; ln <= last; ln++) { const l = doc.line(ln); if (FENCE_RE.test(l.text)) out.push(l.from); }
  return out;
}
// Full-document fence scan — used ONLY for the initial build (O(lines), once).
function scanFences(view) { return scanFencePositions(view.state.doc, 0, view.state.doc.length); }
// Incrementally update the sorted fence-position list after a doc change: keep every
// fence OUTSIDE the edited ranges (shifted to new coords via mapPos), and re-scan only
// the lines the edit actually touched. This is O(fences + changed lines) per keystroke
// instead of O(whole doc) — the old whole-doc rescan made typing on multi-MB notes
// scale linearly with size (v1.0.986 QA: ~200ms/keystroke at 2MB). Correctness is
// identical: the mask decorations still derive from the exact same fence set.
function updateFencePositions(oldPos, changes, newDoc) {
  const changedOld = [], rescanned = [];
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    changedOld.push([fromA, toA]);
    for (const p of scanFencePositions(newDoc, newDoc.lineAt(fromB).from, newDoc.lineAt(toB).to)) rescanned.push(p);
  });
  const out = [];
  for (const p of oldPos) {
    let touched = false;
    for (const r of changedOld) { if (p >= r[0] && p <= r[1]) { touched = true; break; } }
    if (!touched) out.push(changes.mapPos(p, -1));   // outside the edit → just shift
  }
  for (const p of rescanned) out.push(p);
  out.sort((a, b) => a - b);
  const dedup = [];                                   // a boundary fence can appear in both sets
  for (let i = 0; i < out.length; i++) { if (i === 0 || out[i] !== out[i - 1]) dedup.push(out[i]); }
  return dedup;
}
// Build the grey-mask decorations by pairing consecutive fences TOP-DOWN:
// (F1,F2), (F3,F4), … — exactly how CommonMark closes fenced blocks (the first
// ``` after an opener closes it, whatever sits between). An ODD number of fences
// means the LAST one opens a block still left open; the `i + 1 < list.length`
// loop below leaves it UNPAIRED, so an unclosed block simply masks nothing until
// it is closed. This pairing is CARET-INDEPENDENT on purpose: an earlier version
// dropped "the fence nearest the caret" when odd, which made the grey mask LEAP
// between blocks every time you merely clicked into a note that had an unclosed
// ``` (serekkr, 22/11/2026 — the mask landed on the "### 2" heading between two
// blocks and moved on each click). The only cost of dropping that heuristic is
// that typing a NEW opening ``` ABOVE an existing block briefly greys the gap
// until you close it — rare and transient, unlike the jump it replaces.
function buildDeco(view, fencePositions) {
  const doc = view.state.doc;
  const builder = new RangeSetBuilder();
  // fencePositions is a sorted list of line-start positions → line numbers (cheap:
  // O(fences · log lines), fences are few even in code-heavy notes).
  const list = fencePositions.map((p) => doc.lineAt(p).number);
  for (let i = 0; i + 1 < list.length; i += 2) {
    const s = list[i], e = list[i + 1];
    for (let k = s; k <= e; k++) {
      const l = doc.line(k);
      builder.add(l.from, l.from, k === s ? cbFirst : k === e ? cbLast : cbLine);
    }
  }
  return builder.finish();
}

// Fenced code is never dedented or de-tabbed, not on load and not on paste.
// `dedentCodeBlocks` used to shift every fence to column 0 and turn leading tabs into
// two spaces — on EVERY note loaded into the editor (create + setValue) as well as on
// paste — so it only looked cosmetic: the next save wrote the shifted text to disk. On
// the user's imported vault (2026-09-23) that was 53 notes whose code sat under
// a list item, and tab-indented config/Makefile lines that would have lost their tabs.
// The editor now holds the file's bytes; how an indented block LOOKS is the decoration's
// business (codeBlockPlugin), never the text's. See paste-fidelity.cdp.mjs and
// real-vault-soak.cdp.mjs.

// ── Smart paste: convert clipboard HTML → Markdown ────────────────────────────
// Sources that render markdown (reading-mode editors, web pages, GitHub rendered)
// put FLATTENED text in text/plain (newlines lost) but structured HTML in text/html.
// When the plain text looks flattened, we rebuild real markdown from the HTML.
function inlineNode(c) {
  if (c.nodeType === 3) return c.textContent.replace(/\s+/g, ' ');
  if (c.nodeType !== 1) return '';
  const tag = c.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (tag === 'strong' || tag === 'b') return '**' + mdInline(c).trim() + '**';
  if (tag === 'em' || tag === 'i') return '*' + mdInline(c).trim() + '*';
  if (tag === 'code') return '`' + c.textContent + '`';
  if (tag === 'a') { const h = c.getAttribute('href') || ''; const t = mdInline(c).trim(); return h ? '[' + t + '](' + h + ')' : t; }
  if (tag === 'del' || tag === 's') return '~~' + mdInline(c).trim() + '~~';
  return mdInline(c);
}
function mdInline(node) {
  let out = '';
  node.childNodes.forEach((c) => { out += inlineNode(c); });
  return out;
}
function mdBlocks(node, indent) {
  indent = indent || '';
  const parts = [];
  node.childNodes.forEach((c) => {
    if (c.nodeType === 3) { const t = c.textContent.replace(/\s+/g, ' ').trim(); if (t) parts.push(indent + t); return; }
    if (c.nodeType !== 1) return;
    const tag = c.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) parts.push(indent + '#'.repeat(+tag[1]) + ' ' + mdInline(c).trim());
    else if (tag === 'p') parts.push(indent + mdInline(c).trim());
    else if (tag === 'br') { /* handled inline */ }
    else if (tag === 'hr') parts.push(indent + '---');
    else if (tag === 'blockquote') parts.push(mdBlocks(c, indent + '> '));
    else if (tag === 'pre') {
      const code = c.textContent.replace(/\n$/, '');
      parts.push(indent + '```\n' + code.split('\n').map((l) => indent + l).join('\n') + '\n' + indent + '```');
    }
    else if (tag === 'ul' || tag === 'ol') {
      const items = [];
      let n = 1;
      c.childNodes.forEach((li) => {
        if (li.nodeType === 1 && li.tagName.toLowerCase() === 'li') {
          const marker = tag === 'ol' ? (n++ + '. ') : '- ';
          // Split the li into its inline part (rendered as ONE inline run so bold/
          // links/code survive) and any nested lists (indented under it).
          const nested = [];
          let inline = '';
          li.childNodes.forEach((x) => {
            if (x.nodeType === 1 && /^(ul|ol)$/.test(x.tagName.toLowerCase())) nested.push(mdBlocks(x, indent + '  '));
            else inline += inlineNode(x);   // no cloneNode → no O(n²) on big lists
          });
          items.push(indent + marker + inline.trim());
          nested.forEach((nx) => items.push(nx));
        }
      });
      if (items.length) parts.push(items.join('\n'));   // list rows are consecutive, not double-spaced
    }
    else if (tag === 'table') {
      const rows = [];
      c.querySelectorAll('tr').forEach((tr) => {
        const cells = [];
        // Escape the escape char (\) BEFORE the pipe, so content like "a\|b"
        // can't leak an un-escaped pipe that breaks the table column.
        tr.querySelectorAll('th,td').forEach((td) => cells.push(mdInline(td).trim().replace(/\\/g, '\\\\').replace(/\|/g, '\\|')));
        rows.push('| ' + cells.join(' | ') + ' |');
      });
      if (rows.length) {
        const ncol = (rows[0].match(/\|/g) || []).length - 1;
        rows.splice(1, 0, '| ' + Array(ncol).fill('---').join(' | ') + ' |');
        parts.push(indent + rows.join('\n' + indent));
      }
    }
    else parts.push(mdBlocks(c, indent));
  });
  return parts.filter((p) => p !== '').join('\n\n');
}
function htmlToMarkdown(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return mdBlocks(doc.body, '').replace(/\n{3,}/g, '\n\n').trim();
}
// Heuristic: is the plain text "flattened" relative to the HTML's block structure?
function looksFlattened(text, html) {
  const nl = (text.match(/\n/g) || []).length;
  const blocks = (html.match(/<(p|li|tr|h[1-6]|pre|blockquote|div)[\s>]/gi) || []).length;
  return blocks >= 3 && nl < blocks * 0.5;
}

// Intercept paste: prefer rebuilding markdown from HTML when the plain text is
// flattened; otherwise the browser pastes the plain text exactly as it is.
const pasteNormalize = EditorView.domEventHandlers({
  paste(event, view) {
    const cd = event.clipboardData;
    if (!cd) return false;
    const text = cd.getData('text/plain') || '';
    const html = cd.getData('text/html') || '';
    // Keep the plain text even when this handler declines and lets the browser paste: if
    // that native paste comes back as a mis-read and the firewall refuses it, this is the
    // only copy left to put back. Capped so a giant clipboard is not held onto.
    _lastClipboardText = text.length <= 2000000 ? text : '';
    let insert = null;
    // Rebuild markdown from the structured HTML when the plain text is flattened.
    // Cap is generous (4 MB): the walk is O(n) since the cloneNode O(n²) was removed,
    // so even a big rendered doc converts in ~100-200ms. The OLD 80KB cap made any
    // note over a few hundred lines fall back to the FLATTENED text/plain (newlines
    // lost → the whole paste collapsed onto a few mega-long lines).
    if (html && html.length < 4000000 && looksFlattened(text, html)) {
      try { const md = htmlToMarkdown(html); if (md) insert = md; } catch (_) {}
    }
    if (insert == null) return false;   // plain text: pasted natively, byte for byte
    event.preventDefault();
    const _t0 = performance.now();
    const spec = view.state.replaceSelection(insert);
    view.dispatch({ ...spec, annotations: Transaction.userEvent.of('input.paste'), scrollIntoView: true });
    try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('PASTE handler ' + Math.round(performance.now() - _t0) + 'ms insertLen=' + insert.length + ' htmlLen=' + html.length + ' path=' + (html && html.length < 4000000 && looksFlattened(text, html) ? 'html' : 'text')); } catch (_) {}
    return true;
  },
});

// Enter on the empty line of an ALREADY EMPTY block does nothing. Typing the third
// backtick closes the fence at once and leaves the caret on the empty middle line, so
// the Enter a person presses next out of habit — not knowing the room is already made
// — pushed their text down and every hand-made block opened with a blank line
// (serekkr, 12/10/2026). Narrow on purpose: the line must be empty AND sit between the
// opening fence and its closer with nothing else in the block. Anywhere else, Enter is
// Enter. (A block that must START with a blank line: type the text first, then make
// room above it.)
const fenceEnterNoop = {
  key: 'Enter',
  run(view) {
    const { state } = view;
    const sel = state.selection.main;
    if (!sel.empty) return false;
    const line = state.doc.lineAt(sel.head);
    if (!/^\s*$/.test(line.text)) return false;              // the caret's line must be empty
    if (line.number === 1 || line.number === state.doc.lines) return false;
    const above = state.doc.line(line.number - 1).text;
    const below = state.doc.line(line.number + 1).text;
    if (!FENCE_RE.test(above) || !FENCE_RE.test(below)) return false;
    // `above` must be an OPENING fence: an even number of fences before it. Without
    // this, the empty line between one block's closer and the next block's opener
    // would swallow Enter too.
    let fencesBefore = 0;
    for (let ln = 1; ln < line.number - 1; ln++) if (FENCE_RE.test(state.doc.line(ln).text)) fencesBefore++;
    if (fencesBefore % 2 !== 0) return false;
    return true;                                             // the room is already there
  },
};

// Enter at the end of a lone OPENING fence (``` / ~~~) with no closer below
// auto-inserts the matching closing fence and drops the caret on the empty
// middle line — same as Amelie's legacy editor (handleFenceEnterIndent), so a
// code block forms "by itself" and its grey mask appears without typing 2 fences.
const fenceEnter = {
  key: 'Enter',
  run(view) {
    const { state } = view;
    const sel = state.selection.main;
    if (!sel.empty) return false;
    const line = state.doc.lineAt(sel.head);
    if (sel.head !== line.to) return false;               // caret must be at line end
    const m = line.text.match(/^(\s*)(```|~~~)/);
    if (!m) return false;                                 // not a fence line
    // Only an OPENING fence (even number of fences before it). Without this,
    // Enter at the end of a CLOSING fence looks like "opening with no closer" and
    // wrongly appends another block.
    let fencesBefore = 0;
    for (let ln = 1; ln < line.number; ln++) if (FENCE_RE.test(state.doc.line(ln).text)) fencesBefore++;
    if (fencesBefore % 2 !== 0) return false;             // this is a CLOSING fence
    const below = state.doc.sliceString(line.to);
    if (/\n[ \t]*(```|~~~)/.test(below)) return false;    // a closer already exists below
    const indent = m[1], fence = m[2];
    const insert = '\n' + indent + '\n' + indent + fence;
    const midPos = line.to + 1 + indent.length;           // end of the empty middle line
    view.dispatch({
      changes: { from: line.to, insert },
      selection: { anchor: midPos },
      annotations: Transaction.userEvent.of('input'),
      scrollIntoView: true,
    });
    return true;
  },
};

// Auto-close a fence the moment you type the 3rd backtick (no Enter needed) —
// mirrors the legacy editor's `beforeinput` handler. Typing "`" right after "``"
// at the end of a line (and not already inside a block) replaces the "``" with a
// complete empty block and drops the caret on the middle line.
// Typing the 3rd backtick at the end of a lone "``" line auto-expands it to a full
// ```\n\n``` block with the caret on the empty middle line. Factored into a plain
// function so BOTH the normal inputHandler AND the big-doc beforeinput fix (which
// bypasses CM's input path) can trigger it. Returns true if it handled the fence.
function tryFenceAutoClose(view, from, to, text) {
  if (text !== '`') return false;
  const { state } = view;
  const line = state.doc.lineAt(from);
  if (to !== line.to) return false;                          // caret must be at line end
  const m = line.text.slice(0, from - line.from).match(/^(\s*)``$/);
  if (!m) return false;                                      // not exactly "<indent>``"
  let fencesBefore = 0;                                      // even ⇒ not inside a block
  for (let ln = 1; ln < line.number; ln++) if (FENCE_RE.test(state.doc.line(ln).text)) fencesBefore++;
  if (fencesBefore % 2 !== 0) return false;
  const indent = m[1];
  const fenceStart = line.from + indent.length;              // start of the "``"
  const block = indent + '```\n' + indent + '\n' + indent + '```';
  const midPos = fenceStart + 2 * indent.length + 4;         // end of the empty middle line
  view.dispatch({
    changes: { from: fenceStart, to: from, insert: block },
    selection: { anchor: midPos },
    annotations: Transaction.userEvent.of('input'),
    scrollIntoView: true,
  });
  return true;
}
const fenceAutoClose = EditorView.inputHandler.of((view, from, to, text) => tryFenceAutoClose(view, from, to, text));

// ── In-note search highlighting ───────────────────────────────────────────────
const setSearchQ = StateEffect.define();
const searchHit = Decoration.mark({ class: 'cm-search-hit' });
const searchCur = Decoration.mark({ class: 'cm-search-hit cm-search-current' });
function buildSearchDeco(state, q, current) {
  if (!q) return Decoration.none;
  const b = new RangeSetBuilder();
  const query = q.toLowerCase();
  const text = state.doc.toString().toLowerCase();
  let i = 0;
  while ((i = text.indexOf(query, i)) !== -1) {
    b.add(i, i + query.length, i === current ? searchCur : searchHit);
    i += query.length;
  }
  return b.finish();
}
const searchField = StateField.define({
  create() { return { q: '', current: -1, deco: Decoration.none }; },
  update(val, tr) {
    let q = val.q, current = val.current, set = false;
    for (const e of tr.effects) if (e.is(setSearchQ)) { q = e.value.q; current = e.value.current; set = true; }
    if (set || tr.docChanged) return { q, current, deco: buildSearchDeco(tr.state, q, current) };
    return val;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

// Sorted fence line-start positions, maintained INCREMENTALLY in a StateField so both
// the grey-mask plugin and the code-syntax highlighter read the same set (computed
// once per change, not twice). O(fences + changed lines) per keystroke.
const fenceField = StateField.define({
  create: (state) => scanFencePositions(state.doc, 0, state.doc.length),
  update: (value, tr) => (tr.docChanged ? updateFencePositions(value, tr.changes, tr.newDoc) : value),
});

const codeBlockPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = buildDeco(view, view.state.field(fenceField)); }
  update(u) {
    // Pairing is caret-INDEPENDENT (see buildDeco), so it only needs rebuilding when
    // the DOCUMENT changes — NOT on selection moves. Re-pairing on every caret move is
    // what made the mask jump when clicking a note with an unclosed fence.
    if (u.docChanged) {
      this.decorations = buildDeco(u.view, u.state.field(fenceField));
    }
  }
}, { decorations: (v) => v.decorations });

// ── Markdown tables: monospace + auto-align (edit mode) ───────────────────────
// Raw markdown tables look ragged in edit mode because the editor font is proportional
// and the pipes never line up (serekkr, 22/11/2026: "adesso è brutto così … come fosse
// una tabella vera"). Two parts: (1) a line decoration puts each table line in the
// monospace code font so columns CAN align; (2) when the caret LEAVES a table its cells
// are padded so the columns DO align — on leave, never mid-typing, so the caret is never
// reflowed out from under you.
const tableLineDeco = Decoration.line({ class: 'cm-mdtable' });
function _tableSplitRow(line) {
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}
function _isTableSep(line) {
  const cells = _tableSplitRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}
// The 1-based {from,to} line range of the table `ln` belongs to, or null. A table is a
// header line containing '|' whose NEXT line is a separator, then the run of following
// lines that still contain '|'.
function _tableBlockAt(doc, ln) {
  const n = doc.lines;
  const has = (k) => k >= 1 && k <= n && doc.line(k).text.includes('|');
  if (!has(ln)) return null;
  let top = ln;
  while (top > 1 && has(top - 1)) top--;
  if (top + 1 > n || !_isTableSep(doc.line(top + 1).text) || _isTableSep(doc.line(top).text)) return null;
  let bottom = top + 1;
  while (bottom + 1 <= n && has(bottom + 1)) bottom++;
  return (ln >= top && ln <= bottom) ? { from: top, to: bottom } : null;
}
function _alignParts(lines) {
  const rows = lines.map(_tableSplitRow);
  const sepIdx = 1;
  let ncol = Math.max(...rows.map((r) => r.length));
  // Drop TRAILING columns that carry no content — header empty AND every body cell empty
  // (the separator row is dashes by definition, so it does not count as content). Without
  // this, a phantom trailing column left behind by editing is padded back onto every row:
  // ncol = max() meant a single leftover cell or stray pipe resurrected the whole column,
  // so you could never delete it. A column keeps its place the moment ANY row — header or
  // body — has text in it, so a column with real content (even one stray 'aa') is never
  // lost (serekkr, 24/11/2026: butta la colonna in coda solo se del tutto vuota).
  while (ncol > 1) {
    const c = ncol - 1;
    let empty = true;
    for (let r = 0; r < rows.length; r++) {
      if (r === sepIdx) continue;
      if ((rows[r][c] || '').trim() !== '') { empty = false; break; }
    }
    if (!empty) break;
    ncol--;
  }
  // Truncate every row to the surviving column count (the cells dropped were all empty).
  for (let r = 0; r < rows.length; r++) if (rows[r].length > ncol) rows[r] = rows[r].slice(0, ncol);
  const sep = rows[sepIdx] || [];
  const aligns = [];
  for (let c = 0; c < ncol; c++) {
    const t = (sep[c] || '').trim();
    const l = t.startsWith(':'), r = t.endsWith(':');
    aligns[c] = (l && r) ? 'c' : r ? 'r' : l ? 'l' : '';
  }
  const widths = [];
  for (let c = 0; c < ncol; c++) {
    let w = Math.max(3, 1 + (aligns[c] === 'c' ? 2 : aligns[c] ? 1 : 0));
    for (let r = 0; r < rows.length; r++) {
      if (r === sepIdx) continue;
      const cell = rows[r][c] || '';
      if (cell.length > w) w = cell.length;
    }
    widths[c] = w;
  }
  const center = (s, w) => { const t = w - s.length, l = Math.floor(t / 2); return ' '.repeat(Math.max(0, l)) + s + ' '.repeat(Math.max(0, t - l)); };
  const out = rows.map((r, ri) => {
    const fields = [];
    for (let c = 0; c < ncol; c++) {
      const w = widths[c];
      if (ri === sepIdx) {
        const a = aligns[c];
        let body = a === 'c' ? ':' + '-'.repeat(Math.max(1, w - 2)) + ':'
                 : a === 'r' ? '-'.repeat(Math.max(1, w - 1)) + ':'
                 : a === 'l' ? ':' + '-'.repeat(Math.max(1, w - 1))
                 : '-'.repeat(w);
        fields.push(body.length < w ? body.padEnd(w, '-') : body.slice(0, w));
      } else {
        let cell = r[c] || '';
        const a = aligns[c];
        cell = a === 'r' ? cell.padStart(w) : a === 'c' ? center(cell, w) : cell.padEnd(w);
        fields.push(cell);
      }
    }
    return '| ' + fields.join(' | ') + ' |';
  });
  return { out, widths, aligns, cells: rows };
}
// Which field the caret is in on a table line, and its offset into that cell's TRIMMED
// text — so the caret can be put back in the same cell after the row is re-padded.
function _caretRCO(lineText, colInLine, ncol) {
  const pipes = [];
  for (let i = 0; i < lineText.length; i++) if (lineText[i] === '|' && (i === 0 || lineText[i - 1] !== '\\')) pipes.push(i);
  let C = -1;
  for (let j = 0; j + 1 < pipes.length; j++) if (colInLine > pipes[j] && colInLine <= pipes[j + 1]) { C = j; break; }
  if (C < 0) C = colInLine <= (pipes[0] ?? 0) ? 0 : Math.max(0, pipes.length - 2);
  if (C > ncol - 1) C = Math.max(0, ncol - 1);
  const rawStart = (pipes[C] ?? -1) + 1, rawEnd = pipes[C + 1] ?? lineText.length;
  const raw = lineText.slice(rawStart, rawEnd);
  const lead = raw.length - raw.trimStart().length;
  const trimmed = raw.trim();
  let O = colInLine - (rawStart + lead);
  O = Math.max(0, Math.min(O, trimmed.length));
  return { C, O };
}
// The column, in an aligned row line, where field C's content + offset O lands.
function _colInAligned(widths, aligns, cellLens, C, O) {
  let start = 2;
  for (let k = 0; k < C; k++) start += widths[k] + 3;
  const w = widths[C] || 3, len = cellLens[C] || 0, a = aligns[C];
  const pad = a === 'r' ? (w - len) : a === 'c' ? Math.floor((w - len) / 2) : 0;
  return start + Math.max(0, pad) + Math.min(O, len);
}
// Align EVERY markdown table in the document in one dispatch. Called when the editor
// enters edit mode, so a note opened with ragged tables (e.g. built by pasting into
// cells in reading mode) shows real columns straight away, without having to click into
// each table first. No-op for notes with no tables (nothing dispatched → not dirtied).
function _alignAllTables(view) {
  const doc = view.state.doc;
  const changes = [];
  // A table-looking snippet inside a ``` block is CODE: re-padding it rewrote the user's
  // code block on every open in edit mode (serekkr, 11/12/2026).
  let fences = null; try { fences = view.state.field(fenceField); } catch (_) {}
  // Lines are visited top-down, so the fence pair is followed along with them: asking
  // _posInFencedCode for each line rescanned every fence of the note each time, and a long
  // note with many code blocks took seconds to open in edit mode (27/12/2026).
  const F = fences || [];
  let fi = 0, fEnd = F.length > 1 ? doc.lineAt(F[1]).to : -1;
  const inFence = (pos) => {
    while (fEnd >= 0 && pos > fEnd) { fi += 2; fEnd = fi + 1 < F.length ? doc.lineAt(F[fi + 1]).to : -1; }
    return fEnd >= 0 && pos >= F[fi];
  };
  let ln = 1;
  while (ln <= doc.lines) {
    const line = doc.line(ln);
    if (inFence(line.from)) { ln++; continue; }
    const b = line.text.includes('|') ? _tableBlockAt(doc, ln) : null;
    if (b && b.from === ln) {
      const lines = [];
      for (let k = b.from; k <= b.to; k++) lines.push(doc.line(k).text);
      if (lines.length >= 2 && _isTableSep(lines[1])) {
        let parts = null;
        try { parts = _alignParts(lines); } catch (_) { parts = null; }
        if (parts) {
          const newText = parts.out.join('\n');
          const from = doc.line(b.from).from, to = doc.line(b.to).to;
          if (doc.sliceString(from, to) !== newText) changes.push({ from, to, insert: newText });
        }
      }
      ln = b.to + 1;
      continue;
    }
    ln++;
  }
  if (!changes.length) return false;
  try { view.dispatch({ changes }); return true; } catch (_) { return false; }
}
const tableFormatPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); this.prev = this._caretBlock(view); this._t = 0; }
  _caretBlock(view) {
    const doc = view.state.doc;
    return _tableBlockAt(doc, doc.lineAt(view.state.selection.main.head).number);
  }
  update(u) {
    // Decorations only (the monospace table lines). Alignment is NOT re-done here —
    // not while you type, not when the caret enters/leaves a table. That live re-pad
    // (debounced ~380ms after each keystroke) fought your edits: you could not delete a
    // column, because removing a `|` snapped the padding straight back. Tables are now
    // aligned ONCE, when edit mode opens — i.e. opening/switching a note, or toggling
    // reading→edit — via _alignAllTables (see the `alignTables` handle). Inside edit mode
    // you can freely add or delete columns; they re-align next time the note opens in edit.
    if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view);
  }
  // Re-pad `block` (captured as 1-based line numbers) into aligned columns. The whole
  // computation — re-reading the lines, _alignParts, the new text, the offsets and the
  // caret target — is done INSIDE the deferred step against the LIVE document, never
  // pre-computed and re-applied a tick later: that was the bug that wrote stale, uneven
  // padding (each row to a different width) when the table had changed in between. A
  // synchronous dispatch inside update() is illegal anyway, so the defer is required.
  _alignNow(view, block) {
    if (!block) return;
    const fromLn = block.from, toLn = block.to;
    Promise.resolve().then(() => {
      try {
        const doc = view.state.doc;
        if (fromLn < 1 || toLn > doc.lines) return;
        const lines = [];
        for (let k = fromLn; k <= toLn; k++) lines.push(doc.line(k).text);
        if (lines.length < 2 || !_isTableSep(lines[1])) return;
        let parts;
        try { parts = _alignParts(lines); } catch (_) { return; }
        const newText = parts.out.join('\n');
        const from = doc.line(fromLn).from, to = doc.line(toLn).to;
        if (doc.sliceString(from, to) === newText) return;   // already aligned → no-op
        // Carry the caret to the same cell (field + offset) in the re-padded table.
        let newCaret = null;
        try {
          const head = view.state.selection.main.head;
          const hl = doc.lineAt(head);
          if (hl.number >= fromLn && hl.number <= toLn) {
            const R = hl.number - fromLn;
            const rco = _caretRCO(hl.text, head - hl.from, parts.widths.length);
            const lens = (parts.cells[R] || []).map((c) => (c || '').length);
            while (lens.length < parts.widths.length) lens.push(0);
            if (R === 1) for (let i = 0; i < lens.length; i++) lens[i] = parts.widths[i]; // sep row fills width
            const col = _colInAligned(parts.widths, parts.aligns, lens, rco.C, rco.O);
            let off = 0; for (let r = 0; r < R; r++) off += parts.out[r].length + 1;
            newCaret = from + off + col;
          }
        } catch (_) { newCaret = null; }
        const tr = { changes: { from, to, insert: newText } };
        if (newCaret != null) tr.selection = { anchor: Math.max(from, Math.min(newCaret, from + newText.length)) };
        view.dispatch(tr);
      } catch (_) {}
    });
  }
  build(view) {
    const builder = new RangeSetBuilder();
    const doc = view.state.doc;
    for (const { from, to } of view.visibleRanges) {
      let p = from;
      while (p <= to) {
        const line = doc.lineAt(p);
        if (line.text.includes('|') && _tableBlockAt(doc, line.number)) builder.add(line.from, line.from, tableLineDeco);
        p = line.to + 1;
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

// ── Code-block SYNTAX HIGHLIGHTING (edit mode), viewport-scoped & cheap ─────────
// Per-line stream tokenizers (legacy CM5 modes) run manually over ONLY the visible
// code lines of each fenced block; language picked from the fence tag. Cost is
// O(visible code lines), never O(doc), so it adds no perceptible typing latency.
// `sql` is a FACTORY (needs a config) unlike the other modes which are ready
// StreamParsers — build a standard-SQL parser once (stateless, reused).
const sqlMode = sql({});
const HL_MODES = {
  bash: shell, sh: shell, shell: shell, zsh: shell, console: shell,
  python: python, py: python, python3: python,
  javascript: javascript, js: javascript, jsx: javascript, mjs: javascript, node: javascript,
  typescript: typescript, ts: typescript, tsx: typescript,
  json: json, jsonc: json,
  sql: sqlMode, mysql: sqlMode, postgres: sqlMode, postgresql: sqlMode, psql: sqlMode, sqlite: sqlMode,
};
// legacy-mode token style → CSS class (comments get their own muted grey; unknown
// styles map to null = left plain, so we only colour what we recognise).
const HL_CLASS = {
  comment: 'cm-hl-comment',
  keyword: 'cm-hl-keyword', tag: 'cm-hl-keyword',
  string: 'cm-hl-string', 'string-2': 'cm-hl-string',
  number: 'cm-hl-number',
  atom: 'cm-hl-atom', bool: 'cm-hl-atom',
  def: 'cm-hl-def', qualifier: 'cm-hl-def',
  builtin: 'cm-hl-builtin',
  meta: 'cm-hl-meta',
  property: 'cm-hl-property', attribute: 'cm-hl-property',
  type: 'cm-hl-type', 'variable-3': 'cm-hl-type',
  'variable-2': 'cm-hl-var2',
};
const _hlMarkCache = {};
const hlMark = (cls) => (_hlMarkCache[cls] || (_hlMarkCache[cls] = Decoration.mark({ class: cls })));
const langFromFence = (text) => { const m = /^\s*(?:```|~~~)\s*([A-Za-z0-9_+#-]+)/.exec(text); return m ? m[1].toLowerCase() : ''; };
const hlClassFor = (style) => { if (!style) return null; const s = style.indexOf(' ') === -1 ? style : style.slice(0, style.indexOf(' ')); return HL_CLASS[s] || null; };

const codeHighlightPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const doc = view.state.doc;
    const fences = view.state.field(fenceField);
    const builder = new RangeSetBuilder();
    const vis = view.visibleRanges;
    if (fences.length < 2 || !vis.length) return builder.finish();
    const vpFrom = vis[0].from, vpTo = vis[vis.length - 1].to;
    const MAXLOOK = 500; // cap tokenizer look-back into a huge block above the viewport
    for (let i = 0; i + 1 < fences.length; i += 2) {
      const openPos = fences[i], closePos = fences[i + 1];
      if (closePos < vpFrom) continue;   // block ends above viewport
      if (openPos > vpTo) break;         // fences sorted → all remaining blocks below
      const openLine = doc.lineAt(openPos), closeLine = doc.lineAt(closePos);
      const firstContent = openLine.number + 1, lastContent = closeLine.number - 1;
      if (firstContent > lastContent) continue;
      const mode = HL_MODES[langFromFence(openLine.text)];
      if (!mode) continue;               // unknown/absent language → leave code plain
      const vpTopLine = doc.lineAt(Math.max(vpFrom, openLine.to)).number;
      let startLn = firstContent;
      if (vpTopLine - startLn > MAXLOOK) startLn = vpTopLine - MAXLOOK;
      const st = mode.startState ? mode.startState() : {};
      for (let ln = startLn; ln <= lastContent; ln++) {
        const line = doc.line(ln);
        if (line.from > vpTo) break;
        this.tokLine(line, mode, st, builder, line.to >= vpFrom && line.from <= vpTo, vpFrom, vpTo);
      }
    }
    return builder.finish();
  }
  tokLine(line, mode, st, builder, emit, vpFrom, vpTo) {
    const text = line.text;
    if (!text) { if (mode.blankLine) { try { mode.blankLine(st); } catch (_) {} } return; }
    const stream = new StringStream(text, 4, 2);
    let guard = 0;
    while (!stream.eol() && guard++ < 5000) {
      stream.start = stream.pos;
      let style; try { style = mode.token(stream, st); } catch (_) { stream.pos = text.length; style = null; }
      if (stream.pos <= stream.start) stream.pos = stream.start + 1; // force progress
      if (emit) {
        const cls = hlClassFor(style);
        if (cls) {
          const from = line.from + stream.start, to = line.from + Math.min(stream.pos, text.length);
          if (to > from && from >= vpFrom && from <= vpTo) builder.add(from, to, hlMark(cls));
        }
      }
    }
  }
}, { decorations: (v) => v.decorations });

// ── Heading SIZE + bold in edit mode (view-mode-style) ──────────────────────────
// serekkr, 29/10/2026: in edit mode the `# …`/`## …` lines should read at the
// view-mode size, and `**bold**` should look bold — like a WYSIWYG editor. Both
// are cheap viewport-scoped decorations (no markdown Lezer parser), and both skip
// fenced code blocks. Size/weight only — the heading COLOUR stays in view mode.
const _inFence = (fences, pos) => { for (let i = 0; i + 1 < fences.length; i += 2) { if (pos > fences[i] && pos < fences[i + 1]) return true; } return false; };
const _hLineDeco = {};
const headLineDeco = (lvl) => (_hLineDeco[lvl] || (_hLineDeco[lvl] = Decoration.line({ class: 'cm-md-heading cm-md-h' + lvl })));
const headingSizePlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const builder = new RangeSetBuilder();
    const doc = view.state.doc;
    const fences = view.state.field(fenceField);
    for (const { from, to } of view.visibleRanges) {
      let p = from;
      while (p <= to) {
        const line = doc.lineAt(p);
        const m = /^(#{1,6})(?:\s|$)/.exec(line.text);
        if (m && !_inFence(fences, line.from)) builder.add(line.from, line.from, headLineDeco(m[1].length));
        p = line.to + 1;
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

const _boldMark = Decoration.mark({ class: 'cm-md-bold' });
const boldPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const builder = new RangeSetBuilder();
    const doc = view.state.doc;
    const fences = view.state.field(fenceField);
    const re = /\*\*(?!\s)([^*\n]+?)\*\*/g;   // **bold**, same line, no leading space
    for (const { from, to } of view.visibleRanges) {
      const text = doc.sliceString(from, to);
      let m; re.lastIndex = 0;
      while ((m = re.exec(text))) {
        const start = from + m.index;
        if (!_inFence(fences, start)) builder.add(start, start + m[0].length, _boldMark);
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

// ── Blue links (edit mode) ─────────────────────────────────────────────────────
// Colour every markdown link + wiki-link + attachment link blue, WITHOUT the markdown
// language parser (which was the O(doc) cost we removed). A cheap regex runs over ONLY
// the visible ranges → O(viewport), no perceptible latency and no effect on note
// opening. Matches: [text](url), ![alt](url) (images), [📎/🎵/🎬 name](attachments/…),
// and [[Note]] / [[Note|alias]].
//
// SKIPPED inside fenced code blocks, for the same reason the reading view skips it
// (see _rewriteOutsideCode in app.js): bash's `[[ … ]]` matches the wiki-link half
// of this pattern, so `if [[ "$c" == */* ]]; then` came out painted blue as though
// a shell test were a link to a note.
const mdLinkMark = Decoration.mark({ class: 'cm-md-link' });
// The label may itself hold one pair of brackets: `[[3]](url)` is a link called
// `[3]`, not a wiki-link, and matching only `[[3]]` left the address uncoloured
// beside it (serekkr, 13/10/2026, on a ReadItLater note).
const LINK_RE = /!?\[(?:[^\[\]\n]|\[[^\[\]\n]*\])*\]\([^)\n]*\)|\[\[[^\]\n]*\]\]/g;
const linkColorPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const builder = new RangeSetBuilder();
    const doc = view.state.doc;
    let fences = null; try { fences = view.state.field(fenceField); } catch (_) {}
    for (const { from, to } of view.visibleRanges) {
      const text = doc.sliceString(from, to);
      LINK_RE.lastIndex = 0;
      let m;
      while ((m = LINK_RE.exec(text))) {
        const s = from + m.index;
        if (!_posInFencedCode(s, fences, doc)) builder.add(s, s + m[0].length, mdLinkMark);
        if (LINK_RE.lastIndex === m.index) LINK_RE.lastIndex++;   // zero-length safety
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

// ── Inline #tag colouring (edit mode) ───────────────────────────────────────
// Colour `#tag` blue so tags read as tags while writing. Viewport-scoped (cheap,
// like linkColorPlugin) and SKIPPED inside fenced code blocks (so `#include`,
// `#!/bin/sh`, etc. stay plain) — _posInFencedCode is shared with the link
// colouring, which needs the same exemption. Same match rule as the sidebar Tags parser:
// a `#` at line start or after whitespace, then a letter and word chars/hyphens.
const mdTagMark = Decoration.mark({ class: 'cm-md-tag' });
const TAG_RE = /(^|\s)(#[A-Za-z][\w-]*)/g;
function _posInFencedCode(pos, fences, doc) {
  if (!fences || fences.length < 2) return false;
  // Binary search for the last fence at or before pos (the list is sorted): this runs for
  // every visible line and tag, and walking all the fences each time stalled long notes.
  let lo = 0, hi = fences.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (fences[m] <= pos) lo = m + 1; else hi = m; }
  const i = lo - 1;
  if (i < 0) return false;
  if (i % 2 === 0) return i + 1 < fences.length;     // after an opener that is closed
  return pos <= doc.lineAt(fences[i]).to;            // on the closing line itself
}
const tagColorPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const builder = new RangeSetBuilder();
    const doc = view.state.doc;
    let fences = null; try { fences = view.state.field(fenceField); } catch (_) {}
    for (const { from, to } of view.visibleRanges) {
      const text = doc.sliceString(from, to);
      TAG_RE.lastIndex = 0;
      let m;
      while ((m = TAG_RE.exec(text))) {
        const s = from + m.index + m[1].length;   // start of '#'
        const e = s + m[2].length;
        if (!_posInFencedCode(s, fences, doc)) builder.add(s, e, mdTagMark);
        if (TAG_RE.lastIndex === m.index) TAG_RE.lastIndex++;   // zero-length safety
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

// ── Backtick breathing room ──────────────────────────────────────────────────
// A backtick is a narrow, high mark, and a row of them — ``` opening a fence, or
// ```` typed by hand — used to run together into one smudge. This is the job the
// old AmelieWideTick font did (one glyph, a grave with a widened advance, taken
// from Noto Sans Mono and forced on top of whatever font you picked). It was
// dropped on 2026-09-16 because that glyph was cut for Helvetica's proportions
// and read as a speck beside Inter; the SPACING it bought is put back here, on
// the note font's own backtick, as 1px of padding each side (see #cm-mount
// .cm-tick). CSS padding on a mark, not a different typeface: the letterforms
// stay the ones the font designer drew, and the space is the same whichever
// family is chosen in Settings.
const tickMark = Decoration.mark({ class: 'cm-tick' });
const tickPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const builder = new RangeSetBuilder();
    const doc = view.state.doc;
    for (const { from, to } of view.visibleRanges) {
      const text = doc.sliceString(from, to);
      // One mark per backtick, not one per run: the padding has to land between
      // two adjacent backticks, and a single mark around the whole run would only
      // pad its two outer edges.
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 96) builder.add(from + i, from + i + 1, tickMark);
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

// ── Inline code chip (edit mode) ─────────────────────────────────────────────
// A span wrapped in ONE or TWO backticks — `code` or ``co`de`` — gets the same
// tint as a fenced block, the way live preview shows it (serekkr,
// 20/10/2026). Cheap regex over the visible ranges only (like the tag/link
// plugins — NOT the markdown syntax tree, which is the O(doc) cost this editor
// avoids), line by line so a match never spans a newline. SKIPPED inside fenced
// code (a backtick there is content, not a span delimiter). `{1,2}` caps the run
// so a ``` fence line is never half-matched as a double-tick span, and the \1
// backreference closes on the SAME number of ticks it opened with. The whole
// run, backticks included, carries the chip (one mark, left to right → the
// RangeSetBuilder gets its ranges already sorted).
const inlineCodeMark = Decoration.mark({ class: 'cm-inline-code' });
const INLINE_CODE_RE = /(`{1,2})(.+?)\1/g;
const inlineCodePlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const builder = new RangeSetBuilder();
    const doc = view.state.doc;
    const vis = view.visibleRanges;
    if (!vis.length) return builder.finish();
    let fences = null; try { fences = view.state.field(fenceField); } catch (_) {}
    const firstLn = doc.lineAt(vis[0].from).number;
    const lastLn  = doc.lineAt(vis[vis.length - 1].to).number;
    for (let ln = firstLn; ln <= lastLn; ln++) {
      const line = doc.line(ln);
      INLINE_CODE_RE.lastIndex = 0;
      let m;
      while ((m = INLINE_CODE_RE.exec(line.text))) {
        const s = line.from + m.index, e = s + m[0].length;
        if (!_posInFencedCode(s, fences, doc)) builder.add(s, e, inlineCodeMark);
        if (INLINE_CODE_RE.lastIndex === m.index) INLINE_CODE_RE.lastIndex++;   // zero-length safety
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

// Total length selected across every range. The guards below compare a deletion against
// what the user had selected; measuring only `selection.main` would understate it if the
// selection ever had several ranges. It cannot today — this editor does not enable
// CodeMirror's `allowMultipleSelections`, so a selection always collapses to one range
// (checked by probe) — so this is correctness that does not depend on that setting, NOT a
// fix for anything users could hit.
function _selectedLength(state) {
  try { let n = 0; for (const r of state.selection.ranges) n += r.to - r.from; return n; } catch (_) { return 0; }
}

// ── View/DOM desync: detection + recovery ────────────────────────────────────
// DETECTION. CM renders the doc as one <div class="cm-line"> per line, and this editor
// uses ONLY line/mark decorations (no `replace`, no widgets — see cbLine/mdLinkMark/…),
// so the rendered text is always the doc text minus its line breaks. When those two
// lengths stop agreeing, the view is DESYNCED: CM re-reads that stale DOM on every
// keystroke, concludes the note is far shorter than it really is, and tries to delete
// the difference (which the content-loss firewall below then blocks, key after key,
// leaving the editor apparently frozen — caret blinking, nothing typing).
// The comparison is only meaningful when the WHOLE doc is rendered: on a virtualized
// doc the DOM is legitimately partial, so bail out on the same viewport test
// bigDocTypingFix uses. That test also keeps this cheap — big docs never read
// textContent at all.
function domOutOfSync(view) {
  try {
    const len = view.state.doc.length;
    const vp = view.viewport;
    if (vp.from > 0 || vp.to < len) return false;        // virtualized → partial DOM is correct
    const expected = len - (view.state.doc.lines - 1);   // line breaks are not in textContent
    const actual = view.contentDOM.textContent.length;
    return expected - actual > 8;                        // only a SHORTFALL matters; slack for placeholders
  } catch (_) { return false; }
}

// RECOVERY. Rebuild the document view from the CURRENT state so the DOM matches the doc
// again: `setState` reconstructs the DOM while keeping doc, selection and undo history
// (they all live IN the state). Scroll position does not, so carry it over by hand or
// the note jumps to the top.
// `requestMeasure()` is NOT sufficient — app.js has always called it from a
// ResizeObserver on the mount, and a desynced note stayed broken through it. Only a
// rebuild restores the DOM.
function resyncView(view, why) {
  if (!view) return false;
  try {
    const top = view.scrollDOM.scrollTop;
    view.setState(view.state);
    view.scrollDOM.scrollTop = top;
    try { view.requestMeasure(); } catch (_) {}
    // Did the rebuild actually put the whole note back in the DOM? Logged right away and
    // again after a frame, because the measure pass that finishes the render is async.
    const now = view.contentDOM.textContent.length;
    try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('RESYNC view rebuilt (' + why + ') len=' + view.state.doc.length + ' domAfter=' + now); } catch (_) {}
    try {
      requestAnimationFrame(() => {
        try {
          const later = view.contentDOM.textContent.length;
          if (later !== now) window.inkwell.debugLog('RESYNC settled domAfter=' + later);
        } catch (_) {}
      });
    } catch (_) {}
    return true;
  } catch (_) { return false; }
}

// Check + repair. Returns true if it had to rebuild. Safe to call often: on a synced
// view it costs one textContent length read, and nothing at all on a virtualized doc.
function resyncIfNeeded(view, why) {
  if (!view || !domOutOfSync(view)) return false;
  return resyncView(view, why);
}

// Deferred recovery for the firewall: that runs inside a transactionFilter, and the view
// must not be touched while a dispatch is in flight.
//
// It also RE-APPLIES the keystroke. Blocking alone loses it, and on a note where the DOM
// collapses on every native input that means the note cannot be typed in at all: the
// browser mangles the rendering, CM reads the mangled DOM, the resulting transaction is
// garbage and gets dropped — but the character the user actually pressed is known exactly
// (beforeinput carries it, see _pendingText). So: drop CM's misreading, rebuild the view,
// then insert the real text from the STATE, which never consults the DOM. Text typed while
// the rendering is broken still lands, in the right place, once.
let _resyncPending = false;
let _pendingText = '';        // characters whose transaction was blocked, awaiting re-apply
let _pendingCandidate = '';   // the text of the keystroke currently being handled natively
let _pendingDelete = '';      // 'backward' | 'forward': a single-char delete to redo
// A blocked paste / cut / delete-selection, to redo from the state: the range the user had
// selected BEFORE the mis-read (still valid — the transaction was dropped) and what should
// replace it (the pasted text, or nothing for a cut or a delete).
let _pendingRange = null;     // { from, to, insert, what }
let _lastClipboardText = '';  // plain text of the last paste, so a blocked one can be redone
function scheduleViewRecovery(view) {
  if (!view || _resyncPending) return;
  _resyncPending = true;
  setTimeout(() => {
    _resyncPending = false;
    resyncView(view, 'blocked-keystroke');
    // A blocked paste / cut / delete-selection: redo exactly what the user asked for,
    // computed from the state instead of from the rendering.
    const rng = _pendingRange;
    _pendingRange = null;
    if (rng) {
      try {
        const max = view.state.doc.length;
        const from = Math.min(rng.from, max), to = Math.min(Math.max(rng.to, from), max);
        const lenBefore = max;
        view.dispatch({
          changes: { from, to, insert: rng.insert || '' },
          selection: { anchor: from + (rng.insert || '').length },
          userEvent: rng.insert ? 'input.paste' : 'delete.selection',
          scrollIntoView: true,
        });
        try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('REDONE ' + rng.what + ' [' + from + ',' + to + '] insert=' + (rng.insert || '').length + ' ' + lenBefore + '->' + view.state.doc.length); } catch (_) {}
      } catch (_) {}
    }
    // A single-character delete that was blocked: redo it from the STATE, where CM's own
    // command handles grapheme clusters and selections correctly.
    const del = _pendingDelete;
    _pendingDelete = '';
    if (del) {
      try {
        const lenBefore = view.state.doc.length;
        (del === 'forward' ? deleteCharForward : deleteCharBackward)(view);
        try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('REDELETED ' + del + ' ' + lenBefore + '->' + view.state.doc.length); } catch (_) {}
      } catch (_) {}
    }
    const text = _pendingText;
    _pendingText = '';
    if (!text) return;
    try {
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
        userEvent: 'input.type',
        scrollIntoView: true,
      });
      try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('REAPPLIED ' + JSON.stringify(text) + ' at ' + sel.from + ' len=' + view.state.doc.length); } catch (_) {}
    } catch (_) {}
  }, 0);
}

// CONTENT-LOSS FIREWALL. On a large virtualized doc, CM's applyDOMChange can misread
// the partial (viewport-only) DOM after a keystroke and emit an `input.type` (or
// input.*) transaction that REPLACES THE WHOLE DOCUMENT with just the visible lines
// — the user types one char and the whole note vanishes down to ~a few hundred chars.
// A single typing/IME/deleteContent step can never legitimately remove thousands of
// characters, so reject any such transaction. Real large deletions (select-all+delete,
// cut, paste-replace) carry different userEvents (delete.selection / delete.cut /
// input.paste) and pass.
//
// v1.0.9: blocking ALONE was not enough, and the old comment here was wrong. It claimed
// dropping the transaction makes CM "re-render the DOM back to the real state, at worst
// one keystroke is dropped". It does not: when the view's DOM is PERSISTENTLY out of
// sync with the doc, CM keeps re-reading the same stale DOM and every single keystroke
// is blocked — the editor looks frozen (caret blinks, nothing types, nothing deletes)
// and the only way out was closing the note. Seen on a 708-char note whose DOM held only
// its first 254 chars: `BLOCKED input truncation 708->254 deleted=454 selLen=0` repeated
// identically for every key, and even a transaction that DID pass never repainted.
// So: block the destructive change (data safety first) AND resync the view, which
// restores the "one dropped keystroke" behaviour the guard was always meant to have.
const contentLossGuard = (getView) => EditorState.transactionFilter.of((tr) => {
  try {
    if (!tr.docChanged) return tr;
    const ue = tr.annotation(Transaction.userEvent);
    // Only scrutinise typing / IME steps (input.type…, bare input). Real bulk edits
    // — paste (input.paste), cut/delete (delete.*), undo — are left alone.
    if (ue && /^(input\.type|input$)/.test(ue)) {
      const before = tr.startState.doc.length;
      const after = tr.newDoc.length;
      const deleted = before - after;
      const sel = tr.startState.selection.main;
      const selLen = _selectedLength(tr.startState);
      // Bug signature: a keystroke removes FAR more than the user had selected. A
      // legit "select-all then type" deletes ≈ selLen, so deleted won't exceed it by
      // much. The applyDOMChange mis-read deletes thousands of chars with only a caret
      // selected. Block that (drop the transaction → CM re-renders the real content).
      // v1.0.984: thresholds LOWERED. They were before>4000 / deleted>2000, which left
      // a hole: a ~2700-char note truncated to ~2 lines slipped THROUGH (before<4000)
      // and got autosaved over the good content — real data loss (the OpenSSL note).
      // The genuine discriminator is `deleted > selLen + margin`: no legit keystroke
      // ever removes hundreds of chars MORE than what was selected (typing over a
      // selection deletes ≈ selLen). So the before/deleted floors only exist to skip
      // scrutinising trivially small edits — they can be small without risking false
      // positives, because the selLen margin is what actually gates the block.
      // v1.0.12: the floors above left the SMALL notes unprotected, and a sweep in the real
      // browser measured the cost — a 293-char note with a wrapped 254-char line lost 39
      // characters silently (the rendering collapsed, `before` was under 300, no guard ran,
      // and the keystroke did not even land). Rather than lower magic numbers, use the fact
      // that actually distinguishes a mis-read: AT THIS MOMENT THE RENDERING DISAGREES WITH
      // THE DOCUMENT. On a legitimate keystroke the DOM holds the new text (one char more
      // than the doc) and matches; on a mis-read it holds far less, because the browser has
      // just collapsed it. That signal needs no size threshold, so small notes are covered
      // too — while the original size rule stays as a second, independent net.
      const mismatched = (() => { try { const v = getView && getView(); return v ? domOutOfSync(v) : false; } catch (_) { return false; } })();
      if ((before > 300 && deleted > 150 && deleted > selLen + 150) || (mismatched && deleted > selLen + 4)) {
        // Log the view's actual state alongside the block. A block means our model of
        // what CM is doing is wrong somewhere, and these five fields say where: whether
        // the viewport claims to cover the doc, how much text is really rendered, and
        // which branch the keystroke took through bigDocTypingFix. Costs nothing until
        // something is already broken.
        let diag = '';
        try {
          const v = getView && getView();
          if (v) {
            const vp = v.viewport;
            diag = ' vp=[' + vp.from + ',' + vp.to + ']'
              + ' dom=' + v.contentDOM.textContent.length
              + ' lines=' + v.state.doc.lines
              + ' composing=' + !!v.composing
              + ' ranges=' + v.state.selection.ranges.length
              + ' path=' + _lastInputPath
              + ' domAtInput=' + _domAtInput;
          }
        } catch (_) {}
        try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('BLOCKED input truncation ' + before + '->' + after + ' deleted=' + deleted + ' selLen=' + selLen + ' ue=' + ue + diag); } catch (_) {}
        // CM read a DOM that does not match the doc. Rebuild it, and re-apply the
        // keystroke this transaction was supposed to carry (its text is known from
        // beforeinput) so the character is not simply swallowed.
        try {
          if (_pendingCandidate) { _pendingText += _pendingCandidate; _pendingCandidate = ''; }
          scheduleViewRecovery(getView && getView());
        } catch (_) {}
        return [];
      }
    }
    // DELETIONS. Same mis-read, different event: on a collapsed DOM a plain Backspace can
    // come back as "remove hundreds of characters", and unlike typing it was never
    // scrutinised — it would apply AND be autosaved, which is the one way this bug can
    // actually lose text rather than just block you.
    // Deliberately narrow: ONLY the single-character gestures (delete.backward /
    // delete.forward), which can never legitimately remove more than a grapheme cluster
    // beyond the selection. Word deletes, line kills, cut and delete-selection carry other
    // userEvents and are left completely alone — no risk of blocking a real bulk delete.
    if (ue && /^delete\.(backward|forward)$/.test(ue)) {
      const before = tr.startState.doc.length;
      const deleted = before - tr.newDoc.length;
      const sel = tr.startState.selection.main;
      const selLen = _selectedLength(tr.startState);
      const mismatchedDel = (() => { try { const v = getView && getView(); return v ? domOutOfSync(v) : false; } catch (_) { return false; } })();
      if ((before > 300 || mismatchedDel) && deleted > selLen + 8) {
        try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('BLOCKED delete truncation ' + before + '->' + tr.newDoc.length + ' deleted=' + deleted + ' selLen=' + selLen + ' ue=' + ue); } catch (_) {}
        try {
          _pendingDelete = ue === 'delete.forward' ? 'forward' : 'backward';
          scheduleViewRecovery(getView && getView());
        } catch (_) {}
        return [];
      }
    }
    // PASTE / DROP / CUT / DELETE-SELECTION. These were left unscrutinised, and a probe
    // showed what that costs: on a collapsed rendering each one APPLIED a truncation
    // (440 -> 254 chars) and would then have been autosaved. The exclusion was
    // over-cautious — the invariant that catches a mis-read holds for all of them:
    //   • a paste replaces the selection      → it removes ≈ selLen
    //   • a cut removes the selection         → it removes ≈ selLen
    //   • delete-selection removes it too     → it removes ≈ selLen
    // Only a mis-read removes hundreds MORE than was selected. Pasting a short text over a
    // huge selection is therefore safe (deleted ≈ selLen - insertLen, well under the bar),
    // and word/line kills carry other userEvents and never reach here.
    if (ue && /^(input\.paste|input\.drop|delete\.cut|delete\.selection)$/.test(ue)) {
      const before = tr.startState.doc.length;
      const deleted = before - tr.newDoc.length;
      const sel = tr.startState.selection.main;
      const selLen = _selectedLength(tr.startState);
      if (before > 300 && deleted > selLen + 150) {
        try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('BLOCKED ' + ue + ' truncation ' + before + '->' + tr.newDoc.length + ' deleted=' + deleted + ' selLen=' + selLen); } catch (_) {}
        try {
          // Redo it from the state. A paste puts the clipboard text back in; a cut or a
          // delete just removes what was selected. A text DROP is only refused — its text
          // is not recoverable here — so the note survives and nothing lands.
          _pendingRange = ue === 'input.drop'
            ? { from: sel.from, to: sel.from, insert: '', what: 'drop-refused' }
            : { from: sel.from, to: sel.to, insert: ue === 'input.paste' ? _lastClipboardText : '', what: ue };
          scheduleViewRecovery(getView && getView());
        } catch (_) {}
        return [];
      }
    }
  } catch (_) {}
  return tr;
});

// TYPING FIX for big docs. On a large virtualized document, CM's applyDOMChange can
// mis-localize a keystroke (reading the partial DOM) and try to replace the whole doc
// with the visible lines — so the text vanishes and you can't type. To sidestep that
// path entirely, we handle plain text insertion OURSELVES from the `beforeinput`
// event (which carries the exact typed text and fires BEFORE the DOM is mutated):
// insert it at the real caret via a clean transaction and preventDefault so the
// browser never mutates the contentEditable (hence CM never mis-reads it). Only for
// simple `insertText` (not IME composition, not delete/paste) and only on big docs,
// so normal editing is completely unaffected.
// Which branch the last insertText took through the handler below. Recorded so a block
// can say WHY the keystroke was left to CM's native path instead of the protected one —
// a bare assignment per keystroke, no measuring, no cost.
let _lastInputPath = 'none';
// Rendered text length at the instant the last keystroke arrived, i.e. BEFORE the browser
// could mutate the contentEditable. Compared against the length seen when a block happens,
// it separates "the DOM was already wrong" from "this keystroke broke it".
let _domAtInput = -1;
const bigDocTypingFix = EditorView.domEventHandlers({
  beforeinput(event, view) {
    try {
      // v1.0.13: DELETIONS need the same prevention as typing. Reported from a real session:
      //   BLOCKED input truncation 1040->254 deleted=786 selLen=0
      //     path=not-insertText:deleteContentBackward domAtInput=1034
      // i.e. a Backspace reached the browser, its default action reflowed the editor exactly
      // as a keystroke did, and the firewall had to refuse a 786-character truncation. The
      // note survived, but that deletion was dropped: nothing re-applies a delete whose
      // mis-read arrives as `input.type`. Handling the delete ourselves and cancelling the
      // default action removes the reflow, so there is nothing to refuse.
      const _it = event.inputType;
      const _isInsert = _it === 'insertText' && event.data != null;
      const _isDelete = _it === 'deleteContentBackward' || _it === 'deleteContentForward';
      if (!_isInsert && !_isDelete) { _lastInputPath = 'not-insertText:' + _it; return false; }
      if (view.composing) { _lastInputPath = 'composing'; return false; }   // let IME composition go through CM
      // v1.0.986: gate on ACTUAL virtualization, not a char count. The applyDOMChange
      // mis-read that vanishes text can only happen when part of the doc is NOT in the
      // DOM (virtualized away) — CM reads the partial contentDOM and mistakes it for the
      // whole doc. When the ENTIRE doc is rendered (viewport covers [0, docLen]) CM has
      // the full DOM and cannot mis-read, so native handling is safe and correct.
      // The old `< 1500` char threshold was wrong in BOTH directions: too low (a fully
      // rendered 3000-char note is safe yet we bypassed CM's native input path on every
      // keystroke → laggy/glitchy typing, dropped chars — the v985 regression) and it
      // said nothing about whether the doc is actually virtualized. Detect it directly:
      // only intercept when the viewport does NOT cover the whole document.
      const vp = view.viewport;
      // How much text is really rendered when this keystroke arrives — the one fact that
      // says whether the DOM was already broken BEFORE the key or got broken BY it.
      _domAtInput = view.contentDOM.textContent.length;
      // v1.0.10: "the whole doc is rendered" is only a reason to trust CM's native input
      // path if the DOM it will read actually MATCHES the document. A note was found
      // where the viewport claimed [0,708] while the DOM held 254 chars: CM read that,
      // concluded the note had shrunk, and every keystroke was rejected by the firewall
      // below — the editor could not be typed in at all. When the DOM disagrees, take the
      // protected path instead: inserting from the state never consults the DOM, so the
      // keystroke lands correctly no matter how mangled the rendering is.
      const wholeDocRendered = vp.from <= 0 && vp.to >= view.state.doc.length;
      const desynced = wholeDocRendered && domOutOfSync(view);
      // v1.0.12 — PREVENT the fault instead of recovering from it. Forensics (a
      // MutationObserver on contentDOM, driven over CDP) showed the collapse is the
      // BROWSER'S OWN default action for the input event: between `beforeinput` and
      // `input`, Chromium removed all five line elements and replaced them with one —
      // `-5 +1 on cm-content cm-lineWrapping` — leaving the line holding the caret and
      // nothing else. It does that when the caret sits on a line that WRAPS. Since
      // preventDefault stops that default action, taking the protected path on a wrapped
      // line means the rendering is never collapsed in the first place, so there is no
      // mis-read to catch and no keystroke to re-apply. Cheap to ask: CM already knows the
      // line's rendered height, no layout is forced.
      // It is not the caret's line that matters: in the forensics the caret sat on the empty
      // last line and Chromium still reformatted, keeping the long FIRST line. It reflows the
      // whole contenteditable, so the question is whether ANY rendered line wraps.
      // `viewportLineBlocks` heights are already measured and cached by CM — no layout is
      // forced — and this only runs when the whole document is rendered, i.e. on small notes.
      let anyLineWraps = false;
      try {
        const tall = view.defaultLineHeight * 1.4;
        for (const b of view.viewportLineBlocks) if (b.height > tall) { anyLineWraps = true; break; }
      } catch (_) {}
      // v1.0.14 — close the one hole the height test leaves. Those heights come from CM's
      // measure pass; in the window between a render and that pass a wrapped line still
      // reports a single row, so this check would say "nothing wraps" and hand the keystroke
      // to the browser — exactly the case that collapses the rendering. So ask the TEXT as
      // well, which needs no measurement: a line longer than what fits on one row must wrap.
      // Deliberately conservative (0.8 of the estimate): protecting a note that did not need
      // it costs nothing, missing one costs a collapse. Cheap — a single early-out skips the
      // scan entirely when the whole note is shorter than one row, and this only runs when
      // the document is rendered in full.
      if (!anyLineWraps) {
        try {
          const doc = view.state.doc;
          const cw = view.defaultCharacterWidth || 8;
          const perRow = Math.max(8, Math.floor((view.contentDOM.clientWidth / cw) * 0.8));
          if (doc.length - (doc.lines - 1) > perRow) {
            for (let i = 1; i <= doc.lines; i++) if (doc.line(i).length > perRow) { anyLineWraps = true; break; }
          }
        } catch (_) {}
      }
      // Native handling is safe only when the whole document is rendered, the rendering
      // matches it, and nothing wraps (so the browser has no reason to reflow).
      const safeNative = wholeDocRendered && !desynced && !anyLineWraps;
      if (_isDelete) {
        if (safeNative) { _lastInputPath = 'delete-native:' + _it; return false; }
        // Do the deletion from the STATE — CM's own command handles grapheme clusters and a
        // selected range correctly — and cancel the browser's default action with it.
        (_it === 'deleteContentForward' ? deleteCharForward : deleteCharBackward)(view);
        event.preventDefault();
        _lastInputPath = 'delete-protected' + (anyLineWraps ? ':wrapped' : desynced ? ':desynced' : '');
        if (desynced) scheduleViewRecovery(view);
        return true;
      }
      // Handing this keystroke to CM's native path: remember its text, so that if the
      // resulting transaction turns out to be a mis-read and gets blocked, the character
      // can still be applied instead of vanishing.
      if (safeNative) { _lastInputPath = 'whole-doc-rendered'; _pendingCandidate = event.data; return false; }  // DOM matches, nothing wraps → native is safe
      if (view.state.selection.ranges.length > 1) { _lastInputPath = 'multi-range'; _pendingCandidate = event.data; return false; }
      _pendingCandidate = '';   // we handle it ourselves below; nothing to recover
      _lastInputPath = desynced ? 'desynced-dom' : anyLineWraps ? 'wrapped-line' : 'intercepted';
      const sel = view.state.selection.main;
      // We bypass CM's input path, so replicate the features that live in its
      // inputHandlers — here the ``` fence auto-close (3rd backtick → full block).
      if (tryFenceAutoClose(view, sel.from, sel.to, event.data)) { event.preventDefault(); return true; }
      view.dispatch(view.state.update({
        changes: { from: sel.from, to: sel.to, insert: event.data },
        selection: { anchor: sel.from + event.data.length },
        userEvent: 'input.type',
        scrollIntoView: true,
      }));
      event.preventDefault();
      // The text is in now, but the rendering that lied is still on screen: rebuild it so
      // what the user sees matches what the note contains.
      if (desynced) {
        try { window.inkwell && window.inkwell.debugLog && window.inkwell.debugLog('PROTECTED insert on desynced dom: dom=' + _domAtInput + ' docLen=' + view.state.doc.length + ' vp=[' + vp.from + ',' + vp.to + ']'); } catch (_) {}
        scheduleViewRecovery(view);
      }
      return true;
    } catch (_) { return false; }
  },
});

// The edit-mode editor deliberately runs with NO markdown language / syntax
// highlighting: the source text is shown PLAIN (uncolored) — markdown formatting and
// colours are seen only in view/preview mode (rendered separately, outside CM). This
// is also why typing is fast at any note size: the `markdown()` Lezer parser was the
// sole O(doc)-per-keystroke cost (QA v987: ~40ms/keystroke at 500KB, ~180ms at 2MB;
// with it gone, typing is sub-millisecond even at 2MB). `markdown()` was used ONLY
// for highlighting — nothing else (fence auto-close, TOC, `[[` autocomplete) needs
// the syntax tree. The grey code-block background masks are KEPT: codeBlockPlugin
// scans ``` fences itself, independent of any language, so blocks stay visually
// distinct while editing without colouring the text.

import { createCodeEditor } from './cm-code.js';
window.AmelieCM = {
  createCode: createCodeEditor,
  create(parent, doc, onChange) {
    const lineNumbersComp = new Compartment();
    // The undo history lives in a compartment so loading ANOTHER note can start it
    // empty (loadValue). One editor serves every note: with a single history, the
    // first Ctrl+Z in a note you had just opened undid the LOAD — it put the previous
    // note's text back — and autosave wrote that into the open note's file
    // (found 09/12/2026, test/undo-across-notes.cdp.mjs).
    const historyComp = new Compartment();
    // Read-only while a note's text is still being read from disk (setLoading).
    const loadingComp = new Compartment();
    const initialDoc = doc || '';
    const updateListener = EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      const userEdit = u.transactions.some((tr) => tr.annotation(Transaction.userEvent) != null);
      // An edit landed, so the last keystroke needs no recovery — drop it, or a later
      // block from an unrelated cause could re-apply a character typed long ago.
      if (userEdit) _pendingCandidate = '';
      if (userEdit && onChange) onChange(u.state.doc.toString());
    });
    // Repair a desynced DOM the moment the editor is focused — i.e. BEFORE the user can
    // type into it and lose a keystroke to the firewall. Deferred so CM finishes its own
    // focus handling first; never consumes the event.
    const desyncWatch = EditorView.domEventHandlers({
      focus() { setTimeout(() => resyncIfNeeded(view, 'focus'), 0); return false; },
    });
    // `let`, and the guard takes a getter rather than the view itself: the firewall is
    // built as part of this very expression, so it can only reach the view lazily (by
    // the time it calls back, the assignment has long since happened).
    let view = new EditorView({
      state: EditorState.create({
        doc: initialDoc,
        extensions: [
          bigDocTypingFix,
          desyncWatch,
          contentLossGuard(() => view),
          lineNumbersComp.of([]),
          loadingComp.of([]),
          historyComp.of(history()), drawSelection(), highlightActiveLine(),
          EditorView.lineWrapping,
          fenceAutoClose,
          pasteNormalize,
          keymap.of([fenceEnterNoop, fenceEnter, plainEnter, ...defaultKeymap, ...historyKeymap, insertTabOrIndent]),
          fenceField,
          codeBlockPlugin,
          tableFormatPlugin,
          // codeHighlightPlugin DELIBERATELY OFF (serekkr, 28/10/2026): the code-block
          // CONTENT must stay PLAIN in edit mode — syntax colours belong to view/reading
          // mode only. codeBlockPlugin stays, so blocks keep their grey background box
          // (visually distinct) while editing, just uncoloured.
          headingSizePlugin,
          boldPlugin,
          linkColorPlugin,
          tagColorPlugin,
          tickPlugin,
          inlineCodePlugin,
          searchField,
          updateListener,
        ],
      }),
      parent,
    });
    const scroller = view.scrollDOM;
    return {
      view,
      getValue: () => view.state.doc.toString(),
      setValue: (s) => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: s || '' } }); try { view.requestMeasure(); } catch (_) {} },
      // Load a note: replace the text, kept OUT of the undo history, and then start the
      // history afresh (dropping the extension and adding it back resets its state).
      loadValue: (s) => {
        const doc = s || '';
        if (view.state.doc.toString() !== doc)
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, annotations: Transaction.addToHistory.of(false) });
        view.dispatch({ effects: historyComp.reconfigure([]) });
        view.dispatch({ effects: historyComp.reconfigure(history()) });
        try { view.requestMeasure(); } catch (_) {}
      },
      // While a note is being read the editor is blank: what you typed there became the
      // whole note, and the save replaced the real one with it (QA of 16/12/2026).
      setLoading: (on) => view.dispatch({ effects: loadingComp.reconfigure(on ? EditorState.readOnly.of(true) : []) }),
      focus: () => view.focus(),
      // Check the rendered DOM still matches the document, and rebuild the view if it
      // does not. Call it whenever the editor BECOMES VISIBLE again (leaving preview,
      // switching to a note tab, closing the split): CM cannot render or measure while
      // its container is display:none, which is how the DOM ends up stale. Returns true
      // if a rebuild was needed.
      checkSync: (why) => resyncIfNeeded(view, why || 'visible'),
      getSelection: () => ({ from: view.state.selection.main.from, to: view.state.selection.main.to }),
      // Move the caret AND scroll it into view, so cursor + viewport stay
      // consistent (the app restores caret and scroll separately; without this the
      // caret could sit off-screen and the first keystroke would jump the view).
      setSelection: (from, to) => view.dispatch({ selection: { anchor: from, head: to == null ? from : to }, scrollIntoView: true }),
      // Annotate as a user 'input' so the updateListener above treats it as a real
      // edit and fires onChange — otherwise programmatic inserts (toolbar buttons,
      // attachment/image paste via insertAttachmentRef) wouldn't mark the note dirty
      // or schedule autosave, and a pasted image could be lost on reload.
      insertAtCursor: (text) => view.dispatch({ ...view.state.replaceSelection(text || ''), annotations: Transaction.userEvent.of('input') }),
      // Viewport coords of the caret (for anchoring popups like the [[ ]] link menu).
      caretCoords: () => { try { const r = view.coordsAtPos(view.state.selection.main.head); return r ? { left: r.left, top: r.top, bottom: r.bottom } : null; } catch (_) { return null; } },
      // In-note search: highlight all matches of `q` (the one at `current` distinct),
      // scroll `current` into view, and return the match count.
      setSearchHighlight: (q, current) => {
        const cur = current == null ? -1 : current;
        view.dispatch({ effects: setSearchQ.of({ q: q || '', current: cur }) });
        if (cur >= 0) { try { view.dispatch({ effects: EditorView.scrollIntoView(cur, { y: 'center' }) }); } catch (_) {} }
        if (!q) return 0;
        const text = view.state.doc.toString().toLowerCase();
        const query = q.toLowerCase();
        let n = 0, i = 0; while ((i = text.indexOf(query, i)) !== -1) { n++; i += query.length; }
        return n;
      },
      hasFocus: () => view.hasFocus,
      // Scroll a document position into view (default: near the top) — for TOC jumps.
      scrollToPos: (pos, where) => { try { view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: where || 'start', yMargin: 60 }) }); } catch (_) {} },
      getScrollTop: () => scroller.scrollTop,
      setScrollTop: (n) => { scroller.scrollTop = n; },
      setLineNumbers: (on) => view.dispatch({ effects: lineNumbersComp.reconfigure(on ? visualLineNumbers() : []) }),
      // Align every markdown table in the note at once (used when edit mode opens, so
      // ragged tables show real columns without clicking into them). Returns true if
      // anything changed.
      alignTables: () => { try { return _alignAllTables(view); } catch (_) { return false; } },
      // Undo / redo the editor's own history — so the toolbar undo/redo buttons work
      // (they called _cmHandle.undo()/redo() which did not exist, so the icon did
      // nothing), and so an edit made from reading mode (e.g. delete table row/column)
      // can be reverted. Returns whether anything changed.
      undo: () => { try { return undo(view); } catch (_) { return false; } },
      redo: () => { try { return redo(view); } catch (_) { return false; } },
      destroy: () => view.destroy(),
    };
  },
};
