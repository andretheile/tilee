// Changes of tiles that the assistant, a routine or a tile's own reader proposed: they wait on the hub, and only a press
// of the person's puts one into its tile (Proposed.tsx).

import { t } from '../i18n/index.ts';
import { ask, hear, kept, type ProposedContents, whenSignedOut } from '../server/index.ts';
import { toChat } from '../parts/to-chat.ts';
import { conversationMode } from '../shared/index.ts';
import { readFile } from './file-reading.ts';

/** How they stand. */
export const proposals = kept('GET /api/proposed');

let asking: Promise<void> | null = null;

/** Asks how they stand now: an answer in the chat may show one that the page does not know yet. Several asks at once are one. */
export function loadProposals(): Promise<void> {
  return (asking ??= proposals.load().finally(() => (asking = null)));
}

/** An answer to one, and how they all stand then; also after a refusal, which means that it stands otherwise than the page showed. */
async function answer(how: () => Promise<{ proposed: ProposedContents[] }>): Promise<void> {
  try {
    const now = await how();
    proposals.change(() => now);
  } catch (failure) {
    await proposals.load();
    throw failure;
  } finally {
    void kept('GET /api/notices').again();
  }
}

/** The person takes it over. */
export const takeProposed = (id: number): Promise<void> => answer(() => ask('POST /api/proposed/{id}/take', { id: String(id) }));

/** Puts back what was in the tile before one that was taken over; `otherVersion`: also in another form than the tile reads now. */
export const undoProposed = (id: number, otherVersion: boolean): Promise<void> => answer(() => ask('POST /api/proposed/{id}/undo', { id: String(id), body: otherVersion ? { otherVersion } : {} }));

/** The person does not want it, or has it read once more. */
export const closeProposed = (id: number, how: 'no' | 'again'): Promise<void> => answer(() => ask('POST /api/proposed/{id}/close', { id: String(id), body: { answer: how } }));

/**
 * Its tile changed since: the person asks for it to be read once more. What the tile's own reader made, it reads again
 * itself, and what comes of that takes the place of this one. Else whoever proposed it reads it again.
 */
export async function readProposedAgain(made: ProposedContents): Promise<void> {
  if (made.reader) return readFile({ tile: made.tile, name: made.from, given: null, again: made }, () => Promise.resolve({ proposal: made.id }));
  await askForItAgain(made);
}

/**
 * Whoever proposed it reads it once more: the routine, else the chat that it came from, or the assistant's when that one is
 * gone. The chat then shows it. What is asked are fixed words, which quote nothing of what was read.
 */
export async function askForItAgain({ id, tile, conversation, routine }: ProposedContents): Promise<void> {
  if (routine) await ask('POST /api/routines/{id}/run', { id: routine });
  const isThere = conversationMode(conversation) === 'assistant' && kept('GET /api/chat/tiles').get().value?.tileChats.some((chat) => chat.conversation === conversation);
  const at = !routine && isThere ? conversation : 'assistant';
  if (!routine) await toChat.send(t('The tile {name} changed before I took your change over. Read it from the same source again, and propose it for the tile as it is now.', { name: tile }), at);
  await closeProposed(id, 'again');
  toChat.open(at);
}

/** What is in a tile changed: what was proposed for it, or taken over in it, may stand otherwise now. */
const MOVED_MS = 200;
let soon: number | undefined;
function moved(tile: string): void {
  if (!proposals.get().value?.proposed.some((one) => one.tile === tile && (one.state === 'open' || one.undo))) return;
  window.clearTimeout(soon);
  soon = window.setTimeout(() => void proposals.again(), MOVED_MS);
}
hear<{ name: string }>('data', ({ name }) => moved(name));
hear<{ ref: string }>('shared-data', ({ ref }) => moved(ref));
whenSignedOut(() => window.clearTimeout(soon));
