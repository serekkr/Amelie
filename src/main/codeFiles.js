// Code and plain-text files kept beside the notes (hello.py, setup.sh, config.yaml).
//
// They are the user's files as they are: no frontmatter, no conversion. Read and written
// byte for byte — line endings, BOM and the executable bit included — and never over a
// version Amelie has not seen: the terminal, an editor or the sync may have changed the file
// since it was read.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EXT = new Set(('py pyw sh bash zsh fish js mjs cjs jsx ts tsx json jsonc yaml yml toml ini conf cfg cnf env properties '
  + 'txt text log csv tsv xml html htm css scss less sql go rs c h cc cpp hpp cxx java kt cs swift rb pl pm lua php r '
  + 'ps1 psm1 bat cmd diff patch service timer desktop tf hcl gradle cmake mk proto graphql vue rst tex').split(' '));
const NAMES = /^(Dockerfile|Containerfile|Makefile|Jenkinsfile|Vagrantfile|Gemfile|Procfile|LICENSE|README)$/;
const MAX = 5 * 1024 * 1024;

function isCodeName(name) {
  const n = String(name || '');
  if (!n || n.startsWith('.')) return false;
  const dot = n.lastIndexOf('.');
  return dot > 0 ? EXT.has(n.slice(dot + 1).toLowerCase()) : NAMES.test(n);
}

// Folders made by tools, thousands of files nobody opens by hand: left out of the tree.
const TOOL_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.tox']);
function isToolDir(abs) {
  if (TOOL_DIRS.has(path.basename(abs))) return true;
  try { return fs.existsSync(path.join(abs, 'pyvenv.cfg')); } catch (_) { return false; }   // a venv, whatever its name
}

const revOf = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const BOM = '\ufeff';

/** { text, rev } or { error: 'gone' | 'too_big' | 'binary' }. `text` has no BOM. */
function readCode(abs) {
  let st; try { st = fs.statSync(abs); } catch (_) { return { error: 'gone' }; }
  if (!st.isFile()) return { error: 'gone' };
  if (st.size > MAX) return { error: 'too_big' };
  const buf = fs.readFileSync(abs);
  const text = buf.toString('utf8');
  // Not UTF-8 text: shown as text and saved back it would come out damaged.
  if (buf.includes(0) || !Buffer.from(text, 'utf8').equals(buf)) return { error: 'binary' };
  return { text: text.startsWith(BOM) ? text.slice(1) : text, rev: revOf(buf) };
}

const _ownRev = new Map();   // abs → what we wrote there last

/**
 * Writes only over the version `rev` (or over our own last write). { rev } when done,
 * { conflict, rev } when the file is another by now, { error: 'gone' } when it is not there:
 * a save never brings back a deleted file. `before(oldText)` runs just before the write.
 */
function writeCode(abs, text, rev, before) {
  let cur; try { cur = fs.readFileSync(abs); } catch (_) { return { error: 'gone' }; }
  const now = revOf(cur);
  if (now !== rev && now !== _ownRev.get(abs)) return { conflict: true, rev: now };
  const old = cur.toString('utf8');
  const out = Buffer.from((old.startsWith(BOM) ? BOM : '') + text, 'utf8');
  const next = revOf(out);
  if (next === now) return { rev: now };
  if (before) before(old, text);
  const real = fs.realpathSync(abs);
  const tmp = real + '.amelie-tmp';
  const mode = fs.statSync(real).mode & 0o7777;
  const sync = (fd) => { try { fs.fsyncSync(fd); } catch (_) {} };
  // Written into the SAME file, not swapped for a new one: a new one would be "created" at
  // every save. The full copy beside it comes first, and takes its place if that write fails.
  const own = fs.openSync(real, 'r+');   // throws on a read-only file, before touching anything
  try {
    const fd = fs.openSync(tmp, 'w', mode);
    try { fs.writeFileSync(fd, out); fs.fchmodSync(fd, mode); sync(fd); } finally { fs.closeSync(fd); }
    try {
      for (let at = 0; at < out.length;) at += fs.writeSync(own, out, at, out.length - at, at);
      fs.ftruncateSync(own, out.length); sync(own);
      fs.unlinkSync(tmp);
    } catch (_) { fs.renameSync(tmp, real); }
  } finally { fs.closeSync(own); }
  _ownRev.set(abs, next);
  return { rev: next };
}

/** When the file was made and last changed, from the disk: nothing is written in the file. */
function datesOf(st) {
  const born = st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs;
  // A file copied or synced here keeps its older edit date: it was not made after that.
  return { created: new Date(Math.min(born, st.mtimeMs)).toISOString(), modified: st.mtime.toISOString() };
}

module.exports = { isCodeName, isToolDir, readCode, writeCode, datesOf };
