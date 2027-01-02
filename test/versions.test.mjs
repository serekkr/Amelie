// The versions kept under the notes: when one is taken, what is thrown away, and that a fault
// in here never reaches a save.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module';
const { createVersions } = createRequire(import.meta.url)('../src/main/versions.js');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-ver-')), N = path.join(D, 'notes'), V = path.join(D, '.amelie-versions');
fs.mkdirSync(N); let bad = 0, n = 0;
const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ' — ' + JSON.stringify(d)}`); };
let key = null, locked = false, on = true, max = 50;
const enc = (t, k) => k + ':' + Buffer.from(t).toString('base64');
const dec = (t, k) => { if (!t.startsWith(k + ':')) throw new Error('key'); return Buffer.from(t.slice(k.length + 1), 'base64').toString(); };
const v = createVersions({ root: () => V, diskPath: (r) => path.join(N, r), key: () => key, locked: () => locked, encrypt: enc, decrypt: dec, body: (t) => t.replace(/^---[\s\S]*?---\n/, ''), enabled: () => on, max: () => max });
const real = Date.now; let clock = real(); Date.now = () => clock; const MIN = 60000, DAY = 1440 * MIN;
const save = (r, t) => { v.beforeSave(r, t); fs.mkdirSync(path.dirname(path.join(N, r)), { recursive: true }); fs.writeFileSync(path.join(N, r), t); fs.utimesSync(path.join(N, r), clock / 1000, clock / 1000); };
const texts = (r) => v.list(r).map((x) => v.read(r, x.id));
const warn = console.warn; console.warn = () => {};

save('a.md', 'uno'); check('a new note: nothing to keep', v.list('a.md').length === 0);
save('a.md', 'due'); save('a.md', 'tre'); check('the first save keeps the text before it, the next waits', texts('a.md').join() === 'uno', texts('a.md'));
clock += 9 * MIN; save('a.md', 'quattro'); check('9 minutes: still waiting', v.list('a.md').length === 1);
clock += 2 * MIN; save('a.md', 'cinque'); check('11 minutes: another', texts('a.md').join() === 'quattro,uno', texts('a.md'));
clock += 11 * MIN; save('a.md', '---\nmodified: x\n---\ncinque'); check('only the dates changed: nothing kept', v.list('a.md').length === 2);
save('b.md', 'x'.repeat(1000)); save('b.md', 'y'.repeat(1000)); save('b.md', 'z'); check('a save that cuts most of the text keeps it at once', texts('b.md')[0] === 'y'.repeat(1000));
save('s.md', 'mio'); v.beforeSync('s.md'); fs.writeFileSync(path.join(N, 's.md'), 'dal telefono'); clock += MIN; v.beforeSync('s.md');
check('the sync over your text: kept; over its own a minute later: waits', texts('s.md').join() === 'mio', texts('s.md'));

fs.utimesSync(path.join(N, 'a.md'), 1.7e9, 1.7e9); clock += 11 * MIN; save('a.md', 'sei');
check('a note not touched for years: its version is not thrown away as old', v.list('a.md').length === 3 && v.list('a.md')[0].time === 1.7e12, v.list('a.md'));

const t0 = clock; for (let i = 0; i < 40; i++) { clock = t0 + i * DAY; save('g.md', 'g' + i + 'a'); clock += 20 * MIN; save('g.md', 'g' + i + 'b'); clock += 20 * MIN; save('g.md', 'g' + i + 'c'); }
{ const l = texts('g.md'); check('the newest 50 of 119 stay, whatever their age', l.length === 50 && l[0] === 'g39b' && l[1] === 'g39a', [l.length, l]); }

save('dir/c.md', 'c1'); save('dir/c.md', 'c2'); v.rename('dir', 'altra/dir'); fs.renameSync(path.join(N, 'dir'), path.join(N, 'dir2'));
check('a folder moved: they follow', texts('altra/dir/c.md').join() === 'c1' && !v.list('dir/c.md').length);
v.rename('altra/dir/c.md', 'a.md'); check('onto a name with versions: both stay', texts('a.md').includes('c1') && texts('a.md').includes('uno'));

const all = v.usage().count; v.convert(null, 'K1'); key = 'K1';
check('encrypted, all of them', v.usage().count === all && fs.readdirSync(V, { recursive: true }).filter((f) => /\.ver/.test(f)).every((f) => f.endsWith('.enc')) && texts('a.md').includes('uno'));
v.convert('K1', 'K2'); key = 'K2'; check('key changed', texts('a.md').includes('uno'));
v.convert('K2', null); key = null; check('back in clear', v.usage().count === all && texts('a.md').includes('uno'));
key = 'K3'; v.tidy(); check('one left in clear in an encrypted vault is closed', fs.readdirSync(V, { recursive: true }).filter((f) => /\.ver$/.test(f)).length === 0); v.convert('K3', null); key = null;
{ const c = v.usage().count, enc = () => fs.readdirSync(V, { recursive: true }).filter((f) => /\.ver\.enc$/.test(f)).length; let turns = 0; const beat = setInterval(() => turns++, 1);
  key = 'K4'; const p = v.convertInTurns(null, 'K4'); const q = v.convertInTurns('K4', null); await p; await q; check('two jobs at once: one after the other, nothing lost', v.usage().count === c && enc() === 0 && texts('a.md').includes('uno'), [c, v.usage().count, enc()]);
  await v.convertInTurns(null, 'K4'); const half = fs.readdirSync(V, { recursive: true }).filter((f) => /\.ver\.enc$/.test(f)).slice(0, 7); for (const f of half) { const t = path.join(V, f); fs.writeFileSync(t.slice(0, -4), dec(fs.readFileSync(t, 'utf8'), 'K4')); fs.unlinkSync(t); }
  check('stopped halfway: both kinds can be read', v.usage().count === c && texts('g.md').length === v.list('g.md').length); await v.tidyInTurns(); clearInterval(beat); check('and the next start finishes it', enc() === c && v.usage().count === c); await v.convertInTurns('K4', null); key = null; }
locked = true; const c0 = v.usage().count; clock += DAY; save('a.md', 'chiuso'); check('locked vault: nothing in clear on disk', v.usage().count === c0); locked = false;

{ const l0 = texts('g.md'), a0 = texts('a.md'); max = 100; v.tidy(); const same = texts('g.md').join() === l0.join(); max = 5; v.tidy();
  check('5 per file: the newest 5 stay, a higher number takes nothing away', same && texts('g.md').join() === l0.slice(0, 5).join() && texts('a.md').join() === a0.slice(0, 5).join(), [texts('g.md'), texts('a.md')]);
  const oldest = v.list('g.md')[4], text = v.read('g.md', oldest.id); clock += MIN; v.beforeRestore('g.md'); check('restoring at the limit: the current text is kept too', texts('g.md').length === 5 && texts('g.md')[0] === 'g39c' && text === l0[4], texts('g.md')); max = 50; }

{ const c = v.usage().count; clock += 400 * DAY; v.tidy(); check('they do not expire with time', c > 0 && v.usage().count === c); fs.mkdirSync(V + '.gone-123/x', { recursive: true }); fs.mkdirSync(V + '.gone-mio'); const p = v.clear(); check('cleared: folders too, at once', !fs.existsSync(V) && v.usage().count === 0); await p;
  await v.tidyInTurns(); await new Promise((r) => setTimeout(r, 150)); check('nothing is left aside, not even what a stopped one left; nothing else is touched', fs.readdirSync(D).filter((f) => /gone/.test(f)).join() === '.amelie-versions.gone-mio', fs.readdirSync(D)); fs.rmdirSync(V + '.gone-mio'); await v.clear(); }
fs.writeFileSync(V, 'not a folder'); let threw = false; try { save('a.md', 'x1'); v.beforeSync('a.md'); v.rename('a.md', 'q.md'); v.tidy(); } catch { threw = true; }
check('a fault in here never reaches the save', !threw && fs.readFileSync(path.join(N, 'a.md'), 'utf8') === 'x1');
let stop = false; try { v.beforeRestore('a.md'); } catch { stop = true; } check('but a restore stops if the current text cannot be kept', stop);
fs.rmSync(V); let out = 0; for (const p of ['../x.md', '', '/etc/passwd']) { try { v.list(p); } catch { out++; } } check('no path out', out === 3, out);
Date.now = real; console.warn = warn; fs.rmSync(D, { recursive: true, force: true });
console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
