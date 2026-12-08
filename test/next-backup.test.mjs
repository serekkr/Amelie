// "Next backup" on hover (serekkr 09/12/2026): SyncManager.nextBackupAt follows the same
// rules as the timers — daily/weekly at the set hour, interval mode on the timer's tick.
// No Electron, no real config: the manager is built with Object.create and fed a config.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { SyncManager } = require(path.join(HERE, '../src/sync/syncManager.js'));
const ok = []; const say = (n, p, d = '') => { ok.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : '  — ' + d}`); };
const z = n => String(n).padStart(2, '0');
const hm = t => { const d = new Date(t); return z(d.getHours()) + ':' + z(d.getMinutes()); };
const mk = (local, state = {}) => { const m = Object.create(SyncManager.prototype); m.config = { sync: { local } }; m._syncState = state; return m; };
const now = Date.now();
const inH = h => hm(now + h * 3600e3);
const dayMs = 86400e3;

// Daily, hour still to come today, never run → today at that hour
// (after 22:00 "in 2 hours" is tomorrow's clock time, already passed today → due now; check that instead)
const late = new Date(now).getHours() >= 22;
let m = mk({ enabled: true, path: '/x', intervalMinutes: 1440, dailyTime: inH(2) });
let r = m.nextBackupAt('local');
if (!late) say('daily, hour later today → today at that hour', r && Math.abs(r - (now + 2 * 3600e3)) < 61e3, new Date(r).toString());
else say('daily, never run, that clock time already passed today → now', r && Math.abs(r - now) < 61e3, new Date(r).toString());
// Daily, hour passed, already done today → tomorrow
m = mk({ enabled: true, path: '/x', intervalMinutes: 1440, dailyTime: inH(-2) }, { lastBackupAtLocal: new Date(now - 3600e3).toISOString() });
r = m.nextBackupAt('local');
say('daily, done today → tomorrow at that hour', r && Math.abs(r - (now - 2 * 3600e3 + dayMs)) < 61e3, new Date(r).toString());
// Daily, hour passed, not done → now
m = mk({ enabled: true, path: '/x', intervalMinutes: 1440, dailyTime: inH(-2) }, { lastBackupAtLocal: new Date(now - 30 * 3600e3).toISOString() });
r = m.nextBackupAt('local');
say('daily, passed and not done → now (runs within the minute)', r && r - now < 5e3, new Date(r).toString());
// Weekly, last run 2 days ago → 5 days from that day's slot
m = mk({ enabled: true, path: '/x', intervalMinutes: 10080, dailyTime: inH(-1) }, { lastBackupAtLocal: new Date(now - 2 * dayMs - 1800e3).toISOString() });
r = m.nextBackupAt('local');
const days = Math.round((r - now) / dayMs);
say('weekly, last run 2 days ago → in 5 days at the set hour', days === 5 && hm(r) === inH(-1), new Date(r).toString());
// Off → null
m = mk({ enabled: false, path: '/x', intervalMinutes: 1440, dailyTime: inH(2) });
say('destination off → none', m.nextBackupAt('local') === null);
// Hourly interval → next tick of the timer
m = mk({ enabled: true, path: '/x', intervalMinutes: 60 }); m._backupTimerStartedAt = now - 25 * 60e3;
r = m.nextBackupAt('local');
say('hourly → next timer tick (35 min)', r && Math.round((r - now) / 60e3) === 35, String((r - now) / 60e3));
// What-if (the dropdown row under the pointer): saved Daily, asking about Weekly, last run 2 days ago
{ const mm = mk({ enabled: true, path: '/x', intervalMinutes: 1440, dailyTime: inH(1) });
  mm._syncState = { lastBackupAtLocal: new Date(now - 2 * dayMs).toISOString() };
  const d = mm.nextBackupAt('local'), w = mm.nextBackupAt('local', { intervalMin: 10080 });
  say('what-if Weekly from a saved Daily → ~5 days later than Daily', d && w && Math.abs((w - d) / dayMs - 5) < 1.01, new Date(d) + ' / ' + new Date(w)); }
const bad = ok.filter(x => !x).length; console.log(`\n${ok.length - bad}/${ok.length} passed`); process.exit(bad ? 1 : 0);
