// Which of the person's tiles a key is for that their AI asked them for: only where a tile of their own names it does it show.

import type { BoardResponse, WidgetManifest } from './shared/index.ts';

/** The names of the keys that a tile's scripts get. */
function keysOf({ refresh, connect, jobs }: WidgetManifest): string[] {
  return [refresh, connect, ...Object.values(jobs ?? {})].flatMap((script) => script?.secrets ?? []);
}

/** Where the scripts run that a key is for, and the tiles they belong to. */
export interface KeyPlace {
  /** The person's connector of that name; null for where their AI runs. */
  connector: string | null;
  tiles: string[];
}

/** For each place with a tile of the person's that names this key: usually one, and none for a key no tile names. */
export function keyPlaces(widgets: BoardResponse['widgets'], key: string): KeyPlace[] {
  const places: KeyPlace[] = [];
  for (const [name, { manifest }] of Object.entries(widgets)) {
    if (!keysOf(manifest).includes(key)) continue;
    const connector = manifest.runsAt?.connector ?? null;
    const place = places.find((one) => one.connector === connector);
    if (place) place.tiles.push(name);
    else places.push({ connector, tiles: [name] });
  }
  return places;
}
