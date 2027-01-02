// When a sync pass must stop and wait for the password (syncManager._holdForPassword): the rule the
// WebDAV, the Samba and the folder engine share, and the last two calling it before sending anything.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module';
const H = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-hold-')); process.env.HOME = H; fs.mkdirSync(path.join(H, '.local/share/amelie'), { recursive: true });
const { SyncManager } = createRequire(import.meta.url)('../src/sync/syncManager.js');
let bad = 0, n = 0; const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ' — ' + JSON.stringify(d)}`); };
console.log = ((l) => (t, ...r) => /^(PASS|FAIL|\n?\d+\/)/.test(t) && l(t, ...r))(console.log);
let k = 0, closed = true, left = false;
const make = (files) => { const V = path.join(H, 'v' + k++); for (const f of ['notes/', 'attachments/', 'todo/', ...files]) { const p = path.join(V, f); fs.mkdirSync(f.endsWith('/') ? p : path.dirname(p), { recursive: true }); if (!f.endsWith('/')) fs.writeFileSync(p, 'x'); }
  const m = new SyncManager(path.join(V, 'notes'), path.join(V, 'attachments'), path.join(H, 'settings.json')); m.config = { sync: { twoway: {} } }; m._progress = () => {}; m.vaultCrypto = { closed: () => closed, left: () => left }; return Object.assign(m, { V, hdr: () => fs.existsSync(path.join(V, '.amelie-vault.json')) }); };
const rels = (a) => a.map((rel) => ({ rel })), put = (to) => fs.writeFileSync(to, '{"salt":"aa"}'), T = Date.now() - 1e6;
let m = make([]); check('encrypted server, no header here: stop, header taken with its time', (await m._holdForPassword(rels(['notes/a.md']), ['notes/b.enc'], T, put))?.downloaded === 1 && m.hdr() && m._awaitingPassword && Math.abs(fs.statSync(m.V + '/.amelie-vault.json').mtimeMs - T) < 5);
check('locked, notes in clear: still stopped', !!(await m._holdForPassword(rels(['notes/a.md']), ['notes/b.enc'], T, put)));
for (const f of ['notes/a.draw', 'attachments/images/f.png', 'todo/t.md']) check(`locked, ${f} in clear: stopped`, !!(await m._holdForPassword(rels([f]), [], T, put)));
check('locked, all encrypted (a PC just started): the sync goes on', await m._holdForPassword(rels(['notes/a.enc', 'notes/.amelie-order.json', 'notes/x.py', 'attachments/f.png.enc', 'todo/t.md.enc']), [], T, put) === null && !m._awaitingPassword);
closed = false; check('unlocked: goes on', await m._holdForPassword(rels(['notes/a.md']), [], T, put) === null); closed = true;
m = make([]); check('header beside notes in clear: not taken', await m._holdForPassword([], ['notes/b.md'], T, put) === null && !m.hdr());
check('no header on the server: goes on', await m._holdForPassword(rels(['notes/a.md']), ['notes/b.enc'], undefined, put) === null);
left = true; check('switched off here: not taken', await m._holdForPassword(rels(['notes/a.md']), ['notes/a.enc'], T, put) === null && !m.hdr());
check('but an encrypted note here needs it again', !!(await m._holdForPassword(rels(['notes/c.enc']), ['notes/c.enc'], T, put)) && m.hdr()); left = false;
m = make([]); let threw = false; try { await m._holdForPassword([], ['notes/b.enc'], T, async () => { throw new Error('500'); }); } catch { threw = true; } check('the header cannot be read: the pass fails', threw && !m.hdr());
threw = false; try { await m._holdForPassword([], ['notes/b.enc'], T, (to) => fs.writeFileSync(to, '<html>')); } catch { threw = true; } check('or is not one: fails, nothing left behind', threw && fs.readdirSync(m.V).join() === 'attachments,notes,todo', fs.readdirSync(m.V));
// Samba / NFS
m = make(['notes/mia.md']); const calls = []; m._smbListRecursive = async () => ({ 'notes/b.enc': T, '.amelie-vault.json': T }); m._smb = async (c, a) => { calls.push(a[0]); if (a[0] === 'get') put(a[2]); };
let r = await m._twowaySamba({ host: 'h', share: 's' }, 'a/sync'); check('Samba and NFS: only the header is fetched, nothing sent', r.awaitingPassword && !calls.includes('put') && !calls.includes('del') && calls.filter((c) => c === 'get').length === 1, [r, calls]);
// a folder
m = make(['notes/mia.md']); const R = path.join(H, 'remoto'); fs.mkdirSync(R + '/amelie/notes', { recursive: true }); fs.writeFileSync(R + '/amelie/notes/b.enc', 'e'); put(R + '/amelie/.amelie-vault.json');
r = await m._syncToMountPoint(R, 'amelie', { twoway: true }); check('a folder: the same', r.awaitingPassword && fs.readdirSync(R + '/amelie/notes').join() === 'b.enc', [r, fs.readdirSync(R + '/amelie/notes')]);
r = await m._syncToMountPoint(R, 'copia', { oneWay: true }); check('a backup copy is not held', !r.awaitingPassword && fs.existsSync(R + '/copia/notes/mia.md'), r);
fs.rmSync(H, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
