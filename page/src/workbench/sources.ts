// The sources that may publish tiles and sites into the account.

import { ask, kept, type MadeSource, type NewSource } from '../server/index.ts';

export const sources = kept('GET /api/sources');

/** Makes a source; resolves with its token, which the hub shows this once and the page keeps nowhere. */
export async function makeSource(source: NewSource): Promise<MadeSource> {
  const made = await ask('POST /api/sources', { body: source });
  await sources.load();
  return made;
}

/** Ends it: its token stops working at once. */
export async function endSource(id: string): Promise<void> {
  await ask('DELETE /api/sources/{id}', { id });
  await sources.load();
}
