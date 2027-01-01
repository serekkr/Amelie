<p align="center">
  <img src="assets/amelie.png" alt="Amelie" width="88" height="88" />
</p>

<p align="center">
  <img src="assets/hello-friend.gif" alt="Hello friend" width="620" />
</p>

<div align="center">

[![Version](https://img.shields.io/github/v/release/serekkr/Amelie?label=version&color=3fb950)](https://github.com/serekkr/Amelie/releases/latest)
![License](https://img.shields.io/badge/license-MIT-brightgreen)

</div>

## Project Goal

I built Amelie because I wanted a Markdown app that did everything I needed: notes, tasks, a PDF editor and drawings in one place, stored as plain files on my own machine, synced and backed up to my own server — over Samba, NFS, a VPN or WebDAV — and encrypted, without handing anything to a cloud I don't control.

<a href="https://www.buymeacoffee.com/serekkr" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="36" width="151"></a>

## See it in action

Notes, ToDo, PDFs, drawings, terminal, versioning, sync and backup, in a short video (2:56, with sound):



https://github.com/user-attachments/assets/bb3fcaaf-4fce-4d71-8e0c-370eb6a81027



And on Android:

<p align="center"><img src="docs/gifs/amelie-android.gif" alt="Amelie on Android: notes, earlier versions, shared links, PDF search, ToDo, sync and backup" width="300" /></p>

## Features

- **Notes** — plain Markdown files in a folder you choose; no account, no telemetry
- **ToDo** — board and list view, due dates, reminders
- **Versioning** — go back to an earlier version of a note: preview it, then restore it. You choose how many to keep per note; they stay on that device
- **Terminal** (Linux) — right-click a note or folder to open a terminal right there, inside Amelie
- **Code files** (Linux) — scripts and text files next to your notes, with syntax colors
- **PDF** — viewer, editor and text search, on scanned pages too (Linux; read on your computer, Italian and English)
- **Draw** — sketches and diagrams (Excalidraw)
- **Media** — audio and video player
- **Sync & backup** to your own remote shares — **Samba**, Samba over **VPN** (WireGuard / OpenVPN), **NFS** (Linux: a folder your system has already mounted; Android: directly) or **WebDAV** (Nextcloud…)
- **Encryption** — the whole vault, AES-256-GCM + Argon2id
- **Import** from Obsidian · 11 themes · 7 languages · custom shortcuts

## Install

**Linux** — download `amelie_<version>.run` from the [latest release](https://github.com/serekkr/Amelie/releases/latest):

```bash
bash amelie_*.run
```

Uninstall with `amelie --uninstall` — your notes are never touched.

**Android** — download `amelie_<version>.apk` from the same [latest release](https://github.com/serekkr/Amelie/releases/latest) and open it on your phone. Android may ask you to allow installing apps from your browser.

## Built with

| | |
|---|---|
| App | Electron, vanilla JavaScript |
| Editor | CodeMirror |
| Markdown | marked, DOMPurify, highlight.js |
| PDF | pdf.js, pdf-lib, Tesseract (scans) |
| Terminal | xterm.js, node-pty |
| Draw | Excalidraw |
| Sync | webdav, bundled SMB helper, WireGuard / OpenVPN |
| Encryption | Node crypto (AES-256-GCM), hash-wasm (Argon2id) |
| Packaging | electron-builder (AppImage) + `.run` installer |

```bash
npm install && npm start
```

Your notes can always be decrypted without Amelie: see [`recovery/`](recovery/).

## License

[MIT](LICENSE). Third-party components keep their own licenses; their notices ship with the app.
