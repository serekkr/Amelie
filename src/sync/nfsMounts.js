'use strict';
// Which folders are NFS shares right now, read from the kernel's own list. Reading it never
// touches the server, so it answers at once even when the server is off.
const fs = require('fs');
const path = require('path');
const FILE = () => (process.env.AMELIE_TEST === '1' && process.env.AMELIE_TEST_MOUNTS) || '/proc/self/mounts';
const plain = (s) => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));

function parse(text) {
  return String(text).split('\n').filter(Boolean).map(l => {
    const [source, mount, type, opts = ''] = l.split(' ');
    const o = Object.fromEntries(opts.split(',').map(x => { const i = x.indexOf('='); return i < 0 ? [x, true] : [x.slice(0, i), x.slice(i + 1)]; }));
    const src = plain(source), m = /^(\[[^\]]+\]|[^:]+):(.*)$/.exec(src);
    return { source: src, mount: Buffer.from(plain(mount), 'latin1').toString('utf8'), type, host: m ? m[1].replace(/^\[|\]$/g, '') : '', addr: typeof o.addr === 'string' ? o.addr : '', port: +o.port || 2049, readOnly: !!o.ro };
  });
}
const all = () => { try { return parse(fs.readFileSync(FILE(), 'latin1')); } catch (_) { return []; } };
const isNfs = (m) => !!m && /^nfs4?$/.test(m.type);

/** The NFS share `dir` really is on, or null: the closest mount decides, and the last one wins. */
function mountOf(dir, mounts = all()) {
  if (!dir || !path.isAbsolute(String(dir))) return null;
  const d = path.resolve(String(dir)); let best = null;
  for (const m of mounts) if ((d === m.mount || d.startsWith(m.mount === '/' ? '/' : m.mount + '/')) && (!best || m.mount.length >= best.mount.length)) best = m;
  return isNfs(best) ? best : null;
}
module.exports = { parse, mountOf, nfsMounts: () => all().filter(isNfs), _all: all };
