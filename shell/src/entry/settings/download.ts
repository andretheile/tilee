// The account's tiles as one zip file, which the browser saves.

import { hubFetch } from '../../reach.ts';
import { errorFrom } from '../../request.ts';
import { signedOut } from '../../server/index.ts';
import { untilThere } from '../../workspace/index.ts';
import { session } from '../account.ts';

/** Hands `file` to the browser as a download named `name`; its address is let go a minute later. */
function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * The runner reads a board in a workspace, so a sleeping workspace is woken first; `from: 'hub'` takes what the hub holds
 * instead, which the page offers when the workspace cannot be reached. Resolves with how many files were left out; a refusal
 * throws its HubError (409 `workspace_unreachable` with its `reason` in `details`).
 */
export async function downloadTiles(from?: 'hub'): Promise<{ left: number }> {
  if (from !== 'hub' && !session.get().onHub) await untilThere();
  const res = await hubFetch('/api/me/export', {
    method: 'POST',
    headers: { Accept: 'application/zip, application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(from ? { from } : {}),
  });
  if (!res.ok) {
    const error = await errorFrom(res);
    if (error.status === 401) signedOut();
    throw error;
  }
  const file = await res.blob();
  // The hub names it after the handle and the day; the page keeps nothing of it.
  const name = /filename="([\w.-]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'tiles.zip'; // i18n-ignore: a file name
  saveFile(file, name);
  return { left: Number(res.headers.get('x-export-left')) || 0 };
}
