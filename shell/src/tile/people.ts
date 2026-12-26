// A tile that knows its people: who has it, and what they marked in it. Read once for all frames of the tile and kept as
// the hub changes it. What a frame marks in the person's name is told outside the frames too (MarkNotice.tsx).

import { t } from '../i18n/index.ts';
import { held } from '../parts/held.ts';
import { ask, hear, HubError, kept, whenMissed, whenSignedOut, type PeopleAnswer, type PeopleState, type TileMark } from '../server/index.ts';
import { parseWidgetRef } from '../shared/index.ts';
import { around, titleOf } from './around.ts';
import type { MarkAnswer, MarkChange, PeopleChange } from './data-source.ts';

type Hearer = (change: PeopleChange) => void;

/** Marks within this long of each other are told in one notice. */
const GATHER_MS = 10_000;

/** By data key; null for a refusal. */
const known = new Map<string, PeopleState | null>();
/** Counts the marks that came by themselves, and who signed out here: an answer that was asked for before may be without them, or somebody else's. */
let told = 0;
let turn = 0;
const hearers = new Map<string, Set<Hearer>>();

/** What the person's frames marked in their name lately. Gathered: one line per tile, counted. */
export interface Marked {
  /** When the last of it happened, by the page's clock (ms). */
  at: number;
  tiles: { key: string; title: string; set: number; cleared: number; clearedAll: number }[];
}

export const marked = held<Marked | null>(null);

/** Whose tile it is, for the hub; null on a board without accounts. */
function tileOf(key: string): { owner: string; tile: string } | null {
  const board = around().board();
  const ref = parseWidgetRef(key);
  const owner = ref ? ref.owner : board?.user;
  return owner && board?.mode === 'server' ? { owner, tile: ref ? ref.name : key } : null;
}

/**
 * The person's answer for a tile that wants to know its people, whether it may show their name. The tile's open frames, the
 * board, what others share and the settings' list follow.
 */
export async function answerPeople(key: string, answer: PeopleAnswer): Promise<void> {
  const tile = tileOf(key);
  if (!tile) return;
  await ask('PUT /api/people/{owner}/{tile}/answer', { ...tile, body: { answer } });
  await Promise.all([peopleAgain(key), around().refresh(), kept('GET /api/shared').again(), kept('GET /api/me/people').again()]);
}

export function ensurePeople(key: string): Promise<PeopleState | null> {
  return known.has(key) ? Promise.resolve(known.get(key) ?? null) : read(key);
}

async function read(key: string): Promise<PeopleState | null> {
  const tile = tileOf(key);
  const [asked, before] = [turn, told];
  // Refused (the tile does not know its people, or the person is not one of them), or not reachable.
  const people = tile && (await ask('GET /api/people/{owner}/{tile}', tile).catch(() => null));
  if (asked !== turn) return null;
  if (people && before !== told) return read(key);
  known.set(key, people);
  return people;
}

/** Asks again, and tells the open frames of the tile. */
async function peopleAgain(key: string): Promise<void> {
  const open = hearers.get(key);
  if (!open || open.size === 0) return void known.delete(key);
  const before = JSON.stringify(known.get(key) ?? null);
  const people = await read(key);
  // The frames hear only what changed (and each frame compares again with what it has).
  if (JSON.stringify(people) === before) return;
  for (const hearer of [...open]) hearer({ kind: 'all', people });
}

export function subscribePeople(key: string, hearer: Hearer): () => void {
  const all = hearers.get(key) ?? new Set();
  hearers.set(key, all.add(hearer));
  return () => all.delete(hearer);
}

function apply(key: string, markKey: string, marks: TileMark[]): void {
  told++;
  const people = known.get(key);
  if (people) {
    const next = { ...people.marks };
    if (marks.length > 0) next[markKey] = marks;
    else delete next[markKey];
    known.set(key, { ...people, marks: next });
  }
  for (const hearer of [...(hearers.get(key) ?? [])]) hearer({ kind: 'key', key: markKey, marks });
}

/** The person's own mark, set or cleared, or everyone's under a key (the owner). */
export async function mark(key: string, change: MarkChange): Promise<MarkAnswer> {
  const tile = tileOf(key);
  if (!tile) throw new HubError(t('This tile does not know its people here.'), 'no_people', 0, true);
  if (!('clear' in change)) {
    const { marks } = await ask('PUT /api/people/{owner}/{tile}/marks', { ...tile, body: { key: change.key, value: change.value } });
    apply(key, change.key, marks);
    note(key, 'set', 1);
    return { marks };
  }
  const kind = change.clear === 'all' ? 'clearedAll' : 'cleared';
  const all = change.clear === 'all' ? { all: true } : {};
  const body = change.keys ? { keys: change.keys, ...all } : { key: change.key, ...all };
  const answer = await ask('POST /api/people/{owner}/{tile}/marks/clear', { ...tile, body });
  if ('keys' in answer) {
    for (const [one, marks] of Object.entries(answer.keys)) apply(key, one, marks);
    note(key, kind, change.keys?.length ?? 1);
    return { marks: answer.keys[change.key] ?? [], keys: answer.keys };
  }
  apply(key, change.key, answer.marks);
  note(key, kind, 1);
  return { marks: answer.marks };
}

/** Gathers what a frame did in the person's name, for the notice outside the frames. */
function note(key: string, kind: 'set' | 'cleared' | 'clearedAll', n: number): void {
  const at = Date.now();
  const before = marked.get();
  const tiles = before && at - before.at < GATHER_MS ? before.tiles : [];
  const one = tiles.find((tile) => tile.key === key) ?? { key, title: titleOf(key), set: 0, cleared: 0, clearedAll: 0 };
  const more = { ...one, [kind]: one[kind] + n };
  marked.set({ at, tiles: tiles.includes(one) ? tiles.map((tile) => (tile === one ? more : tile)) : [...tiles, more] });
}

// One key's marks are others now, or something else of a tile that knows its people.
hear<{ ref: string; key?: string; marks?: TileMark[] }>('people', ({ ref, key, marks }) => {
  if (key !== undefined && marks) apply(ref, key, marks);
  else void peopleAgain(ref);
});
// Whoever left a tile's people hears its people anew (none).
hear('shared', () => {
  for (const key of [...known.keys()]) if (key.startsWith('@')) void peopleAgain(key);
});
whenMissed(() => {
  for (const key of [...known.keys()]) void peopleAgain(key);
});
whenSignedOut(() => {
  turn++;
  known.clear();
});
