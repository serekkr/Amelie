// Reads the words in the picture of a page (Tesseract, WebAssembly). A thread of its own: nothing
// waits for it, and nothing leaves the computer. In: { id, png }. Out: { id, words } or { id, error }.
// words: [text, left, top, width, height, last of its line] — 0..1 of the page; top and height are the line's.
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
const DIR = workerData.dir, LANGS = ['ita', 'eng'];
let ready = null;
async function start() {
  let mod = null;
  for (const core of ['tesseract-core-simd-lstm', 'tesseract-core-lstm']) {   // the second for older processors
    try { mod = await require(path.join(DIR, core + '.js'))({ wasmBinary: fs.readFileSync(path.join(DIR, core + '.wasm')), print() {}, printErr() {} }); break; }
    catch (e) { if (core === 'tesseract-core-lstm') throw e; }
  }
  for (const l of LANGS) mod.FS.writeFile(`./${l}.traineddata`, zlib.gunzipSync(fs.readFileSync(path.join(DIR, `${l}.traineddata.gz`))));
  const api = new mod.TessBaseAPI();
  if (api.Init(null, LANGS.join('+'), 1) === -1) throw new Error('init');
  api.SetVariable('tessedit_pageseg_mode', '3');
  return { mod, api };
}
function read({ mod, api }, png) {
  mod.FS.writeFile('/input', png);
  if (api.SetImageFile(1, 0) === 1) throw new Error('image');
  api.Recognize(null);
  const words = []; let W = 1, H = 1, line = null;
  for (const row of api.GetTSVText(0).split('\n')) {
    const c = row.split('\t'), [level, x, y, w, h] = [c[0], c[6], c[7], c[8], c[9]].map(Number);
    if (level === 1) { W = w || 1; H = h || 1; }
    else if (level === 4) { line = [y, h]; if (words.length) words.at(-1)[5] = 1; }
    else if (level === 5 && c[11]?.trim() && +c[10] >= 20) words.push([c[11].trim(), x / W, line[0] / H, w / W, line[1] / H, 0]);
  }
  mod.FS.unlink('/input');
  return words;
}
parentPort.on('message', async ({ id, png }) => {
  try { ready ||= start(); parentPort.postMessage({ id, words: read(await ready, png) }); }
  catch (e) { parentPort.postMessage({ id, error: String(e && e.message || e) }); }
});
