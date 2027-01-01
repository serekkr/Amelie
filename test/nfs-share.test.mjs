// NFS as the remote share, for backup and for two-way sync. Two computers share one folder.
// Plain run: an ordinary folder and a stand-in for the kernel's list of mounts.
// NFS_REAL=/mnt/x: the same on a share that is really mounted (test/nfs-real-vm.sh).
//   run: npm test
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net'; import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url), SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/sync');
const R = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-nfs-')), REAL = process.env.NFS_REAL, D = REAL || path.join(R, 'my nas'), MOUNTS = path.join(R, 'mounts');
process.env.AMELIE_TEST = '1'; process.env.AMELIE_TEST_NFS_STALL = REAL ? '20000' : '2500';
const srv = net.createServer(s => s.destroy()); await new Promise(r => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
const mounted = (on, p = port) => fs.writeFileSync(MOUNTS, `/dev/sda1 / ext4 rw 0 0\n${on ? `nas:/volume1/note\\040mie ${D.replace(/ /g, '\\040')} nfs4 rw,addr=127.0.0.1,port=${p} 0 0\n` : ''}`);
if (!REAL) { process.env.AMELIE_TEST_MOUNTS = MOUNTS; fs.mkdirSync(D); mounted(true); }
const { SyncManager } = require(SRC + '/syncManager.js'), nfs = require(SRC + '/nfsShare.js'), { parse, mountOf } = require(SRC + '/nfsMounts.js');
let n = 0, bad = 0; const check = (w, ok, d = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${w}${ok ? '' : '  ' + String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 400)}`); };
const no = (p) => p.then(() => '', e => e.message);

function pc(name, extra = {}) {
  const H = path.join(R, name), N = H + '/vault/notes', A = H + '/vault/attachments', C = H + '/.local/share/amelie/settings.json';
  for (const d of [N, A, path.dirname(C)]) fs.mkdirSync(d, { recursive: true });
  const share = { kind: 'nfs', nfsDir: D, host: '', ip: '', share: '', username: '', password: '' };
  const m = new SyncManager(N, A, C); m.config = { sync: { enabled: true, sambaLan: { ...share, enabled: true, remoteSubPath: 'amelie/backup', folder: false, archive: true, archiveOnly: true, keepLast: 2 },
    twoway: { enabled: true, transport: 'samba', useWireGuard: false, propagateDeletes: true, conflictCopies: true, smbLan: { ...share, remoteSubPath: 'amelie/sync' } }, ...extra } };
  m._startAutoSync = m._stopAutoSync = m._stopTimers = m._setupWebDAV = m._setStatus = m._progress = () => {}; m.ensureVpnTunnel = async () => {};
  const at = (f) => path.join(N, f);
  return { m, N, A, w: (f, s, ago = 0) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), s); if (ago) { const t = Date.now() / 1000 - ago; fs.utimesSync(at(f), t, t); } }, r: (f) => { try { return fs.readFileSync(at(f), 'utf8'); } catch { return null; } },
    rm: (f) => fs.rmSync(at(f)), ls: () => fs.readdirSync(N, { recursive: true }).filter(f => /\.md$/.test(f)).sort(), sync: async () => { process.env.HOME = H; return m._syncTwoway(); } };
}
const a = pc('uno'), b = pc('due'), S = D + '/amelie/sync/notes';

{ const list = parse('server:/x /mnt/a\\040b nfs4 rw,addr=10.0.0.5 0 0\n[fe80::1]:/y /mnt/v6 nfs ro,port=2050 0 0\n/dev/sdb1 /mnt/a\\040b/usb ext4 rw 0 0\n');
  check('the mount list is read right: spaces, IPv6, port', list[0].mount === '/mnt/a b' && list[0].host === 'server' && list[0].addr === '10.0.0.5' && list[1].host === 'fe80::1' && list[1].port === 2050, list);
  check('a folder inside the share counts, a disk mounted over it does not', !!mountOf('/mnt/a b/note', list) && !mountOf('/mnt/a b/usb/x', list) && !mountOf('/mnt/a', list) && !mountOf('/mnt/a bc', list)); }
if (REAL) check('this share is really NFS', /^nfs/.test(mountOf(D)?.type || ''), mountOf(D));

// two-way
for (let i = 0; i < 60; i++) a.w(`cartella ${i % 5}/nota ${i}.md`, `testo ${i} àèì 中`, 600 + i);
const big = Buffer.alloc(9e6, 'x1'); fs.mkdirSync(a.A + '/pdf'); fs.writeFileSync(a.A + '/pdf/grande.pdf', big);
b.w('di b.md', 'da b', 500);
await a.sync(); await b.sync(); await a.sync();
check('both computers have every note, same text', a.ls().length === 61 && JSON.stringify(a.ls()) === JSON.stringify(b.ls()) && a.ls().every(f => a.r(f) === b.r(f)), [a.ls().length, b.ls().length]);
check('a big attachment arrives whole', fs.readFileSync(b.A + '/pdf/grande.pdf').equals(big));
await b.sync(); { const x = await a.sync(), y = await b.sync(); check('a pass with nothing new moves nothing', !x.uploaded && !x.downloaded && !x.deleted && !y.uploaded && !y.downloaded && !y.deleted && !x.conflicts && !y.conflicts, [x, y]); }
await new Promise(r => setTimeout(r, 3200));
a.w('di b.md', 'cambiato da a'); await a.sync(); await b.sync(); check('an edit reaches the other computer', b.r('di b.md') === 'cambiato da a', b.r('di b.md'));
b.rm('cartella 1/nota 1.md'); await b.sync(); await a.sync(); check('a deletion reaches the other computer and the share', a.r('cartella 1/nota 1.md') === null && !fs.existsSync(S + '/cartella 1/nota 1.md'));
await new Promise(r => setTimeout(r, 3200));
a.w('di b.md', 'versione a'); await a.sync(); await new Promise(r => setTimeout(r, REAL ? 1200 : 50)); b.w('di b.md', 'versione b'); const c = await b.sync(); await a.sync();
{ const all = a.ls().filter(f => /di b/.test(f)).map(f => a.r(f)).sort(); check('changed on both: both versions are kept', c.conflicts === 1 && JSON.stringify(all) === '["versione a","versione b"]', [c, all]); }
check('no temporary file is left behind', ![D, a.N, a.A, b.N, b.A].some(d => fs.readdirSync(d, { recursive: true }).some(f => /amelie-tmp|conflict-tmp/.test(f))));

// backup, and the two folders kept apart
process.env.HOME = path.join(R, 'uno');
for (let i = 0; i < 3; i++) { const r = await a.m._runBackupInner('remote'); if (i === 0) { const f = `${D}/amelie/backup/${r.samba.archive}`; check('the backup is on the share and opens', fs.statSync(f).size === r.samba.archiveBytes && /nota 5\.md/.test(execFileSync('tar', ['tzf', f]).toString()), r); } await new Promise(x => setTimeout(x, 1100)); }
check('only the newest copies are kept', fs.readdirSync(D + '/amelie/backup').filter(f => /\.tar\.gz$/.test(f)).length === 2, fs.readdirSync(D + '/amelie/backup'));
{ const x = pc('tre'); x.m.config.sync.twoway.smbLan.remoteSubPath = 'amelie/backup'; check('sync refuses the backup folder', /BACKUP/.test(await no(x.sync()))); x.m.config.sync.sambaLan.remoteSubPath = 'amelie/sync'; check('backup refuses the sync folder', /SYNC/.test(await no(x.m._runBackupInner('remote')))); }

// nothing gets out of the share
fs.writeFileSync(R + '/segreto', 'x'); fs.symlinkSync(R, D + '/fuori'); fs.symlinkSync(R + '/segreto', D + '/amelie/sync/notes/link.md');
for (const [w, args] of [['..', ['get', '../segreto', R + '/preso']], ['a linked folder', ['get', 'fuori/segreto', R + '/preso']], ['a linked file', ['get', 'amelie/sync/notes/link.md', R + '/preso']], ['writing through a link', ['put', R + '/segreto', 'fuori/scritto']], ['deleting the whole share', ['deltree', '']]]) check(`refused: ${w}`, (await no(nfs.run(D, args))) !== '' && !fs.existsSync(R + '/preso') && !fs.existsSync(R + '/scritto') && fs.existsSync(D));
await a.sync(); check('links on the share are not synced', a.r('link.md') === null); fs.unlinkSync(D + '/fuori'); fs.unlinkSync(D + '/amelie/sync/notes/link.md');

if (!REAL) {
  const full = a.ls().length;
  fs.renameSync(D, D + '.via'); fs.mkdirSync(D); mounted(false);
  const e1 = await no(a.sync()), e2 = await no(a.m._runBackupInner('remote'));
  check('share not connected: it stops and says so', /NFS folder not connected/.test(e1) && /NFS folder not connected/.test(e2), [e1, e2]);
  check('no note deleted, nothing written in the empty folder', a.ls().length === full && !fs.readdirSync(D).length);
  check('it counts as a fault that can pass', SyncManager._isNetworkFault(e1)); mounted(true);
  await a.sync(); check('an empty share deletes nothing either', a.ls().length === full, a.ls().length);
  fs.rmSync(D, { recursive: true }); fs.renameSync(D + '.via', D);
  const busy = net.createServer(); await new Promise(r => busy.listen(0, '127.0.0.1', r)); const dead = busy.address().port; busy.close(); mounted(true, dead); await new Promise(r => setTimeout(r, 5200));
  const t = Date.now(), e3 = await no(a.sync()); check('server off: an answer at once, naming it', /can't connect to nas/.test(e3) && Date.now() - t < 9000, [e3, Date.now() - t]); mounted(true);
  execFileSync('mkfifo', [D + '/amelie/sync/notes/appeso']); const t2 = Date.now(), e4 = await no(nfs.run(D, ['get', 'amelie/sync/notes/appeso', R + '/x']));
  check('a read that never ends is cut off', /timed out/.test(e4) && Date.now() - t2 < 6000, [e4, Date.now() - t2]); fs.unlinkSync(D + '/amelie/sync/notes/appeso');
  check('and the next one works', JSON.parse(await nfs.run(D, ['stat', 'amelie/sync'])).exists === true);
  fs.chmodSync(S, 0o000); const e5 = await no(a.sync()); fs.chmodSync(S, 0o755); check('a folder it cannot read stops the pass, no deletion', /access denied/.test(e5) && a.ls().length === full, e5);
}
// Samba as it was
{ const s = new SyncManager('/x', '/x', '/nonexistent/s.json'); s.config = { sync: { sambaLan: { enabled: true, ip: '10.0.0.9', share: 'saturn', kind: '', nfsDir: D } } }; check('a Samba share stays Samba', s._sambaConfig().host === '10.0.0.9' && s._sambaConfig().kind !== 'nfs'); }
nfs.close(); srv.close(); fs.rmSync(R, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
