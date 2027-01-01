'use strict';
// The file work on a mounted NFS share, in a process of its own (see nfsShare.js): when the
// server goes away a read on an NFS mount can wait for ever, and only a process can be killed.
// Same commands, same answers as the smb-helper: list, listr, stat, get, put, putdir, del,
// deltree, mkdirp. Every path is relative to the share folder and cannot leave it.
const fs = require('fs');
const path = require('path');
const { mountOf } = require('./nfsMounts');

const TMP = '.amelie-tmp-';
let root = '', realRoot = '', alive = () => {};
const err = (code, msg) => Object.assign(new Error(msg), { code });

function inside(rel) {
  const parts = String(rel || '').split('/').filter(p => p && p !== '.');
  if (parts.includes('..') || String(rel).includes('\0')) throw err('EUNSAFE', 'unsafe path');
  const abs = path.join(root, ...parts);
  // A link planted on the share must not lead out of it.
  for (let d = parts.length ? path.dirname(abs) : abs; ; d = path.dirname(d)) {
    let real; try { real = fs.realpathSync(d); } catch (e) { if (e.code === 'ENOENT' && d !== root) continue; throw e; }
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw err('EUNSAFE', 'unsafe path');
    return abs;
  }
}

function copy(from, to, followFrom) {
  let a, b;
  try {
    a = fs.openSync(from, fs.constants.O_RDONLY | (followFrom ? 0 : fs.constants.O_NOFOLLOW));
    if (!fs.fstatSync(a).isFile()) throw err('EINVAL', 'not a file');
    b = fs.openSync(to, 'wx', 0o666);
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (let n; (n = fs.readSync(a, buf, 0, buf.length, null)) > 0; alive()) for (let o = 0; o < n;) o += fs.writeSync(b, buf, o, n - o);
    fs.fsyncSync(b);               // NFS reports a full share only here, or on close
    fs.closeSync(b); b = undefined;
  } catch (e) {
    if (b !== undefined) { try { fs.closeSync(b); } catch (_) {} }
    if (e.code !== 'EEXIST') { try { fs.unlinkSync(to); } catch (_) {} }
    throw e;
  } finally { if (a !== undefined) fs.closeSync(a); }
}
// Written beside the target and renamed onto it: nobody ever reads half a file, and a copy
// that fails leaves the old one as it was.
function atomicCopy(from, to, followFrom) {
  // In the vault: the name the app sweeps at the next start, should this process be killed.
  const tmp = followFrom ? `${to}${TMP}${process.pid}-${Date.now()}` : to + '.amelie-tmp';
  if (!followFrom) fs.rmSync(tmp, { force: true });
  copy(from, tmp, followFrom);
  try { fs.renameSync(tmp, to); } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
}
const put = (local, rel) => { const to = inside(rel); fs.mkdirSync(path.dirname(to), { recursive: true }); atomicCopy(local, to, true); };
const row = (dir, d) => { const s = fs.lstatSync(path.join(dir, d.name)); return { size: s.size, mtime: Math.trunc(s.mtimeMs), dir: s.isDirectory() }; };
function read(dir) {               // only real files and folders: links are never followed
  alive();
  return fs.readdirSync(dir, { withFileTypes: true }).filter(d => (d.isFile() || d.isDirectory()) && !d.name.includes(TMP))
    .flatMap(d => { try { return [{ name: d.name, ...row(dir, d) }]; } catch (e) { if (e.code === 'ENOENT') return []; throw e; } });
}

const CMD = {
  list: (rel) => read(inside(rel)),
  // Any folder that cannot be read fails the whole listing: a listing with a hole in it reads
  // as files deleted on the other computer. Only the base may be missing: then it is empty.
  listr: (rel) => {
    const base = inside(rel), out = [];
    if (!fs.existsSync(base)) { fs.readdirSync(root); return out; }
    const walk = (dir, pre) => { for (const { name, ...e } of read(dir)) { out.push({ path: pre + name, ...e }); if (e.dir) walk(path.join(dir, name), pre + name + '/'); } };
    walk(base, ''); return out;
  },
  stat: (rel) => { try { const s = fs.lstatSync(inside(rel)); return { exists: true, size: s.size, mtime: Math.trunc(s.mtimeMs), dir: s.isDirectory() }; } catch (e) { if (e.code === 'ENOENT') return { exists: false }; throw e; } },
  get: (rel, local) => { atomicCopy(inside(rel), local, false); },
  put: (local, rel) => { put(local, rel); },
  putdir: (local, rel) => {
    fs.mkdirSync(inside(rel), { recursive: true });
    for (const d of fs.readdirSync(local, { withFileTypes: true })) { const a = path.join(local, d.name), r = rel + '/' + d.name; if (d.isDirectory()) CMD.putdir(a, r); else if (d.isFile()) put(a, r); }
  },
  del: (rel) => { const p = inside(rel); if (p === root) throw err('EUNSAFE', 'unsafe path'); if (fs.lstatSync(p).isDirectory()) fs.rmdirSync(p); else fs.unlinkSync(p); },
  deltree: (rel) => { const p = inside(rel); if (p === root) throw err('EUNSAFE', 'unsafe path'); fs.rmSync(p, { recursive: true, force: true }); },
  mkdirp: (rel) => { fs.mkdirSync(inside(rel), { recursive: true }); },
};

process.on('message', ({ id, dir, args }) => {
  alive = () => { const t = Date.now(); if (t - alive.t > 1000) { alive.t = t; process.send({ id, alive: true }); } }; alive.t = Date.now();
  try {
    try { fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }   // wakes an automounted folder
    if (!mountOf(dir)) throw err('ENOTMOUNTED', 'not mounted');
    root = path.resolve(dir); realRoot = fs.realpathSync(root);
    const [cmd, ...rest] = args;
    if (!Object.hasOwn(CMD, cmd)) throw err('EINVAL', 'unknown command');
    process.send({ id, out: CMD[cmd](...rest) });
  } catch (e) { process.send({ id, code: e.code || '', error: e.message }); }
});
process.on('disconnect', () => process.exit(0));
