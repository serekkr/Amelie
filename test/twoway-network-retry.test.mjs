// "Sync failed" at 09:07 on 2026-12-21: the PC had just woken, DNS was not up yet
// (getaddrinfo EAI_AGAIN) and the next pass, 15 min later, went through. An automatic
// two-way pass that hits a NETWORK fault now retries (30 s, then 60 s) before it
// reports an error; any other fault, or a pass you pressed, reports at once; a pass
// that starts in the meantime cancels the waiting retry.
//
// Real SyncManager.runTwoway; the pass itself (_syncTwoway) and the window are stubs.
// The waits are shortened to milliseconds.
//
//   run: npm test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-netretry-'));
process.env.HOME = path.join(ROOT, 'home');
fs.mkdirSync(path.join(process.env.HOME, '.local', 'share', 'amelie'), { recursive: true });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { SyncManager } = require(path.join(HERE, '../src/sync/syncManager.js'));
Object.defineProperty(SyncManager, 'TWOWAY_RETRY_DELAYS_MS', { get: () => [40, 80] });

const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass: !!pass, detail });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const NOTES = path.join(ROOT, 'vault', 'notes');
fs.mkdirSync(NOTES, { recursive: true });
const CONF = path.join(ROOT, 'conf', 'settings.json');
fs.mkdirSync(path.dirname(CONF), { recursive: true });

// failures: list of messages to throw, one per pass, then success.
function mgr(failures) {
  const m = new SyncManager(NOTES, path.join(ROOT, 'vault', 'attachments'), CONF);
  m.config = { sync: { enabled: true, twoway: { enabled: true, transport: 'webdav', intervalMinutes: 15 } } };
  m.sent = []; m.passes = 0;
  m._setStatus = (status, error = null, meta = null) => { m.status = status; m.sent.push({ status, error, ...(meta || {}) }); };
  m._progress = () => {};
  m._vaultIsEmpty = () => false;
  m._saveTwowayReport = () => null;
  m._recordTwowayState = () => {};
  m._syncTwoway = async () => {
    const f = failures[m.passes++];
    if (f) throw new Error(f);
    return { uploaded: 1, downloaded: 0, deleted: 0, conflicts: 0 };
  };
  return m;
}
const errors = (m) => m.sent.filter(x => x.status === 'error');
const NET = 'Server irraggiungibile — file non trasferiti: 40';

// 1. Network fault once, then fine: no error at all, one retry.
{
  const m = mgr([NET]);
  const r = await m.runTwoway({ manual: false });
  check('auto + network fault → retrying, no error yet', r.retrying && !errors(m).length, JSON.stringify(r));
  await sleep(150);
  check('the retry ran and succeeded', m.passes === 2 && m.status === 'ok', `passes=${m.passes} status=${m.status}`);
  check('no "sync failed" was sent', errors(m).length === 0);
}
// 2. Network fault three times: two retries, then the error is shown.
{
  const m = mgr([NET, NET, NET]);
  await m.runTwoway({ manual: false });
  await sleep(40 + 80 + 150);
  check('after 2 retries → 3 passes', m.passes === 3, `passes=${m.passes}`);
  check('then exactly one error is shown', errors(m).length === 1 && m.status === 'error', JSON.stringify(m.sent.map(x => x.status)));
}
// 3. Not a network fault: error at once, no retry.
{
  const m = mgr(['Autenticazione fallita']);
  await m.runTwoway({ manual: false });
  await sleep(150);
  check('wrong password → error at once, no retry', m.passes === 1 && errors(m).length === 1);
}
// 4. Manual pass: error at once, no retry.
{
  const m = mgr([NET]);
  await m.runTwoway({ manual: true });
  await sleep(150);
  check('pressed Sync → error at once, no retry', m.passes === 1 && errors(m).length === 1);
}
// 5. A pass that starts while a retry waits cancels it.
{
  const m = mgr([NET]);
  await m.runTwoway({ manual: false });
  await m.runTwoway({ manual: true });     // e.g. the user presses Sync
  await sleep(150);
  check('a new pass cancels the waiting retry', m.passes === 2 && !m._twowayRetryTimer, `passes=${m.passes}`);
}
// 6. Samba texts count as network faults too.
check("Samba \"can't connect\" is a network fault", SyncManager._isNetworkFault("can't connect to 192.168.30.30"));
check('Samba "timed out" is a network fault', SyncManager._isNetworkFault('connection to x timed out'));
check('"Cartella non trovata" is not', !SyncManager._isNetworkFault('Cartella non trovata'));

let fail = 0;
for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + r.detail}`); if (!r.pass) fail++; }
console.log(`\n${results.length - fail}/${results.length} passed`);
fs.rmSync(ROOT, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
