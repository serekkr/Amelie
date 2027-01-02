const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Core messages → UI language. `error` at the top of a result and one level down
// (results.samba.error, …); arrays are skipped (note lists can be thousands long).
let _trErr = null;
function _fixErr(v) {
  // Bytes of a file: Object.keys below would list them one by one (60 MB took 6 seconds,
  // and past ~130 MB it threw "Invalid array length": big PDFs did not open at all).
  if (!_trErr || !v || typeof v !== 'object' || Array.isArray(v) || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return v;
  const one = o => { if (o && typeof o.error === 'string' && o.error) { try { o.error = _trErr(o.error); } catch (_) {} } };
  one(v);
  for (const k of Object.keys(v)) { const x = v[k]; if (x && typeof x === 'object' && !Array.isArray(x)) one(x); }
  return v;
}
const invoke = (...a) => ipcRenderer.invoke(...a).then(_fixErr);

// This preload also runs in the frames of the main window (nodeIntegrationInSubFrames), for
// one of them only: terminal.html gets the shell's channel and nothing else. Every other
// frame gets nothing, and the notes page never gets the shell's channel. Its
// address (amelie-term://) keeps the notes page out of the frame.
const _isTop = window.top === window;
if (!_isTop && location.origin === 'amelie-term://app') {
  contextBridge.exposeInMainWorld('amelieTerminal', {
    open:   (o)            => ipcRenderer.invoke('term:open', o),
    write:  (id, data)     => ipcRenderer.send('term:write', id, data),
    drawn:  (id, n)        => ipcRenderer.send('term:drawn', id, n),
    resize: (id, c, r)     => ipcRenderer.send('term:resize', id, c, r),
    kill:   (id)           => ipcRenderer.send('term:kill', id),
    copy:   (text)         => ipcRenderer.send('term:copy', text),
    paste:  ()             => ipcRenderer.invoke('term:paste'),
    onData: (cb)           => ipcRenderer.on('term:data', (_, id, d) => cb(id, d)),
    onExit: (cb)           => ipcRenderer.on('term:exit', (_, id) => cb(id)),
  });
}

if (_isTop) contextBridge.exposeInMainWorld('inkwell', {
  // The page hands us its translator for the core's messages (many are written in Italian
  // in main/sync): every `error` coming back is shown in the UI language (serekkr 08/12/2026).
  setErrorTranslator: (fn) => { _trErr = typeof fn === 'function' ? fn : null; },
  // Debug (CM engine tracing) — appends a line to /tmp/amelie-cm-debug.log
  debugLog: (text) => invoke('debug:cmlog', text),
  // Real filesystem path of a dropped/selected File (Electron 32+ removed File.path;
  // this is the supported replacement — needed to detect a dropped folder reliably,
  // since webkitGetAsEntry is flaky for directories on Linux/Wayland).
  getPathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return ''; } },
  // Vault
  vault: {
    setup:            (opts)       => invoke('vault:setup', opts),
    browseFolder:     ()           => invoke('vault:browseFolder'),
    changePath:       (p)          => invoke('vault:changePath', p),
    importFolder:     (p)          => invoke('vault:importFolder', p),
    filterDirs:       (paths)      => invoke('vault:filterDirs', paths),
    importObsidian:   (p, dest, flat) => invoke('vault:importObsidian', p, dest, flat),
    restoreArchive:   (p, pass)    => invoke('vault:restoreArchive', p, pass),
    restoreFolder:    (p, pass)    => invoke('vault:restoreFolder', p, pass),
    pickRestore:      (what)       => invoke('vault:pickRestore', what),
    adoptEncryption:  (go)         => invoke('vault:adoptEncryption', go),
    getInfo:          ()           => invoke('vault:getInfo'),
    unlock:           (pass)       => invoke('vault:unlock', pass),
    autoUnlock:        ()           => invoke('vault:autoUnlock'),
    enableEncryption: (pass, algo, openPlaintext) => invoke('vault:enableEncryption', pass, algo, openPlaintext),
    disableEncryption:(pass)       => invoke('vault:disableEncryption', pass),
    changePassphrase: (old, nw)    => invoke('vault:changePassphrase', old, nw),
  },

  // VPN with Samba
  deps: {
    check:   ()           => invoke('deps:check'),
    install: (payload)    => invoke('deps:install', payload),
  },
  wg: {
    saveConf:             (confContent) => invoke('wg:saveConf', confContent),
    saveOvpn:             (payload)     => invoke('ovpn:saveConf', payload),
    updateOvpnCreds:      (payload)     => invoke('ovpn:updateCreds', payload),
    removeConf:           ()            => invoke('wg:removeConf'),
    getConf:              ()            => invoke('wg:getConf'),
    getRawConf:           ()            => invoke('wg:getRawConf'),
    status:               ()            => invoke('wg:status'),
    testTunnel:           (host)        => invoke('wg:testTunnel', { host }),
    testSmbWrite:         (cfg, purpose) => invoke('wg:testSmbWrite', cfg, purpose),
    handshake:            ()            => invoke('wg:handshake'),
    saveSyncConnection:   (cfg)         => invoke('wg:saveSyncConnection', cfg),
    removeSyncConnection: ()            => invoke('wg:removeSyncConnection'),
    removeVpnKeepSamba:   ()            => invoke('wg:removeVpnKeepSamba'),
    removeSambaOnly:      (scope)       => invoke('wg:removeSambaOnly', scope),
  },

  showItemInFolder: (relPath) => invoke('shell:showItemInFolder', relPath),
  // Previous versions of a note (src/main/versions.js)
  // Words in the picture of a scanned PDF page (src/main/ocr.js)
  ocr: {
    cached: (print, page)      => invoke('ocr:cached', print, page),
    read:   (print, page, png) => invoke('ocr:read', print, page, png),
  },
  versions: {
    list:    (rel)     => invoke('versions:list', rel),
    read:    (rel, id) => invoke('versions:read', rel, id),
    restore: (rel, id) => invoke('versions:restore', rel, id),
    info:    ()        => invoke('versions:info'),
    enable:  (on)      => invoke('versions:enable', on),
    keep:    (max)     => invoke('versions:keep', max),
    clear:   ()        => invoke('versions:clear'),
  },
  // Code and text files beside the notes (src/main/codeFiles.js)
  code: {
    read:   (rel)            => invoke('code:read', rel),
    write:  (rel, text, rev) => invoke('code:write', rel, text, rev),
    copy:   (from, to)       => invoke('code:copy', from, to),
    isName: (name)           => invoke('code:isName', name),
    watch:  (rel)            => ipcRenderer.send('code:watch', rel),
    onChanged: (cb)          => ipcRenderer.on('code:changed', (_, rel) => cb(rel)),
  },
  openFolderPath: (absPath) => invoke('shell:openFolderAbs', absPath),

  // Custom themes (<app-data>/themes): list CSS, create/delete a theme file
  themes: {
    list:       () => invoke('themes:list'),
    create:     () => invoke('themes:create'),
    edit:       (id) => invoke('themes:edit', id),
    delete:     (id) => invoke('themes:delete', id),
  },
  openExternal: (url) => invoke('shell:openExternal', url),
  pickFolder: (title, defaultPath) => invoke('dialog:pickFolder', title, defaultPath),
  // Show a native OS desktop notification (todo reminders) from the main process —
  // more reliable on Linux than the renderer's web Notification (no permission quirks).
  // todo: the task's file, handed back to onNotifTodoClicked when the notification is clicked.
  notifyShow: (title, body, todo) => invoke('notify:show', { title, body, todo }),
  onNotifTodoClicked: (cb) => ipcRenderer.on('notify:todoClicked', (_, file) => cb(file)),

  todo: {
    list:   ()                          => invoke('todo:list'),
    create: (bucket, text, due, alert, remind)  => invoke('todo:create', bucket, text, due, alert, remind),
    update: (bucket, file, t, due, alert, remind) => invoke('todo:update', bucket, file, t, due, alert, remind),
    move:   (file, from, to)            => invoke('todo:move', file, from, to),
    remove: (bucket, file)              => invoke('todo:delete', bucket, file),
    archive: (bucket, file)             => invoke('todo:archive', bucket, file),
    listArchive: ()                     => invoke('todo:listArchive'),
    restore: (file)                     => invoke('todo:restore', file),
  },

  // File system
  listNotes: () => invoke('fs:listNotes'),
  searchNotes: (q) => invoke('fs:searchNotes', q),
  readNote: (p) => invoke('fs:readNote', p),
  writeNoteNow: (p, c) => ipcRenderer.sendSync('fs:writeNoteNow', p, c),   // only while the window closes
  flushSession: () => ipcRenderer.send('session:flush'),
  writeNote: (p, c, opts) => invoke('fs:writeNote', p, c, opts),   // opts.keepModified: don't bump `modified`
  deleteNote: (p) => invoke('fs:deleteNote', p),
  undoDelete: () => invoke('fs:undoDelete'),   // put the last deleted note back
  createFolder: (p) => invoke('fs:createFolder', p),
  deleteFolder: (p, shown) => invoke('fs:deleteFolder', p, shown),
  folderAttachments: (p, shown) => invoke('fs:folderAttachments', p, shown),
  renameNote: (o, n) => invoke('fs:renameNote', o, n),
  exportWithFiles: (basePath, isFolder) => invoke('export:withFiles', basePath, isFolder),  // note/folder + its attachments → chosen folder

  // Export note → PDF (returns { ok, path } | { canceled } | { error })
  exportPdf: (name, html, opts) => invoke('note:exportPdf', name, html, opts),

  // Attachments
  attachmentExists: (rel) => invoke('attachment:exists', rel),
  saveAttachment: (name, buf) => invoke('attachment:save', name, buf),
  attachmentUsedBy: (name) => invoke('attachment:usedBy', name),   // notes that link it
  importAttachmentPath: (srcPath, name) => invoke('attachment:importPath', srcPath, name),
  showAttachmentInFolder: (name) => invoke('attachment:showInFolder', name),
  openAttachmentFile: (name) => invoke('attachment:openFile', name),
  // Copied file paths as the OS clipboard really sees them (a Promise: see main.js).
  readClipboardFilePaths: () => invoke('clipboard:file-paths'),
  // Base URL of the localhost media server (audio/video playback). Async: the
  // server is started by this very call, so the first one waits for the port.
  mediaBaseUrl: () => invoke('media:base-url'),
  readAttachment: (name) => invoke('attachment:readBinary', name),
  bakePdfAnnotations: (name, annots, formB64) => invoke('pdf:bakeAnnotations', name, annots, formB64),
  bakePdfAnnotationsAsNew: (name, annots, suffix, formB64) => invoke('pdf:bakeAnnotationsAsNew', name, annots, suffix, formB64),
  savePdfBytes: (name, b64) => invoke('pdf:savePdfBytes', name, b64),
  savePdfBytesAsNew: (name, b64, suffix) => invoke('pdf:savePdfBytesAsNew', name, b64, suffix),
  pickPdfImage: () => invoke('pdf:pickImage'),
  // A photo pasted onto a PDF page that arrived as a PATH, not as bytes.
  pdfImageFromPath: (p) => invoke('pdf:imageFromPath', p),
  pickPdfForMerge: () => invoke('pdf:pickPdf'),
  applyPdfPageOps: (name, plan, sources, opts) => invoke('pdf:applyPageOps', name, plan, sources, opts),
  compressPdf: (name, level, label) => invoke('pdf:compress', name, level, label),
  openAttachmentDialog: () => invoke('attachment:openDialog'),
  renameAttachment: (oldName, newName) => invoke('attachment:rename', oldName, newName),
  // file:// URL of a plaintext attachment (null when encrypted at rest) — lets a
  // player be served by Chromium itself instead of by a localhost socket.
  attachmentLocalUrl: (rel) => invoke('attachment:localUrl', rel),
  deleteAttachment: (name) => invoke('attachment:delete', name),
  cleanLinks: (approved) => invoke('notes:cleanLinks', approved),

  // Config & Sync
  readConfig: () => invoke('config:read'),
  writeConfig: (c) => invoke('config:write', c),
  readTreeOrder: () => invoke('tree-order:read'),
  writeTreeOrder: (o) => invoke('tree-order:write', o),
  readNoteColors: () => invoke('note-colors:read'),
  writeNoteColors: (o) => invoke('note-colors:write', o),
  triggerTwoway: () => invoke('sync:triggerTwoway'),
  syncReports: () => invoke('sync:reports'),
  syncReport: (id) => invoke('sync:report', id),
  getSyncState: () => invoke('sync:getState'),
  getNextBackup: (ov) => invoke('sync:nextBackup', ov || null),
  triggerBackup: () => invoke('sync:triggerBackup'),
  testLocalPath: (p) => invoke('sync:testLocalPath', p),
  nfs: { info: (dir) => invoke('nfs:info', dir), test: (o) => invoke('nfs:test', o) },
  testWebdav: (cfg) => invoke('sync:testWebdav', cfg),

  // Window controls
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  startMove: () => ipcRenderer.send('window:startMove'),
  vaultClose: () => ipcRenderer.send('vault:close'),

  // Detach a note into its own resizable window (movable to another screen).
  openDetached: (path, name, theme) => ipcRenderer.send('window:detach', { path, name, theme }),
  // Synchronous: tells main which note sits under a right-click BEFORE the
  // native context menu pops, so it can offer "Open in new window" for it.
  setCtxNoteTarget: (info) => ipcRenderer.sendSync('ctx:set-note-target', info),
  // Localized labels for the native context menu (built in main, which has no i18n).
  // Pushed by the renderer on startup and on every language change.
  setMenuLabels: (labels) => ipcRenderer.send('menu:labels', labels),

  // The terminal panel exists here (Linux x64 only: that is the one pty module shipped).
  hasTerminal: process.platform === 'linux' && process.arch === 'x64',

  // Platform info
  platform: process.platform,
  appVersion: () => invoke('app:getVersion'),
  latestRelease: () => invoke('updates:latest'),
  updates: {
    canInstall: () => invoke('updates:canInstall'),
    download: () => invoke('updates:download'),
    cancel: () => invoke('updates:cancel'),
    install: () => invoke('updates:install'),
    outcome: () => invoke('updates:outcome'),
    onProgress: (cb) => ipcRenderer.on('updates:progress', (_, p) => cb(p)),
  },

  // Events from main process
  onSyncStatus: (cb) => ipcRenderer.on('sync:statusUpdate', (_, data) => cb(_fixErr(data))),
  // Live progress of a sync/backup run, for the sidebar's status line.
  onSyncProgress: (cb) => ipcRenderer.on('sync:progress', (_, p) => cb(p)),
  // A two-way pass stopped before a mass delete: show the question, send the choice
  // ('delete' | 'restore' | 'cancel') back with answerMassDelete.
  onMassDelete: (cb) => ipcRenderer.on('sync:massDelete', (_, info) => cb(info)),
  answerMassDelete: (id, choice) => ipcRenderer.send('sync:massDeleteAnswer', { id, choice }),
  onEditorCmd:  (cb) => ipcRenderer.on('editor:cmd', (_, cmd) => cb(cmd)),
  // Fired when notes/folders change on disk from OUTSIDE the app (file manager, sync).
  onVaultChanged: (cb) => ipcRenderer.on('vault:treeChanged', () => cb()),
  // Fired when a ToDo file changes on disk from OUTSIDE the app (file manager, sync tool).
  onTodoChangedOnDisk: (cb) => ipcRenderer.on('todo:changedOnDisk', () => cb()),
});
