// "Clean up links": only dead links go, everything else stays byte for byte.
//   run: node test/dead-links.test.mjs
import { createRequire } from 'node:module';
const { clean, presence } = createRequire(import.meta.url)('../src/renderer/dead-links.js');
const there = presence(['images/ok.png', 'pdf/Foto (1).pdf', 'images/àccento.png', 'old/moved.jpg']);
let bad = 0; const eq = (name, src, want, n) => { const r = clean(src, there); const ok = r.text === want && r.removed.length === n; if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : JSON.stringify(r)); };
const same = (name, s) => eq(name, s, s, 0);
same('a good picture', 'a ![📷](attachments/images/ok.png){width=300} b');
same('brackets in the name', '[📎](attachments/pdf/Foto%20(1).pdf)');
same('accents, either form', '![x](attachments/images/' + encodeURIComponent('àccento.png'.normalize('NFD')) + ')');
same('the file moved to another folder', '![x](attachments/images/moved.jpg)');
same('plain text address (Heist.md)', '* On accessing /attachments/config.txt (enumerated)');
same('not a media file', '[c](attachments/config.txt)');
same('web link', '[c](https://x.it/attachments/images/gone.png)');
same('fenced code', '```\n![x](attachments/images/gone.png)\n```');
same('nested fence', '````\n```\n![x](attachments/images/gone.png)\n````');
same('inline code', 'use `![x](attachments/images/gone.png)` so');
same('indented code', '    ![x](attachments/images/gone.png)');
same('CRLF and trailing spaces', 'a  \r\n\r\n  b\t\r\n');
eq('dead picture inline', 'a ![📷](attachments/images/gone.png){width=300} b', 'a  b', 1);
eq('dead picture on its own line', 'a\n![📷](inkwell://attachments/images/gone.png)\nb', 'a\nb', 1);
eq('dead PDF with words keeps the words', 'see [the contract](attachments/pdf/gone.pdf).', 'see the contract.', 1);
eq('dead PDF with icon goes', 'x [📎](attachments/pdf/gone.pdf)', 'x ', 1);
eq('table row stays a row', '| ![📷](attachments/images/gone.png) | b |', '|  | b |', 1);
eq('dead and good together', '![a](attachments/images/gone.png)![b](attachments/images/ok.png)', '![b](attachments/images/ok.png)', 1);
eq('after a closed fence', '```\nx\n```\n![a](attachments/images/gone.png)\nz', '```\nx\n```\nz', 1);
eq('CRLF line', 'a\r\n![a](attachments/images/gone.png)\r\nb', 'a\r\nb', 1);
{ const t = Date.now(); clean('[a](attachments/x.png){'.repeat(2e4), () => false); const ms = Date.now() - t; if (ms > 1000) bad++; console.log(`${ms > 1000 ? 'FAIL' : 'PASS'}  a hostile 460 KB note does not stall it (${ms} ms)`); }
console.log(bad ? bad + ' failed' : 'all passed'); process.exit(bad ? 1 : 0);
