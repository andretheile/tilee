// The starters as a hub gives and shows them, for tests that need one without a hub: from the program that
// also checks the gallery (crates/gallery), which `pnpm native` builds.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROGRAM = path.join(process.env.CARGO_TARGET_DIR ?? path.join(ROOT, 'target'), 'release', 'tilee-gallery');

/** What `tilee-gallery` says to these words, with `input` on its standard input. */
export function tileeGallery(words, input = '') {
  const { status, stdout, stderr, error } = spawnSync(PROGRAM, words, { input, encoding: 'utf8', maxBuffer: 2 ** 28 });
  if (error?.code === 'ENOENT') throw new Error(`${PROGRAM} is missing: pnpm native builds it`);
  if (error) throw error;
  if (status !== 0) throw new Error(`tilee-gallery ${words.join(' ')}: ${stderr.trim()}`);
  return stdout;
}

const said = new Map();

/**
 * Every starter by its name, with the dates of its examples as at the moment `at` (now, without one) where the
 * clock goes by `zone` (this machine's).
 */
export function starters({ at, zone = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
  const words = ['starters', '--zone', zone, ...(at ? ['--at', at.toISOString()] : [])];
  const key = words.join(' ');
  if (!said.has(key)) said.set(key, tileeGallery(words));
  return JSON.parse(said.get(key));
}
