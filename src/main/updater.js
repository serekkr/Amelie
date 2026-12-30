// "Update now" in About: download the new release, verify it, install it, reopen.
//
// Nothing here runs on its own: only the button starts it. The page can only say "go":
// what is downloaded, and from where, is decided here from GitHub's own answer. The file
// is installed only if its SHA-256 is the one GitHub publishes for it.
// The installer runs AFTER Amelie has exited: replacing the files of a running app breaks
// everything it loads later. A small shell waits for the exit, installs and reopens.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, ipcMain } = require('electron');
const { shellEnv } = require('./terminal');

const HOME_DIR = path.join(os.homedir(), '.local', 'share', 'amelie');
const DIR = path.join(HOME_DIR, 'update');
const RESULT = path.join(DIR, 'result.json');
const MAX = 1024 * 1024 * 1024;

// A test may stand in for GitHub, from this machine only.
const TEST = process.env.AMELIE_TEST === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.AMELIE_TEST_UPDATE || '')
  ? process.env.AMELIE_TEST_UPDATE : null;

const nums = (v) => String(v).split('.').map(Number);
const newer = (a, b) => { const x = nums(a), y = nums(b); for (let i = 0; i < 4; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; } return false; };

/** The installer of a release, or null unless it is exactly the file we publish, with its digest. */
function pickInstaller(j) {
  const version = String(j?.tag_name || '').replace(/^v/i, '');
  if (!/^\d+(\.\d+){1,3}$/.test(version)) return null;
  const name = `amelie_${version}.run`, url = `https://github.com/serekkr/Amelie/releases/download/v${version}/${name}`;
  const a = (Array.isArray(j.assets) ? j.assets : []).find((x) => x?.name === name && x.browser_download_url === url);
  const sha = /^sha256:([0-9a-f]{64})$/.exec(a?.digest || '')?.[1];
  return sha && Number.isSafeInteger(a.size) && a.size > 0 && a.size <= MAX ? { version, name, url, sha, size: a.size } : null;
}

const allowed = (u) => { try { const x = new URL(u); return TEST ? x.origin === TEST : x.protocol === 'https:' && (x.hostname === 'github.com' || x.hostname === 'api.github.com' || x.hostname.endsWith('.githubusercontent.com')); } catch { return false; } };

