// The one way Amelie opens a WebDAV connection.
//
// Redirects. The library follows them wherever they lead. A server that answers
// "go there" had the notes uploaded THERE and recorded as synced; on the next pass the
// real server did not have them, which reads as "deleted on the other computer", and
// they were removed from this one. With only the port changed the password went too
// (reproduced 01/01/2027). So: a redirect is followed only inside the same server, or
// from http to https on the same host; anything else stops the pass.
//
// Password. A saved password that can no longer be decrypted (keyring lost, settings
// copied from another computer) came back empty and was tried as such: a failed login
// on the server and a misleading "Authentication failed". It is its own error now.
const { createRequire } = require('module');

const REDIRECT_TEXT = 'Il server rimanda a un altro indirizzo';
const PASSWORD_TEXT = 'Password salvata non leggibile: scrivila di nuovo';
const MAX_HOPS = 5;

function sameServer(from, to) {
  if (from.origin === to.origin) return true;
  return from.protocol === 'http:' && to.protocol === 'https:' && from.hostname === to.hostname && !from.port && !to.port;
}

function guardedFetch(fetch) {
  return async (url, opts = {}) => {
    let at = new URL(url);
    for (let hop = 0; ; hop++) {
      const res = await fetch(at.href, { ...opts, redirect: 'manual' });
      if (![301, 302, 303, 307, 308].includes(res.status)) return res;
      const loc = res.headers.get('location');
      try { res.body?.destroy?.(); } catch (_) {}
      let to = null;
      try { to = new URL(loc, at); } catch (_) {}
      // 303 means "read the answer elsewhere": never the outcome of a WebDAV request.
      if (!loc || !to || res.status === 303 || hop >= MAX_HOPS || !sameServer(at, to) || typeof opts.body?.pipe === 'function') {
        const e = new Error(REDIRECT_TEXT);
        e.code = 'WEBDAV_REDIRECT';
        throw e;
      }
      at = to;
    }
  };
}

let _guarded = false;
function guard(lib) {
  if (_guarded || !lib.getPatcher) return;
  const fromLib = createRequire(require.resolve('webdav'));
  lib.getPatcher().patch('fetch', guardedFetch(fromLib('@buttercup/fetch').fetch));
  _guarded = true;
}

/** @param {string} baseUrl  @param {{username?:string,password?:*}} cfg  @param {(v:*)=>string} dec */
function openWebdav(baseUrl, cfg, dec) {
  const password = dec(cfg.password) || '';
  if (!password && cfg.password && typeof cfg.password === 'object') throw new Error(PASSWORD_TEXT);
  const lib = require('webdav');
  guard(lib);
  return lib.createClient(baseUrl, { username: cfg.username || '', password });
}

module.exports = { openWebdav, REDIRECT_TEXT, PASSWORD_TEXT };
