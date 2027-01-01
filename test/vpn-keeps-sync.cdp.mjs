// Importing a VPN, closing Settings without saving it, or removing it must not switch off a sync
// that does not use it (WebDAV, NFS), nor the highlight of the destination being viewed.
//   run: KIND=webdav|nfs|vpn node test/vpn-keeps-sync.cdp.mjs   (own home, own screen)
// NetworkManager is a stand-in and the system bus is cut off: the real VPNs are never reached.
import fs from 'node:fs'; import path from 'node:path'; import net from 'node:net'; import { fileURLToPath } from 'node:url'; import { spawn } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9961), H = `/tmp/amelie-vpnsync-${PORT}`, D = `${H}/nas casa`, MOUNTS = `${H}/mounts`;
const EMPTY = !!process.env.EMPTY;   // no Samba data at all, and a VPN profile loaded: NFS must not lean on either
const sleep = ms => new Promise(r => setTimeout(r, ms)); let app, xv; const stop = () => { for (const c of [app, xv]) { try { process.kill(-c.pid, 'SIGKILL'); } catch (_) {} } }; process.on('exit', stop); setTimeout(() => { console.log('TIMEOUT'); process.exit(2); }, 85000);
fs.rmSync(H, { recursive: true, force: true }); for (const d of [`${H}/.local/share/amelie`, `${H}/vault/notes`, D]) fs.mkdirSync(d, { recursive: true });
const srv = net.createServer(s => s.destroy()); await new Promise(r => srv.listen(0, '127.0.0.1', r));
const mounts = on => fs.writeFileSync(MOUNTS, '/dev/sda1 / ext4 rw 0 0\n' + (on ? `nas.casa:/volume1/note ${D.replace(/ /g, '\\040')} nfs4 rw,addr=127.0.0.1,port=${srv.address().port} 0 0\n` : '')); mounts(true);
fs.writeFileSync(`${H}/vault/notes/uno.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nuno\n'); fs.writeFileSync(`${H}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: `${H}/vault`, encryption: { enabled: false } }));
const KIND = process.env.KIND || 'webdav', url = `http://127.0.0.1:${srv.address().port}/dav`;
const SET = `${H}/.local/share/amelie/settings.json`; fs.writeFileSync(SET, JSON.stringify({ language: 'en', sync: { enabled: true, twoway: { enabled: true, transport: { webdav: 'webdav', nfs: 'samba', vpn: 'vpn' }[KIND], intervalMinutes: 0, webdav: { url, username: 'u', password: 'p', remotePath: 'amelie/sync' }, smb: { host: '10.9.9.9', ip: '10.9.9.9', share: 's', username: 'u', password: 'p' }, smbLan: { kind: KIND === 'nfs' ? 'nfs' : '', nfsDir: KIND === 'nfs' ? D : '' } } } }));
fs.mkdirSync(`${H}/bin`); fs.writeFileSync(`${H}/bin/nmcli`, `#!/bin/sh\nL="${H}/nm"; echo "$*" >> "$L.log"\ncase " $* " in *" import "*) echo amelie:vpn > "$L"; echo "Connection 'amelie' (0) successfully added.";; *" delete "*) rm -f "$L";; *" --active "*) ;; *" show "*) cat "$L" 2>/dev/null;; *" edit "*) cat >/dev/null;; esac\nexit 0\n`, { mode: 0o755 }); fs.writeFileSync(`${H}/bin/pkexec`, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
if (EMPTY) { fs.mkdirSync(`${H}/.local/share/amelie/vpn`); fs.writeFileSync(`${H}/.local/share/amelie/vpn/amelie.ovpn`, 'client\ndev tun\nremote vpn.casa 1194 udp\n'); fs.writeFileSync(`${H}/.local/share/amelie/vpn/amelie-ovpn-meta.json`, '{"username":"u","hasPassword":true}'); }
xv = spawn('Xvfb', [`:${PORT % 500 + 100}`, '-screen', '0', '1400x900x24'], { detached: true, stdio: 'ignore' }); await sleep(500);
app = spawn(process.env.APP || `${REPO}/node_modules/electron/dist/electron`, [...(process.env.APP ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'], { cwd: REPO, detached: true, stdio: 'ignore', env: { ...process.env, HOME: H, XDG_CONFIG_HOME: `${H}/.config`, DISPLAY: `:${PORT % 500 + 100}`, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'disabled:', DBUS_SYSTEM_BUS_ADDRESS: 'disabled:', PATH: `${H}/bin:${process.env.PATH}`, AMELIE_TEST: '1', AMELIE_TEST_MOUNTS: MOUNTS, ELECTRON_RUN_AS_NODE: undefined } });
let t; for (let i = 0; i < 60 && !t; i++) { await sleep(400); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(x => /index\.html/.test(x.url)); } catch (_) {} }
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); let id = 0; const P = new Map(), errs = []; ws.onmessage = e => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description); P.get(m.id)?.(m.result); };
const send = (m, p = {}) => new Promise(r => { P.set(++id, r); ws.send(JSON.stringify({ id, method: m, params: p })); }); await send('Runtime.enable');
const ev = async x => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${x}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
const shot = async n => { if (process.env.SHOTS) fs.writeFileSync(`${process.env.SHOTS}/${n}.png`, Buffer.from((await send('Page.captureScreenshot')).data, 'base64')); };
let n = 0, bad = 0; const check = (w, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${w}${ok ? '' : '  ' + JSON.stringify(d)?.slice(0, 500)}`); };
const until = async x => { for (let i = 0; i < 40; i++) { if (await ev(x)) return true; await sleep(150); } return false; };
const click = async sel => { const r = await ev(`const e=document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({block:'nearest'}); const b=e.getBoundingClientRect(); return [b.x+b.width/2,b.y+b.height/2]`); for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: r[0], y: r[1], button: 'left', clickCount: 1 }); await sleep(250); };
const pick = async v => { await click(`#share-type-wrap .seg-toggle [data-v="${v}"]`); await sleep(300); };
const write = async (i, v) => { await ev(`const e=document.getElementById('${i}'); e.focus(); e.select()`); await send('Input.insertText', { text: v }); await sleep(350); };
const geo = () => ev(`return ['cfg-backup-folder','btn-sb-test-bottom','btn-save-remote','btn-test-twoway','manual-backup-block'].map(i=>{const r=document.getElementById(i).getBoundingClientRect();return [i,Math.round(r.x),Math.round(r.y)].join(' ')})`);
const vis = i => ev(`const e=document.getElementById('${i}'); return e.checkVisibility({visibilityProperty:true})`), note = () => ev(`return document.getElementById('nfs-note').textContent`), disk = () => JSON.parse(fs.readFileSync(SET, 'utf8')).sync;
const open = async () => { await ev(`openSettings()`); await sleep(400); await click('.tab-btn[data-tab="sync"]'); await click('#remote-kind-seg [data-remote="samba"]'); await sleep(500); };
await until(`return typeof openSettings==='function' && !!state.config`); await sleep(1500);
const OV = `${H}/viaggio.ovpn`, OVIN = `${H}/.local/share/amelie/vpn/amelie.ovpn`; fs.writeFileSync(OV, 'client\ndev tun\nremote vpn.example.com 1194 udp\n');
const carica = async () => { const o = await send('Runtime.evaluate', { expression: `document.getElementById('wg-file-input')` }); await send('DOM.setFileInputFiles', { files: [OV], objectId: o.result.objectId }); for (let i = 0; i < 40 && !/loaded/.test(await ev(`const t=document.getElementById('wstep4-title'); return t.offsetWidth?t.textContent:''`)); i++) await sleep(150); await sleep(500); };
const acceso = () => { const s = disk(); return [!!s.twoway.enabled, s.twoway.transport, !!s.enabled]; }, atteso = KIND !== 'vpn', stato = async (w) => { await sleep(900); const a = acceso(); check(`${w}: the ${KIND} sync is ${atteso ? 'still on' : 'off'}`, a[0] === atteso && (!atteso || (a[2] && a[1] === (KIND === 'nfs' ? 'samba' : 'webdav'))), a); };
const acceso0 = acceso(); check('to begin with it is on', acceso0[0], acceso0);
await open(); await carica(); check('the VPN is loaded', fs.existsSync(OVIN));
check('Remote share is still highlighted', await ev(`return document.querySelector('#remote-kind-seg [data-remote="samba"]').classList.contains('active')`)); await shot(KIND + '-importata');
await stato('VPN imported');
await ev(`closeSettings()`); await stato('Settings closed without saving it'); check('the unsaved VPN is gone', !fs.existsSync(OVIN));
if (atteso) {
  await open(); await carica(); await click('#remote-kind-seg [data-remote="webdav"]'); check('WebDAV takes the highlight, alone', await ev(`return [...document.querySelectorAll('#remote-kind-seg .active')].map(b=>b.dataset.remote).join()`) === 'webdav'); await ev(`closeSettings()`); await stato('closed while viewing WebDAV');
  await open(); check('reopened: the sync icon is there', await ev(`return $('btn-sync').style.display!=='none'`)); await carica(); await ev(`state._vpnStaged=false; return window.inkwell.wg.removeSyncConnection().then(()=>1)`); await stato('saved VPN removed'); await ev(`closeSettings()`); await stato('and closed again');
}
check('only the stand-in was asked', fs.readFileSync(`${H}/nm.log`, 'utf8').includes('import'));
check('no errors in the page', !errs.length, errs); stop(); srv.close(); await sleep(300); fs.rmSync(H, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
