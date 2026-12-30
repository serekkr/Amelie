// Text of scanned PDF pages, so that they can be searched. What was read is kept in
// <vault>/.amelie-ocr/<fingerprint of the PDF>-<page>.json (.enc when the vault is encrypted): never in
// the sync or the backups, and safe to delete — it is read again when needed.
const fs = require('node:fs'), path = require('node:path');
const { Worker } = require('node:worker_threads');
const IDLE = 60 * 1000, UNUSED = 90 * 24 * 3600 * 1000;

module.exports = function createOcr({ root, key, locked, encrypt, decrypt }) {
  let worker = null, idle = null, last = 0; const waiting = new Map();
  const dir = () => {
    const packed = path.join(process.resourcesPath || '', 'tesseract');
    return fs.existsSync(packed) ? packed : path.join(__dirname, '../../vendor/tesseract');
  };
  function stop(why) {
    clearTimeout(idle);
    const w = worker; worker = null;
    for (const p of waiting.values()) p.reject(new Error(why || 'stopped'));
    waiting.clear();
    if (w) w.terminate();
  }
  function ask(png) {
    clearTimeout(idle);
    if (!worker) {
      const w = worker = new Worker(path.join(__dirname, 'ocrWorker.js'), { workerData: { dir: dir() } });
      w.unref();
      w.on('message', ({ id, words, error }) => {
        const p = waiting.get(id); waiting.delete(id);
        if (p) error ? p.reject(new Error(error)) : p.resolve(words);
        if (!waiting.size && worker === w) { clearTimeout(idle); idle = setTimeout(() => stop(), IDLE); idle.unref(); }   // its memory goes back
      });
      w.on('error', (e) => { if (worker === w) stop(e.message); });
      w.on('exit', () => { if (worker === w) stop('exit'); });
    }
    return new Promise((resolve, reject) => { const id = ++last; waiting.set(id, { resolve, reject }); worker.postMessage({ id, png }); });
  }
  const file = (name, k) => path.join(root(), name + (k ? '.enc' : '.json'));
  function name(print, page) {
    if (!/^[0-9a-f]{64}$/.test(print) || !Number.isInteger(page) || page < 1) throw new Error('Invalid page');
    return `${print}-${page}`;
  }
  return {
    cached(print, page) {
      const f = file(name(print, page), key());
      try {
        const text = fs.readFileSync(f, 'utf8'), k = key(), words = JSON.parse(k ? decrypt(text, k) : text);
        const now = new Date(); fs.utimesSync(f, now, now);
        return Array.isArray(words) ? words : null;
      } catch (_) { return null; }
    },
    async read(print, page, png) {
      const n = name(print, page), words = await ask(Buffer.from(png));
      if (!locked()) try {
        const k = key(), f = file(n, k), text = JSON.stringify(words);
        fs.mkdirSync(root(), { recursive: true, mode: 0o700 });
        fs.writeFileSync(f + '.tmp', k ? encrypt(text, k) : text, { mode: 0o600 }); fs.renameSync(f + '.tmp', f);
      } catch (e) { console.warn('[ocr] not kept', e && e.message); }
      return words;
    },
    /** The vault was encrypted, decrypted or got a new key: what is there no longer fits. */
    clear() { try { fs.rmSync(root(), { recursive: true, force: true }); } catch (_) {} },
    tidy() {
      let list = []; try { list = fs.readdirSync(root()); } catch (_) {}
      for (const f of list) try {
        const p = path.join(root(), f);
        if (/\.tmp$/.test(f) || ((key() || locked()) && /\.json$/.test(f)) || Date.now() - fs.statSync(p).mtimeMs > UNUSED) fs.unlinkSync(p);
      } catch (_) {}
    },
  };
};
