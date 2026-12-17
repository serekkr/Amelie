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

I built Amelie because I wanted a Markdown app that did everything I needed: notes, tasks, a PDF editor and drawings in one place, stored as plain files on my own machine, synced and backed up to my own server — over Samba, a VPN or WebDAV — and encrypted, without handing anything to a cloud I don't control.

<a href="https://www.buymeacoffee.com/serekkr" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="36" width="151"></a>

## See it in action

### Notes

Colour a note, widen the table columns, write with emoji, search, resize a photo from its corner.

<p align="center"><img src="docs/gifs/1-notes.gif" alt="Notes" width="860" /></p>

### ToDo

Add a task, tick it off, switch between board and list.

<p align="center"><img src="docs/gifs/2-todo.gif" alt="ToDo" width="860" /></p>

### PDF and drawings

Export a note to PDF with a live preview, mark up a PDF, sketch a diagram.

<p align="center"><img src="docs/gifs/3-pdf-and-draw.gif" alt="PDF and drawings" width="860" /></p>

### Sync and backup

Pick a destination, then sync and back up to your own server.

<p align="center"><img src="docs/gifs/4-sync-and-backup.gif" alt="Sync and backup" width="860" /></p>

### Android

The same notes and tasks on the phone. Not in the releases yet.

<p align="center"><img src="docs/gifs/5-android.gif" alt="Android" width="300" /></p>

## Features

- **Notes** — plain Markdown files in a folder you choose; no account, no telemetry
- **ToDo** — board and list view, due dates, reminders
- **PDF** — viewer and editor
- **Draw** — sketches and diagrams (Excalidraw)
- **Media** — audio and video player
- **Sync & backup** to your own remote shares — **Samba**, Samba over **VPN** (WireGuard / OpenVPN) or **WebDAV** (Nextcloud…)
- **Encryption** — the whole vault, AES-256-GCM + Argon2id
- **Import** from Obsidian · 11 themes · 7 languages · custom shortcuts

## Install

Download `amelie_<version>.run` from the [latest release](https://github.com/serekkr/Amelie/releases/latest):

```bash
bash amelie_*.run
```

Uninstall with `amelie --uninstall` — your notes are never touched.

## Built with

| | |
|---|---|
| App | Electron, vanilla JavaScript |
| Editor | CodeMirror |
| Markdown | marked, DOMPurify, highlight.js |
| PDF | pdf.js, pdf-lib |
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
