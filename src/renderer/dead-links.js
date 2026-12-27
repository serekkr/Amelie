// "Clean up links" (serekkr 27/12/2026): take out of a note the links to photos, videos,
// audio and PDFs that no longer exist. It never deletes a file. One implementation for
// the desktop (main.js requires it) and for Android (a <script> before the bridge).
(function (root, make) {
  const api = make();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.AmelieDeadLinks = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MEDIA = /\.(png|jpe?g|gif|webp|svg|bmp|tiff?|mp3|wav|m4a|flac|aac|opus|wma|weba|mp4|webm|mkv|mov|m4v|avi|wmv|mpeg|pdf)$/i;
  // [label](attachments/…) with an optional ! before, "title" inside and {width=…} after.
  // One level of brackets inside the address: "photo (1).png".
  const LINK = /(!?)\[([^\]\n]*)\]\(((?:inkwell:\/\/)?attachments\/(?:[^()\s]|\([^()\s]*\))+)(?:[ \t]+"[^"\n]*")?\)(?:\{[^{}\n]*\})?/g;
  const ICONS = /^(?:📷|🎵|🎬|📎)?$/u;

  function refOf(url) {
    return url.replace(/^inkwell:\/\//, '').replace(/^attachments\//, '').replace(/#.*$/, '')
      .split('/').map((s) => { try { return decodeURIComponent(s); } catch (_) { return s; } }).join('/');
  }

  // `names`: every attachment there is, relative to attachments/, without .enc. A file with
  // the same name in another folder counts as present: better a link too many than a good one gone.
  function presence(names) {
    const base = new Set();
    for (const n of names) base.add(n.split('/').pop().normalize('NFC').toLowerCase());
    return (ref) => base.has(ref.split('/').pop().normalize('NFC').toLowerCase());
  }

  // Returns { text, removed: [ref…] }. Nothing but the links changes; code is never touched.
  function clean(text, isThere) {
    const removed = [];
    let fence = null;
    const out = [];
    for (const line of String(text).split('\n')) {
      const f = /^[ \t>]*(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r$/, ''));
      if (fence) {
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
        out.push(line); continue;
      }
      if (f && !(f[1][0] === '`' && f[2].includes('`'))) { fence = f[1]; out.push(line); continue; }
      if (/^(?: {4}|\t)/.test(line) || !line.includes('attachments/')) { out.push(line); continue; }
      const code = [];
      for (const m of line.matchAll(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g)) code.push([m.index, m.index + m[0].length]);
      let n = 0;
      const next = line.replace(LINK, (all, bang, label, url, at) => {
        const ref = refOf(url);
        if (!MEDIA.test(ref) || isThere(ref) || code.some(([a, b]) => at >= a && at < b)) return all;
        removed.push(ref); n++;
        // A text link keeps its words; a picture, an icon or the bare file name goes.
        return bang || ICONS.test(label.trim()) || label.trim() === ref.split('/').pop() ? '' : label;
      });
      if (n && !next.trim()) continue;      // the line held only the dead link
      out.push(next);
    }
    return { text: out.join('\n'), removed };
  }
  return { clean, presence };
});
