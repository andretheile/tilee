// A page as the build leaves it, for a server that is to have one (SHELL_DIST_DIR).

import fs from 'node:fs/promises';
import path from 'node:path';
import { tempDir } from './folders.ts';

/** The folder of a built page: a small index.html, and these files. */
export async function builtPage(files: Record<string, string | Uint8Array> = {}): Promise<string> {
  const folder = await tempDir('tilee-page-');
  const all = { 'index.html': `<!doctype html><html><head><title>Tilee</title></head><body>${'<div></div>'.repeat(200)}</body></html>`, ...files };
  for (const [name, content] of Object.entries(all)) {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await fs.writeFile(path.join(folder, name), content);
  }
  return folder;
}
