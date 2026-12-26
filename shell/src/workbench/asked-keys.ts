import type { ChatMessage, BoardResponse } from '../server/index.ts';
import type { WidgetManifest } from '../shared/index.ts';

/** The names of the keys that a tile's scripts get. */
const keysOf = ({ refresh, connect, jobs }: WidgetManifest): string[] => [refresh, connect, ...Object.values(jobs ?? {})].flatMap((script) => script?.secrets ?? []);

/** Where the scripts run that a key is for, and the tiles they belong to. */
export interface AskedAt {
  /** The person's connector of that name; null for where their AI runs. */
  connector: string | null;
  tiles: string[];
}

/** For each place with a tile of the person's that names this key: usually one, and none for a key no tile names. */
export function keyPlaces(widgets: BoardResponse['widgets'], key: string): AskedAt[] {
  const places: AskedAt[] = [];
  for (const [name, { manifest }] of Object.entries(widgets)) {
    if (!keysOf(manifest).includes(key)) continue;
    const connector = manifest.runsAt?.connector ?? null;
    const place = places.find((one) => one.connector === connector);
    if (place) place.tiles.push(name);
    else places.push({ connector, tiles: [name] });
  }
  return places;
}

/** No later message of the conversation asks for the same key: this one has the field. */
export const asksLast = (messages: readonly ChatMessage[], { id }: ChatMessage, key: string): boolean => messages.findLast(({ role, keys }) => role === 'agent' && keys?.includes(key))?.id === id;
