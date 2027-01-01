'use strict';
// NFS for backup and sync. The system mounts the share (that takes the administrator's
// password); Amelie works in the mounted folder and refuses to when it is not there, so a
// share that is not connected is never read as an empty one.
const path = require('path');
const net = require('net');
const { fork } = require('child_process');
const { mountOf, nfsMounts, _all } = require('./nfsMounts');

const STALL_MS = +(process.env.AMELIE_TEST === '1' && process.env.AMELIE_TEST_NFS_STALL) || 120000;   // no byte moved for this long; a server just restarted holds writes for 90 s
let child = null, queue = Promise.resolve(), seq = 0, seen = 0, idle = null;

function answers(host, port, ms = 3000) {
  return new Promise(r => { const s = net.connect({ host, port }); const end = ok => { s.destroy(); r(ok); }; s.setTimeout(ms, () => end(false)); s.once('connect', () => end(true)); s.once('error', () => end(false)); });
}
function worker() {
  if (child && child.connected) return child;
  child = fork(path.join(__dirname, 'nfsWorker.js'), [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, execArgv: [], stdio: 'ignore' });
  child.setMaxListeners(0); child.unref(); child.channel?.unref();
  return child;
}
function drop() { const c = child; child = null; if (c) { try { c.kill('SIGKILL'); } catch (_) {} } }

function text(code, message, m, dir) {
  const host = m ? m.host : 'NFS';
  if (code === 'ENOTMOUNTED') return `NFS folder not connected: ${dir}`;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return `access denied on ${host}`;
  if (code === 'ENOSPC' || code === 'EDQUOT') return `no space left on the share on ${host}`;
  if (code === 'ESTALE' || code === 'EHOSTDOWN' || code === 'ETIMEDOUT') return `can't connect to ${host}`;
  if (code === 'ENOENT') return 'no such file on the share';
  return String(message || code || `unknown error on ${host}`).split('\n')[0].slice(0, 120);
}
const fail = (code, message, m, dir) => Object.assign(new Error(text(code, message, m, dir)), { code });

async function one(dir, args) {
  let m = mountOf(dir);
  // An automounted share shows up as "autofs" until someone looks inside: the worker does.
  const auto = !m && _all().some(x => x.type === 'autofs' && (dir === x.mount || dir.startsWith(x.mount + '/')));
  if (!m && !auto) throw fail('ENOTMOUNTED', '', null, dir);
  // Asked before touching it, unless it answered a moment ago: this is what makes a server
  // that is off cost three seconds and not a stuck process for every file.
  if (m && Date.now() - seen > 5000 && !await answers(m.addr || m.host, m.port)) throw fail('ETIMEDOUT', '', m, dir);
  const c = worker(), id = ++seq;
  c.ref(); c.channel?.ref(); clearTimeout(idle);
  return new Promise((res, rej) => {
    let t; const arm = () => { clearTimeout(t); t = setTimeout(() => { seen = 0; off(); drop(); m = m || mountOf(dir); rej(new Error(`connection to ${m ? m.host : 'NFS'} timed out`)); }, STALL_MS); };
    const off = () => { clearTimeout(t); c.off('message', got); c.off('exit', gone); c.unref(); c.channel?.unref(); idle = setTimeout(drop, 60000); idle.unref(); };
    const gone = () => { off(); if (child === c) child = null; rej(new Error(`unknown error on ${m ? m.host : 'NFS'}`)); };
    const got = (r) => { if (r.id !== id) return; if (r.alive) return arm(); off();
      if (r.error !== undefined) { if (['ESTALE', 'ETIMEDOUT', 'EHOSTDOWN', 'EIO'].includes(r.code)) seen = 0; return rej(fail(r.code, r.error, m || mountOf(dir), dir)); }
      seen = Date.now(); res(r.out); };
    c.on('message', got); c.once('exit', gone); arm(); c.send({ id, dir, args }, (e) => { if (e) gone(); });
  });
}
/** Run one command on the share; they go one at a time. Answers what the smb-helper prints. */
function run(dir, args) {
  const p = queue.then(() => one(path.resolve(String(dir || '')), args));
  queue = p.catch(() => {});
  return p.then(o => (o === undefined ? '' : JSON.stringify(o)));
}
module.exports = { run, mountOf, nfsMounts, close: drop };
