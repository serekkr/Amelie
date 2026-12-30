// Code files are the user's bytes: read and written as they are, never over a version that
// was not seen, never brought back once deleted.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module';
const { isCodeName, isToolDir, readCode, writeCode, datesOf } = createRequire(import.meta.url)('../src/main/codeFiles.js');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-code-')); let bad = 0, n = 0;
const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ' — ' + JSON.stringify(d)}`); };
const f = (name, data, mode) => { const p = path.join(D, name); fs.writeFileSync(p, data); if (mode) fs.chmodSync(p, mode); return p; };

check('names', ['hello.py', 'a.b.sh', 'X.JSON', 'Dockerfile', 'note.txt'].every(isCodeName) && !['a.md', 'a.draw', 'a.enc', '.bashrc', '.env', 'a.py.amelie-tmp', 'foto.png', 'a', 'x.pdf'].some(isCodeName));
fs.mkdirSync(path.join(D, 'mio')); f('mio/pyvenv.cfg', ''); fs.mkdirSync(path.join(D, 'node_modules')); fs.mkdirSync(path.join(D, 'venv'));
check('tool folders, not a folder merely called venv', isToolDir(path.join(D, 'mio')) && isToolDir(path.join(D, 'node_modules')) && !isToolDir(path.join(D, 'venv')));

for (const [name, data] of [['lf', 'a\n\tb\n'], ['crlf', 'a\r\nb\r\n'], ['mixed', 'a\r\nb\nc\rd'], ['no newline', 'print("è")'], ['empty', ''], ['BOM', '\ufeffa\n'], ['trailing spaces', 'a  \n\n\n']]) {
  const p = f('t.py', data), r = readCode(p), w = writeCode(p, r.text + 'x', r.rev);
  check(`${name}: only what was typed changes`, w.rev && fs.readFileSync(p, 'utf8') === data + 'x', fs.readFileSync(p, 'utf8'));
}
{ const p = f('run.sh', 'a', 0o755), r = readCode(p); writeCode(p, 'b', r.rev); check('stays executable', (fs.statSync(p).mode & 0o777) === 0o755); }
{ const p = f('n.py', 'a long first text'), r = readCode(p), a = fs.statSync(p); writeCode(p, 'b', r.rev); const b = fs.statSync(p);
  check('a save keeps the date of creation, and no tail of the old text', a.ino === b.ino && a.birthtimeMs === b.birthtimeMs && fs.readFileSync(p, 'utf8') === 'b'); }
if (process.getuid()) { const p = f('ro.py', 'a', 0o444), r = readCode(p); let e; try { writeCode(p, 'b', r.rev); } catch (x) { e = x.code; }
  check('a read-only file is left alone', e === 'EACCES' && fs.readFileSync(p, 'utf8') === 'a', e); }
{ const p = f('old.py', 'a'); fs.utimesSync(p, 1e9, 1e9); check('never created after its last edit', datesOf(fs.statSync(p)).created === new Date(1e12).toISOString()); }
{ const p = f('c.py', 'one'), r = readCode(p); fs.writeFileSync(p, 'by nano'); const w = writeCode(p, 'mine', r.rev);
  check('never over a change made elsewhere', w.conflict && fs.readFileSync(p, 'utf8') === 'by nano', w); }
{ const p = f('d.py', 'one'), r = readCode(p); writeCode(p, 'two', r.rev); const w = writeCode(p, 'three', r.rev);
  check('two saves in a row, the second not yet told of the first', w.rev && fs.readFileSync(p, 'utf8') === 'three', w); }
{ const p = f('e.py', 'one'), r = readCode(p); fs.rmSync(p); check('a save does not bring back a deleted file', writeCode(p, 'x', r.rev).error === 'gone' && !fs.existsSync(p)); }
check('latin-1 and binary are refused, not damaged', readCode(f('l.txt', Buffer.from([0x63, 0xe8]))).error === 'binary' && readCode(f('b.txt', Buffer.from([1, 0, 2]))).error === 'binary');
check('too big', readCode(f('big.log', Buffer.alloc(5 * 1024 * 1024 + 1, 97))).error === 'too_big');
check('no leftovers', !fs.readdirSync(D).some(x => x.includes('amelie-tmp')));
fs.rmSync(D, { recursive: true, force: true });
console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
