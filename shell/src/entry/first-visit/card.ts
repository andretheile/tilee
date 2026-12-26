// What the First steps card knows, whether it shows, and what the board asks of it. The card itself is FirstSteps.tsx.
//
// It shows by itself while the account is not past the first steps and the person has not hidden it; "Hide" and the
// offer's "Not now" are kept in this browser for the account (marks.ts), and the account menu's "First steps" shows it
// again. The first step is done once the board has a tile, or once the person skipped it (kept in this browser too). The
// look is asked about only where the card has shown a new board's first step, once, while nobody has chosen a look, and
// while one can be stored; it never keeps an account from being past the first steps. An account is past them once the
// first step is done, its workspace is ready and the person has written to the builder (to the assistant, where an
// administrator switched the builder off), whether or not an AI is connected now (the chat says what to do about a
// sign-in that ended). The browser keeps that too, so that the page asks nothing more for it.

import { useCallback, useEffect, useState } from 'react';
import { agentOf, agents, chooseForLater } from '../../agents/index.ts';
import { navigate } from '../../parts/hooks.ts';
import { useServerOptions } from '../../parts/Foot.tsx';
import { held, useHeld } from '../../parts/held.ts';
import { canReach } from '../../rules/workspace.ts';
import { useKept, whenSignedOut, type Agents, type BoardResponse } from '../../server/index.ts';
import { offersOwnWorkspace } from '../../words/settings-place.ts';
import { AGENT_NAMES, type AgentName, type ThemeFile } from '../../shared/index.ts';
import { isStandardLook } from '../../look/index.ts';
import { useWorkspace } from '../../workspace/index.ts';
import { account } from '../account.ts';
import { ownWorkspace } from '../own-workspace.ts';
import { useSurroundings } from '../surroundings.ts';
import { useHasAsked } from './first-request.ts';
import { firstLookMark, firstStepsMark, firstTilesSkipped, keepFirstLookMark, keepFirstStepsMark, keepFirstTilesSkipped, type FirstStepsMark } from './marks.ts';
import { useWorkspaceStep, type WorkspaceStep } from './workspace-step.ts';

/** A part of the card: its heading, the first step also when it is done, or the offer of an AI also before the steps are. */
export type FirstStepsPart = 'card' | 'tiles' | 'ai';

/** What somebody asked for and the board has not shown yet; every ask is another one. */
const asked = held<{ part: FirstStepsPart } | null>(null);
whenSignedOut(() => asked.set(null));

/** Shows the card on the person's own board, also after they hid it. */
export const showFirstSteps = (part: FirstStepsPart = 'card'): void => asked.set({ part });

/** The same from any page: the card is on the board. */
export function goToFirstSteps(part: FirstStepsPart): void {
  showFirstSteps(part);
  navigate('/');
}

/** Whether the card was asked for and is still to come. */
export const useFirstStepsAsked = (): boolean => useHeld(asked) !== null;

interface Steps {
  /** The first step is done: the board has a tile, or the person skipped it in this browser. */
  tile: boolean;
  /** Nothing is to be asked about the look: answered, skipped, chosen otherwise, never asked here, or not to be stored now. */
  look: boolean;
  workspace: WorkspaceStep;
  /** The agent the workspace reports as installed and signed in; null without one, undefined while not known. */
  agent: AgentName | null | undefined;
  /** The person has written to the builder; undefined while not known. */
  asked: boolean | undefined;
  /** Past the first steps: the first step done, a ready workspace and a message to the builder, with or without a connected AI. */
  past: boolean;
  /** Enough is known to tell whether the account is past the first steps. */
  known: boolean;
}

interface What {
  /** The board has a tile, or the person skipped the step. */
  tiles: boolean;
  workspace: WorkspaceStep;
  /** A look can be stored now. */
  storable: boolean;
  ais: Agents | null;
  hasWritten: boolean | undefined;
  askLook: boolean;
  ownTheme: ThemeFile | null;
}

/** The state of every step, from what the page knows of the account. */
function stepsOf({ tiles, workspace, storable, ais, hasWritten, askLook, ownTheme }: What): Steps {
  const look = !askLook || !ownTheme || !isStandardLook(ownTheme) || !storable;
  const ready = workspace.kind === 'ready';
  const signedIn = AGENT_NAMES.filter((name) => agentOf(name, ais)?.installed === true && agentOf(name, ais)?.signedIn === true);
  const agent = !ready ? null : !ais ? undefined : ((ais.active && signedIn.includes(ais.active) ? ais.active : signedIn[0]) ?? null);
  // Known once the workspace is ready, whether or not an AI is connected now.
  const asked = !ready ? false : hasWritten;
  const past = tiles && ready && asked === true;
  // No tile settles it, and so does a workspace not ready, or the builder's conversation once it is.
  const known = !tiles || (workspace.kind !== 'loading' && (!ready || asked !== undefined));
  return { tile: tiles, look, workspace, agent, asked, past, known };
}

interface Options {
  user: string | undefined;
  /** What stands where on it. */
  board: Pick<BoardResponse['board'], 'now' | 'pinned'>;
  /** The card may be shown here: the person's own board, not acting for a page account, not arranging. */
  eligible: boolean;
  /** The card was asked for: the board closes what covers it. */
  onAsked: () => void;
}

