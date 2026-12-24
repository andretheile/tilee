#!/usr/bin/env node
// pnpm dev: the hub with the page as it is in shell/src, which reloads in the browser as it changes. Vite serves
// the page at PUBLIC_ORIGIN (http://localhost:4400) and asks the hub for everything else (shell/vite.config.ts);
// the hub is compiled first and is behind it at HUB_PORT. Ctrl-C ends both, and when one ends the other does.
//
// The hub's own settings are as ever, such as MODE, DATA_DIR and WORKSPACE_DIR; PORT and WIDGET_PORT are where a
// browser finds the board and its tiles. TILEE_HUB names a program that is compiled already.

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = Number(process.env.PORT || 4400);
const WIDGET_PORT = Number(process.env.WIDGET_PORT || PORT + 1);
/** The one after the tiles' is the hot reload's. */
const RELOAD_PORT = WIDGET_PORT + 1;
const HUB_PORT = Number(process.env.HUB_PORT || RELOAD_PORT + 1);

let program = process.env.TILEE_HUB;
if (!program) {
  const compiled = spawnSync('cargo', ['build', '--locked', '--package', 'tilee-hub'], { cwd: ROOT, stdio: 'inherit' });
  if (compiled.error || compiled.status !== 0) {
    console.error(compiled.error ? `pnpm dev: cargo did not start (${compiled.error.message}). Is Rust installed (https://rustup.rs)?` : 'pnpm dev: the hub was not compiled');
    process.exit(1);
  }
  program = path.join(ROOT, 'target', 'debug', 'tilee-hub');
}

const parts = [
  spawn(program, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: String(HUB_PORT),
      WIDGET_PORT: String(WIDGET_PORT),
      PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN || `http://localhost:${PORT}`,
      WIDGET_ORIGIN: process.env.WIDGET_ORIGIN || `http://localhost:${WIDGET_PORT}`,
      // The document as it is written, in which the hub fills in what only it knows.
      SHELL_DIST_DIR: path.join(ROOT, 'shell'),
    },
  }),
  spawn(process.execPath, [path.join(ROOT, 'shell', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort'], {
    cwd: path.join(ROOT, 'shell'),
    stdio: 'inherit',
    env: { ...process.env, HUB: `http://localhost:${HUB_PORT}`, RELOAD_PORT: String(RELOAD_PORT) },
  }),
];

let ending = false;
function end(code) {
  if (ending) return;
  ending = true;
  process.exitCode = code;
  for (const part of parts) part.kill('SIGTERM');
}
for (const part of parts) {
  part.on('error', (error) => {
    console.error(`pnpm dev: ${error.message}`);
    end(1);
  });
  part.on('exit', (code) => end(code ?? 0));
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => end(0));