/** GET, following redirects only to GitHub's own hosts. */
function get(url, headers, signal, hops = 5) {
  return new Promise((resolve, reject) => {
    if (!allowed(url)) return reject(new Error('address'));
    const req = require(url.startsWith('https:') ? 'https' : 'http').get(url, { headers: { 'User-Agent': 'Amelie', ...headers }, signal, timeout: 30000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (!hops) return reject(new Error('redirects'));
        return resolve(get(new URL(res.headers.location, url).href, headers, signal, hops - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('http ' + res.statusCode)); }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function latest(signal) {
  const res = await get((TEST || 'https://api.github.com') + '/repos/serekkr/Amelie/releases/latest', { Accept: 'application/vnd.github+json' }, signal);
  let buf = ''; res.setEncoding('utf8');
  for await (const c of res) { buf += c; if (buf.length > 256 * 1024) throw new Error('answer too long'); }
  return pickInstaller(JSON.parse(buf));
}

/** Only the copy the .run put in place can be replaced by a .run. */
function installed() {
  try { return process.platform === 'linux' && process.arch === 'x64' && app.isPackaged && fs.realpathSync(process.execPath).startsWith(fs.realpathSync(path.join(HOME_DIR, 'app')) + path.sep); }
  catch { return false; }
}

let job = null;      // { abort } while downloading
let ready = null;    // { version, file } once verified
let armed = false;   // the user said yes: install as soon as Amelie has exited

async function download(send) {
  if (!installed()) return { error: 'unsupported' };
  if (job) return { error: 'busy' };
  if (ready && fs.existsSync(ready.file)) return { ok: true, version: ready.version };
  const ctl = new AbortController(); job = ctl;
  let part = null;
  try {
    const r = await latest(ctl.signal);
    if (!r) return { error: 'unverified' };
    if (!newer(r.version, app.getVersion())) return { error: 'current' };
    fs.rmSync(DIR, { recursive: true, force: true });
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    // The installer, the package it unpacks, the new copy beside the old one.
    const st = fs.statfsSync(DIR);
    if (st.bavail * st.bsize < r.size * 5) return { error: 'space' };
    const file = path.join(DIR, r.name); part = file + '.part';
    const res = await get(TEST ? r.url.replace('https://github.com', TEST) : r.url, {}, ctl.signal);
    const hash = crypto.createHash('sha256'), out = await fs.promises.open(part, 'wx', 0o600);
    let got = 0, told = 0;
    try {
      for await (const c of res) {
        got += c.length;
        if (got > r.size) throw new Error('longer than announced');
        hash.update(c); await out.writeFile(c);
        if (Date.now() - told > 200) { told = Date.now(); send({ got, size: r.size }); }
      }
      await out.sync();
    } finally { await out.close(); }
    if (got !== r.size || hash.digest('hex') !== r.sha) return { error: 'unverified' };
    fs.renameSync(part, file);
    send({ got, size: r.size });
    ready = { version: r.version, file };
    return { ok: true, version: r.version };
  } catch (e) {
    console.error('[update]', e.message);
    return { error: ctl.signal.aborted ? 'cancelled' : e.code === 'ENOSPC' ? 'space' : 'network' };
  } finally {
    job = null;
    if (part) { try { fs.rmSync(part, { force: true }); } catch {} }
  }
}

// $1 = Amelie's pid, $2 = installer, $3 = result file, $4 = version, $5 = launcher, $6 = log
const HELPER = `
for i in $(seq 1200); do kill -0 "$1" 2>/dev/null || break; sleep 0.25; done
if kill -0 "$1" 2>/dev/null; then exit 1; fi
bash "$2" -y --no-deps >"$6" 2>&1 </dev/null; code=$?
rm -f "$2"
printf '{"version":"%s","code":%d}' "$4" "$code" >"$3"
exec "$5" >/dev/null 2>&1 </dev/null
`;
function runInstaller() {
  if (!armed || !ready) return;
  armed = false;
  const env = shellEnv();
  for (const k of ['TERM', 'COLORTERM', 'TERM_PROGRAM']) if (process.env[k] === undefined) delete env[k]; else env[k] = process.env[k];
  if (TEST) env.AMELIE_TEST = '1';
  spawn('/bin/bash', ['-c', HELPER, 'amelie-update', String(process.pid), ready.file, RESULT, ready.version,
    path.join(os.homedir(), '.local', 'bin', 'amelie'), path.join(DIR, 'install.log')],
  { detached: true, stdio: 'ignore', cwd: os.homedir(), env }).unref();
}

/** What the last update did, once: { version, ok } or null. Also clears what a crash left behind. */
function outcome() {
  if (!installed() || job || ready) return null;
  let r = null;
  try { r = JSON.parse(fs.readFileSync(RESULT, 'utf8')); } catch {}
  try {
    if (r) {
      const ok = r.code === 0 && r.version === app.getVersion();
      if (ok) fs.rmSync(DIR, { recursive: true, force: true }); else fs.rmSync(RESULT, { force: true });   // a failure keeps its log
      return { version: String(r.version), ok };
    }
    if (Date.now() - fs.statSync(DIR).mtimeMs > 3600e3) fs.rmSync(DIR, { recursive: true, force: true });
  } catch {}
  return null;
}

function setupUpdater() {
  const mine = (e) => e.senderFrame === e.sender.mainFrame;
  ipcMain.handle('updates:canInstall', () => installed());
  ipcMain.handle('updates:outcome', () => outcome());
  ipcMain.handle('updates:download', (e) => mine(e) ? download((p) => { try { e.sender.send('updates:progress', p); } catch {} }) : { error: 'unsupported' });
  ipcMain.handle('updates:cancel', () => { job?.abort(); });
  ipcMain.handle('updates:install', (e) => {
    if (!mine(e) || !ready || !fs.existsSync(ready.file)) return false;
    armed = true;
    setImmediate(() => app.quit());
    return true;
  });
  app.on('before-quit', () => { job?.abort(); });
  app.on('quit', runInstaller);
  return { isArmed: () => armed, testBase: TEST };
}

module.exports = { setupUpdater, pickInstaller, newer };
