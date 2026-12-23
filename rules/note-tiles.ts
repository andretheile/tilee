// What a note has to do with a tile (note-pages.ts): the address that names the tile, the one thing in its
// contents that the note is about, and whether the tile says something else of that thing now. Apart from
// the reading of notes, so that a page in the browser can know it too: it imports nothing. bin/board has it
// repeated for the assistant.
//
//   tile:shifts                 a tile of the person's own
//   tile:@mia/plan              one that somebody else shares with them
//   tile:shifts#w51             the thing with the id `w51` in it
//   tile:shifts#w51~0f3a9c1e    the same, and what it held when the note was written, as its stamp
//
// A thing is an object with an `id` in a list: at the top of the contents, or in plain objects below it.
// The stamp says only whether the thing is the same as then. What it held is not kept anywhere.

export interface TileAddress {
  /** The tile's name, or `@owner/name`. */
  tile: string;
  thing: string | null;
  stamp: string | null;
}

const ADDRESS = /^tile:((?:@[a-z0-9][a-z0-9_-]{0,39}(?:@[a-z0-9_.-]{1,253}(?::[1-9][0-9]{0,4})?)?\/)?[a-z0-9][a-z0-9-]{0,39})(?:#([A-Za-z0-9._:-]{1,80})(?:~([0-9a-f]{8}))?)?$/;

/** The tile that a source or a link names, or null when it names none. */
export function tileIn(address: string | null): TileAddress | null {
  const [, tile, thing, stamp] = ADDRESS.exec(address ?? '') ?? [];
  return tile === undefined ? null : { tile, thing: thing ?? null, stamp: stamp ?? null };
}

export const tileAddressText = ({ tile, thing, stamp }: TileAddress): string => `tile:${tile}${thing === null ? '' : `#${thing}${stamp === null ? '' : `~${stamp}`}`}`;

export type Thing = Record<string, unknown>;

/** Objects inside objects are looked into for lists this deep, and a thing is told by what it holds this deep. */
const LISTS_DEEP = 3;
const THING_DEEP = 12;

const isObject = (value: unknown): value is Thing => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The thing with this id in a tile's contents; `gone` when there is none, `several` when it is not clear which. */
export function thingIn(data: unknown, id: string): Thing | 'gone' | 'several' {
  const found: Thing[] = [];
  const look = (value: unknown, depth: number): void => {
    if (Array.isArray(value)) {
      for (const item of value) if (isObject(item) && Object.hasOwn(item, 'id') && (typeof item.id === 'string' || typeof item.id === 'number') && String(item.id) === id) found.push(item);
    } else if (isObject(value) && depth < LISTS_DEEP) {
      for (const key of Object.keys(value)) look(value[key], depth + 1);
    }
  };
  look(data, 0);
  return found.length > 1 ? 'several' : (found[0] ?? 'gone');
}

/** The value as one text, whatever the order of its keys. */
function plain(value: unknown, depth = 0): string {
  if (depth > THING_DEEP) return '';
  if (Array.isArray(value)) return `[${value.map((one) => plain(one, depth + 1)).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${plain(value[key], depth + 1)}`).join(',')}}`;
  return JSON.stringify(value) ?? '';
}

/** What the thing holds, in eight characters: other ones as soon as anything in it is another. It hides nothing and proves nothing. */
export function stampOf(thing: Thing): string {
  const text = plain(thing);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}
