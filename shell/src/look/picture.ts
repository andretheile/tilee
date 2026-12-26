// The person's own picture for behind the tiles. Whether it shows is the theme's to say.

import { errorFrom } from '../request.ts';
import { hubFetch } from '../reach.ts';
import { ask, kept, useKept, type AssetsResponse } from '../server/index.ts';

const pictures = kept('GET /api/assets');

/** The page shows a person's board: from now on it knows their picture. */
export const loadPicture = (): Promise<void> => pictures.load();

export const usePicture = (): AssetsResponse['background'] => useKept(pictures).value?.background ?? null;

/** Sends a picture as it is: the hub decides by its bytes what it is. */
export async function uploadPicture(file: Blob): Promise<void> {
  const res = await hubFetch('/api/assets/background', {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'application/octet-stream', Accept: 'application/json' },
    body: file,
  });
  const refusal = res.ok ? null : await errorFrom(res);
  // Also where the hub refused it, as the person may be signed out by now: this request tells the page.
  await pictures.load();
  if (refusal) throw refusal;
}

export async function removePicture(): Promise<void> {
  await ask('DELETE /api/assets/background');
  pictures.change(() => ({ background: null }));
}