export interface FirstStepsCard {
  steps: Steps;
  shown: boolean;
  /** The person put the card away in this browser, and has not asked for it again. */
  putAway: boolean;
  /** What to put the focus on, once the card shows: its heading or the offer's; `tiles` also shows the first step when it is done, `ai` the offer before the steps are. */
  focus: { part: FirstStepsPart } | null;
  hide: () => void;
  /** The person skipped the first step in this browser: an empty board says how to come back to it. */
  skipped: boolean;
  /** The person skipped the first step: kept in this browser, and the card goes on to the next. */
  skip: () => void;
  /** What was asked for is over for this load (tiles added or skipped, the offer left): the card goes on with what is next. */
  leave: (part: FirstStepsPart) => void;
  /** The person took a look or skipped the question: it is not asked again. */
  lookAnswered: () => void;
}

/** Whether the card shows, what it knows, and what the board asks of it. */
export function useFirstSteps({ user, board, eligible, onAsked }: Options): FirstStepsCard {
  const handle = user ?? '';
  const [mark, setMark] = useState<FirstStepsMark | null>(() => (handle ? firstStepsMark(handle) : null));
  // Asked for in this load: shown whatever the mark says, until hidden.
  const [opened, setOpened] = useState(false);
  // Shown by itself in this load: it stays, also once its last step is done.
  const [shownOnce, setShownOnce] = useState(false);
  const [focus, setFocus] = useState<FirstStepsCard['focus']>(null);
  const [skipped, setSkipped] = useState(() => (handle ? firstTilesSkipped(handle) : false));
  const [look, setLook] = useState(() => (handle ? firstLookMark(handle) : null));
  const wanted = eligible && (mark === null || opened);
  // Most people are past them: then the board is not drawn again for what only the card shows.
  const looks = wanted || (eligible && shownOnce);
  const { value: ais } = useKept(agents, looks);
  const { ownTheme } = useSurroundings();
  const runner = useWorkspace();
  const { value: me } = useKept(account, looks);
  const options = useServerOptions(looks ? undefined : null);
  const pairing = useKept(ownWorkspace, looks);
  const workspace = useWorkspaceStep(looks);
  // Whether the first request was made is asked once the workspace is ready.
  const hasWritten = useHasAsked(wanted && workspace.kind === 'ready');
  const steps = stepsOf({
    tiles: skipped || board.now.length + board.pinned.length > 0,
    workspace,
    // A look is stored on the hub, or by a workspace that can be reached.
    storable: canReach(runner) || me?.workspaceMode === 'hub',
    ais,
    hasWritten,
    askLook: look === 'open',
    ownTheme,
  });
  const shown = eligible && (opened || shownOnce || (mark === null && steps.known && !steps.past));

  useEffect(() => {
    if (shown && !opened) setShownOnce(true);
  }, [shown, opened]);

  // The card shows a new board's first step in this browser: the look is asked about after it.
  const begins = shown && !steps.tile;
  useEffect(() => {
    if (!begins || !handle || look !== null) return;
    keepFirstLookMark(handle, 'open');
    setLook('open');
  }, [begins, handle, look]);

  // Past the first steps: kept, so that a later load asks nothing for the card.
  useEffect(() => {
    if (eligible && handle && mark === null && steps.past) {
      keepFirstStepsMark(handle, 'done');
      setMark('done');
    }
  }, [eligible, handle, mark, steps.past]);

  // What the offer needs: the pairing, on a server that offers a workspace to a board on the hub.
  const needsPairing = wanted && me?.workspaceMode === 'hub' && offersOwnWorkspace({ me, options }) && pairing.value === null;
  useEffect(() => {
    if (needsPairing) void ownWorkspace.load();
  }, [needsPairing]);

  // Asked for (the account menu, a sentence for an account without an AI): shown again, and no
  // longer hidden on later loads.
  const ask = useHeld(asked);
  useEffect(() => {
    if (!ask || !handle) return;
    if (asked.get() === ask) asked.set(null);
    if (firstStepsMark(handle) === 'hidden') keepFirstStepsMark(handle, null);
    setMark(firstStepsMark(handle));
    setOpened(true);
    setFocus(ask);
    onAsked();
  }, [ask, handle, onAsked]);

  const hide = useCallback(() => {
    keepFirstStepsMark(handle, 'hidden');
    setMark('hidden');
    setOpened(false);
    setShownOnce(false);
    setFocus(null);
    chooseForLater(null);
    // The focus goes to the account menu, which brings the card back.
    document.querySelector<HTMLElement>('.account-button')?.focus();
  }, [handle]);

  const leave = useCallback((part: FirstStepsPart) => setFocus((now) => (now?.part === part ? null : now)), []);
  const skip = useCallback(() => {
    if (handle) keepFirstTilesSkipped(handle);
    setSkipped(true);
    leave('tiles');
  }, [handle, leave]);

  const lookAnswered = useCallback(() => {
    if (handle) keepFirstLookMark(handle, 'answered');
    setLook('answered');
  }, [handle]);

  return { steps, shown, putAway: mark === 'hidden' && !opened, focus, hide, skipped, skip, leave, lookAnswered };
}
