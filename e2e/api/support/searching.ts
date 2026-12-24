// Tiles to be looked for, and what a search finds.

import type { Answer } from './world.ts';

export interface Searched {
  title: string;
  description?: string;
  from?: Record<string, unknown>;
}

// No starter has their words.
export const HIVES = { title: 'Hives', description: 'Honey, varroa mites and queens of each hive' };
export const GLUCOSE = { title: 'Insulin', description: 'Blood sugar readings and insulin doses' };
export const CHOIR = { title: 'Choir', description: 'Songs and rehearsals of the choir' };

/** A board with these tiles; the page of each has its title. */
export function tiles(all: Record<string, Searched & { page?: string }>): Record<string, string> {
  const files: Record<string, string> = { 'board.json': '{"version":1}', 'theme.json': '{"version":1}' };
  for (const [name, { page, ...words }] of Object.entries(all)) {
    files[`widgets/${name}/widget.json`] = JSON.stringify({ version: 1, size: { w: 4, h: 3 }, dataVersion: 1, ...words });
    files[`widgets/${name}/index.html`] = page ?? `<!doctype html><p>${words.title}</p>`;
  }
  return files;
}

/** What was found, in its order: one's own tiles by their names, entries of the library by their ids. */
export const found = (matches: { kind: string; widget: string; entry: { id: string } }[]): string[] => matches.map(({ kind, widget, entry }) => (kind === 'own' ? widget : entry.id));

export async function findsIn(asked: Promise<Answer<any>>): Promise<string[]> {
  const { status, body, text } = await asked;
  if (status !== 200) throw new Error(`${status}: ${text}`);
  return found(body.matches);
}
