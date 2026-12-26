// Taking an entry or a starter, and updating a tile that was taken: the workspace does it, or the hub for a board that
// lives there. One at a time.

import { language } from '../i18n/index.ts';
import { store } from '../parts/store.ts';
import { HubError } from '../request.ts';
import { askOnce, outcomeOf, whenSignedOut, type TakeRequest, type TakeResponse, type TileUpdateRequest } from '../server/index.ts';
import type { TriggerOutcome } from '../shared/index.ts';
import type { Surroundings } from './surroundings.ts';

/** The packages of a project are installed before the tile comes, for up to the hub's twenty minutes. */
const INSTALLING_MS = 22 * 60_000;

const taking = store(false);
whenSignedOut(() => taking.set(false));

/** Whether a take or an update of this page is on its way: every button for one waits. */
export const useTaking = taking.use;

/** While one waits, another is refused here as the hub would refuse it. */
async function alone<T>(take: () => Promise<T>): Promise<T> {
  // i18n-ignore: never shown, take_pending has the page's sentence
  if (taking.get()) throw new HubError('a take is under way', 'take_pending', 409);
  taking.set(true);
  try {
    return await take();
  } finally {
    taking.set(false);
  }
}

/** What the workspace says in the end; `without` is said when it says nothing. */
async function ended({ trigger, project }: Pick<TakeResponse, 'trigger' | 'project'>, onInstalling: (() => void) | undefined, without: Pick<TriggerOutcome, 'type' | 'entry' | 'widget'>): Promise<TriggerOutcome> {
  const installs = project === 'installing';
  if (installs) onInstalling?.();
  return (await outcomeOf(trigger, installs ? INSTALLING_MS : undefined)) ?? { id: trigger, ok: false, message: '', ...without };
}

type Board = Pick<Surroundings, 'refreshBoard'>;

/**
 * Takes the entry in the version that the person saw, in the page's language as it was shown. The answer is how it
 * went, with the name of the copy as `widget`. `onInstalling`: the packages of its project are installed first.
 */
export const takeEntry = ({ refreshBoard }: Board, id: string, body: TakeRequest, onInstalling?: () => void): Promise<TriggerOutcome> =>
  alone(async () => {
    const answer = await askOnce('POST /api/library/{id}/take', { id, query: { lang: language() }, body });
    if (!answer.outcome) return ended(answer, onInstalling, { type: 'library-take', entry: id });
    void refreshBoard();
    return answer.outcome;
  });

/** What an update of a taken tile to the newest version of its source changes; the hub asks the workspace for the tile as it is now. */
export const tileUpdateOf = (widget: string) => askOnce('GET /api/library/updates/{tile}', { tile: widget, query: { lang: language() } });

/** The person's yes to that update, naming what they were shown. */
export const updateTile = ({ refreshBoard }: Board, widget: string, body: TileUpdateRequest, onInstalling?: () => void): Promise<TriggerOutcome> =>
  alone(async () => {
    const outcome = await ended(await askOnce('POST /api/library/updates/{tile}', { tile: widget, query: { lang: language() }, body }), onInstalling, { type: 'library-update', widget });
    if (outcome.ok) void refreshBoard();
    return outcome;
  });
