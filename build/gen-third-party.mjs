// Writes THIRD-PARTY-NOTICES.md (gitignored, packed into app.asar; runs as `prebuild`): every piece of other people's work that ships inside
// Amelie, with its copyright notice and full license text (serekkr 08/12/2026).
//
// - npm code bundled by esbuild (CodeMirror, Excalidraw and everything they pull in),
//   found by re-running the two bundles with a metafile;
// - npm production dependencies (node_modules inside app.asar);
// - files vendored as-is (marked, DOMPurify, highlight.js, pdf.js);
// - fonts (UI fonts and Excalidraw's), the bundled rsync and its libraries, the Go SMB
//   helper's modules — their texts live in build/third-party/.
//
//   run: node build/gen-third-party.mjs     (again after changing dependencies)
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TP = path.join(ROOT, 'build/third-party');
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').trim();
const tp = f => read(path.join(TP, f));

// ── npm packages ───────────────────────────────────────────────────────────────
const dirs = new Set();
const bundles = [
  ['build/cm-entry.js', {}],
  ['build/terminal-entry.js', {}],
  ['build/excalidraw-entry.js', { conditions: ['production'], define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.woff2': 'empty', '.png': 'empty', '.svg': 'empty' } }],
];
for (const [entry, extra] of bundles) {
  const r = await esbuild.build({ entryPoints: [path.join(ROOT, entry)], bundle: true, format: 'iife', write: false,
    metafile: true, outfile: '/dev/null/x.js', logLevel: 'silent', absWorkingDir: ROOT, ...extra });
  for (const f of Object.keys(r.metafile.inputs)) {
    const m = f.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/);
    if (m) dirs.add(path.resolve(ROOT, m[1]));
  }
}
try {
  execSync('npm ls --omit=dev --all --parseable', { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n').filter(d => d.includes('node_modules')).forEach(d => dirs.add(d.trim()));
} catch (e) { (e.stdout || '').split('\n').filter(d => d.includes('node_modules')).forEach(d => dirs.add(d.trim())); }
// Vendored copies of npm packages (shipped as plain files in src/renderer).
for (const p of ['marked', 'dompurify']) dirs.add(path.join(ROOT, 'node_modules', p));

const LIC_RE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;
const pkgs = new Map();
for (const d of dirs) {
  let pj; try { pj = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')); } catch { continue; }
  if (!pj.name || pj.name === 'amelie') continue;
  const key = pj.name + '@' + pj.version;
  if (pkgs.has(key)) continue;
  const lic = typeof pj.license === 'string' ? pj.license : (pj.license && pj.license.type) || (pj.licenses || []).map(l => l.type).join(' OR ') || 'see text';
  const files = fs.readdirSync(d).filter(f => LIC_RE.test(f)).sort();
  const text = files.map(f => read(path.join(d, f))).join('\n\n');
  const repo = typeof pj.repository === 'string' ? pj.repository : pj.repository && pj.repository.url;
  const author = typeof pj.author === 'string' ? pj.author : pj.author && pj.author.name;
  pkgs.set(key, { name: pj.name, version: pj.version, lic, text, author: author || '', repo: (repo || '').replace(/^git\+/, '').replace(/\.git$/, '') });
}
// Packages that publish no license file: the project's own file when we have it, else the
// standard text with the copyright holder named in package.json (the author, or the
// project's contributors).
const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
const OWN_FILE = { '@excalidraw/excalidraw': 'excalidraw.txt' };
for (const p of pkgs.values()) {
  if (p.text) continue;
  if (OWN_FILE[p.name]) { p.text = tp(OWN_FILE[p.name]); continue; }
  if (/^MIT$/i.test(p.lic)) {
    const holder = p.author || (p.name.startsWith('@radix-ui/') ? 'WorkOS' : `the ${p.name} contributors`);
    p.text = `MIT License\n\nCopyright (c) ${holder}\n\n${MIT_TEXT}`;
  }
}
const sorted = [...pkgs.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const noText = sorted.filter(p => !p.text);

// ── static parts ───────────────────────────────────────────────────────────────
const fontsDir = path.join(TP, 'fonts');
const fonts = fs.readdirSync(fontsDir).filter(f => f.endsWith('.txt')).sort().map(f => ({ name: f.replace(/\.txt$/, ''), text: read(path.join(fontsDir, f)) }));
const fence = t => '```\n' + t.replace(/```/g, "'''") + '\n```';

let out = `# Third-party notices

Amelie is MIT-licensed (see [LICENSE](LICENSE)). It ships with the work of many other
people, listed below with their copyright notices and license texts. Thank you all.

Generated by \`build/gen-third-party.mjs\` — ${sorted.length} npm packages, ${fonts.length + 3} fonts,
rsync and its libraries, and the Go modules of the SMB helper.

Electron and Chromium ship their own notices next to the app binary
(\`LICENSE.electron.txt\`, \`LICENSES.chromium.html\`).

## Contents

- [Bundled programs: rsync and libraries](#bundled-programs-rsync-and-libraries)
- [SMB helper (Go modules)](#smb-helper-go-modules)
- [Vendored files](#vendored-files)
- [Fonts](#fonts)
- [npm packages](#npm-packages)
- [License texts](#license-texts)

## Bundled programs: rsync and libraries

Amelie ships an unmodified **rsync 3.4.4** binary (used for local backups) with the
shared libraries it needs. rsync is free software under the **GNU GPL v3** (full text
below): you may redistribute and change it under those terms. Its complete source code is
available from the rsync project at https://download.samba.org/pub/rsync/src/rsync-3.4.4.tar.gz

| Component | Copyright | License |
|---|---|---|
| rsync 3.4.4 | © 1996–2026 Andrew Tridgell, Wayne Davison and others | GPL-3.0-or-later |
| libacl, libattr | © Andreas Gruenbacher and others | LGPL-2.1-or-later |
| libcrypto (OpenSSL 3) | © The OpenSSL Project Authors | Apache-2.0 |
| liblz4 | © Yann Collet | BSD-2-Clause |
| libxxhash | © Yann Collet | BSD-2-Clause |
| libzstd | © Meta Platforms, Inc. and affiliates | BSD-3-Clause |
| libz (zlib) | © Jean-loup Gailly and Mark Adler | Zlib |
| libpopt | © Red Hat Software | MIT |

<details><summary>rsync — COPYING</summary>

${fence(tp('rsync-COPYING.txt'))}
</details>

<details><summary>liblz4</summary>

${fence(tp('lz4.txt'))}
</details>

<details><summary>libxxhash</summary>

${fence(tp('xxhash.txt'))}
</details>

<details><summary>libzstd</summary>

${fence(tp('zstd.txt'))}
</details>

<details><summary>zlib</summary>

${fence(tp('zlib.txt'))}
</details>

<details><summary>libpopt</summary>

${fence(tp('popt.txt'))}
</details>

libacl/libattr: LGPL-2.1, libcrypto: Apache-2.0 — texts under [License texts](#license-texts).

## SMB helper (Go modules)

\`amelie-smb\` is Amelie's own Go program (MIT), built with these modules:

<details><summary>github.com/hirochachacha/go-smb2 v1.1.0 — BSD-2-Clause</summary>

${fence(tp('go-smb2.txt'))}
</details>

<details><summary>github.com/geoffgarside/ber v1.1.0 — BSD-3-Clause</summary>

${fence(tp('ber.txt'))}
</details>

<details><summary>golang.org/x/crypto — BSD-3-Clause</summary>

${fence(tp('x-crypto.txt'))}
</details>

## Vendored files

| File | Project | License |
|---|---|---|
| \`src/renderer/marked.min.js\` | marked | MIT (text in npm packages) |
| \`src/renderer/purify.min.js\` | DOMPurify 3.5.1 — © Cure53 and other contributors | Apache-2.0 or MPL-2.0 (text in npm packages) |
| \`src/renderer/highlight.min.js\` | highlight.js 11.9.0 | BSD-3-Clause |
| \`src/renderer/pdfjs/\` | pdf.js 6.5.438 — © Mozilla Foundation | Apache-2.0 |
| \`resources/node-pty/\` | node-pty 1.1.0 — © Christopher Jeffrey, Daniel Imms, Microsoft Corporation | MIT |
| \`resources/tesseract/\` | tesseract.js-core 6.1.2 (Tesseract OCR, Leptonica) — © Google Inc., the Tesseract and Leptonica authors, and the tesseract.js-core contributors | Apache-2.0, BSD-2-Clause (Leptonica) |
| \`resources/tesseract/*.traineddata.gz\` | Tesseract language data, Italian and English — © Google Inc. | Apache-2.0 |

<details><summary>node-pty</summary>

${fence(read(path.join(ROOT, 'vendor/node-pty/LICENSE')))}
</details>

<details><summary>Leptonica (inside tesseract.js-core)</summary>

${fence(tp('leptonica.txt'))}
</details>

<details><summary>highlight.js</summary>

${fence(tp('highlightjs.txt'))}
</details>

pdf.js: Apache-2.0 — text under [License texts](#license-texts).

## Fonts

The UI fonts and Excalidraw's drawing fonts are under the **SIL Open Font License 1.1**
(text under [License texts](#license-texts)) unless noted. Excalifont, Virgil and Xiaolai
are OFL-1.1 fonts distributed by the Excalidraw project (Excalifont © 2024 Excalidraw;
Xiaolai by LXGW, derived from Seto Font). Comic Shanns is under the MIT license (its text
below).

| Font | Copyright |
|---|---|
${fonts.map(f => `| ${f.name} | ${(f.text.split('\n').find(l => /copyright|©/i.test(l)) || '').replace(/\|/g, '/').trim()} |`).join('\n')}
| Excalifont | Copyright (c) 2024 by Excalidraw |
| Virgil | Excalidraw project |
| Xiaolai | LXGW (lxgw), based on Seto Font |

<details><summary>Font notices (full)</summary>

${fonts.map(f => `### ${f.name}\n\n${fence(f.text)}`).join('\n\n')}
</details>

## npm packages

| Package | Version | License |
|---|---|---|
${sorted.map(p => `| ${p.repo && /^https?:/.test(p.repo) ? `[${p.name}](${p.repo})` : p.name} | ${p.version} | ${p.lic} |`).join('\n')}

${sorted.map(p => `<details><summary>${p.name} ${p.version} — ${p.lic}</summary>\n\n${p.text ? fence(p.text) : `License: ${p.lic} (no license file in the package; standard text under [License texts](#license-texts)).`}\n</details>`).join('\n\n')}

## License texts

<details><summary>GNU General Public License v3.0</summary>

${fence(tp('GPL-3.0.txt'))}
</details>

<details><summary>GNU Lesser General Public License v2.1</summary>

${fence(tp('LGPL-2.1.txt'))}
</details>

<details><summary>Apache License 2.0</summary>

${fence(tp('Apache-2.0.txt'))}
</details>

<details><summary>SIL Open Font License 1.1</summary>

${fence(tp('OFL-1.1.txt'))}
</details>

<details><summary>MIT License (for packages that ship no license file)</summary>

${fence(`Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`)}
</details>
`;
fs.writeFileSync(path.join(ROOT, 'THIRD-PARTY-NOTICES.md'), out);
console.log(`THIRD-PARTY-NOTICES.md: ${sorted.length} npm packages (${noText.length} without a license file${noText.length ? ': ' + noText.map(p => p.name).join(', ') : ''}), ${fonts.length} font files, ${(out.length / 1024).toFixed(0)} KB`);
