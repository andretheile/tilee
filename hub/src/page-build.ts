// Which build of the page the hub serves. The page's `index.html` names the build's files by the
// hashes of their contents (Vite), so a hash of that file is the id of the whole build: a page with
// other code is another id. The hub writes the id into every page it serves (`<meta name="page-build">`),
// so that a page knows the build it is itself, and says the id it serves now on the event streams
// when a page connects: a page that was loaded from an earlier build learns there that it is old and
// asks the person to reload (shell/src/page-build.ts). A hub that restarts ends every stream, so every
// open page hears the id again when it is back.
//
// In dev mode Vite serves the page from its source, whose index.html is the one hashed; changes to the
// code reach an open page through Vite itself.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { HubConfig } from './config.ts';
import type { SseEvent } from './sse.ts';

/** The name of the page's meta element that holds the id. */
export const PAGE_BUILD_META = 'page-build';

/** The id of the page whose index.html is `html`. */
export function pageBuildOf(html: Uint8Array | string): string {
  return createHash('sha256').update(html).digest('base64url').slice(0, 16);
}

/** `html` with the meta element that names its build, written as the head's first element. */
export function withPageBuild(html: string, build: string): string {
  return html.replace('<head>', `<head>\n    <meta name="${PAGE_BUILD_META}" content="${build}" />`);
}

/** The index.html the hub serves the page from. */
function indexFile(config: HubConfig): string {
  return path.join(config.dev ? config.shellSourceDir : config.shellDistDir, 'index.html');
}

/** The id of the page the hub serves now; null while there is no page to serve (not built). */
export async function servedPageBuild(config: HubConfig): Promise<string | null> {
  try {
    return pageBuildOf(await fs.readFile(indexFile(config)));
  } catch {
    return null;
  }
}

/**
 * Sends the id of the page the hub serves on a stream that just opened, as its `build` event. Nothing
 * when there is no page to serve; `send` on a stream that ended meanwhile sends nothing.
 */
export function sendPageBuild(config: HubConfig, send: (event: SseEvent) => void): void {
  void servedPageBuild(config).then((id) => {
    if (id) send({ event: 'build', data: { id } });
  });
}
