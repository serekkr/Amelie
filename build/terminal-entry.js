// xterm.js for the terminal panel. Bundled to src/renderer/vendor/xterm.bundle.{js,css}
// (see `npm run build:terminal`), loaded only by terminal.html.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
window.AmelieXterm = { Terminal, FitAddon };
