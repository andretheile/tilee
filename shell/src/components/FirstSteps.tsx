// Server mode: the First steps card at the top of a person's own board. It looks like a tile, but the
// page draws it: it is not in board.json, not handed to a workspace, not shared and not on a page. It
// has two steps: the first tiles (two questions and tiles suggested from them, `FirstTiles`) and
// the board's look (ChooseLook.tsx). It shows the one that is next, and how far along that is ("Step 1
// of 2"). Then the board is ready, and the card makes one offer, which the person may leave: to connect
// their own AI for tiles made just for them (AiOffer.tsx). What that needs, a workspace, is asked for
// with the same press. The help says how the board works. What is done comes from what the page
// already knows of the account.
//
// It shows by itself while the account is not past the first steps and the person has not hidden it;
// "Hide" and the offer's "Not now" are kept in this browser for the account (first-steps.ts), and the
// account menu's "First steps" shows it again. The first step is done once the board has a tile, or
// once the person skipped it (kept in this browser, first-steps.ts). The look is asked about only where
// the card has shown a new board's first step, once, while nobody has chosen a look, and while one can
// be stored; it never keeps an account from being past the first steps. An account is past them once
// the first step is done, its workspace is ready and the person has written to the builder (to the
// assistant, where an administrator switched the builder off), whether or not an AI is connected now
// (the chat says what to do about a sign-in that ended). The browser keeps that too, so that the page
// asks nothing more for it.
//
// While the server still makes the workspace of an account (an invited person's), the first step is
// there already: what the person picks is added once the workspace is ready. Nothing is offered that
// cannot be added: a board that waits for the workspace on the person's own computer, or whose
// workspace could not be made, says that first.
//
// The page is read by people without technical knowledge: plain sentences, with the server's own
// name (APP_NAME) in place of "Tilee", and "tile" for what the code calls a widget.

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { AGENT_NAMES, type AgentName, type BoardResponse, type ThemeFile, type WorkspaceSetup } from '../shared/index.ts';
import { canReach, editWaits, type BoardClient, type ClientState, type FirstStepsPart } from '../client.ts';
import { firstLookMark, firstStepsMark, firstTilesSkipped, keepFirstLookMark, keepFirstStepsMark, keepFirstTilesSkipped, type FirstStepsMark } from '../first-steps.ts';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { place } from '../parts/offers.ts';
import { kept, useKept } from '../server/index.ts';
import { AiOffer } from './AiOffer.tsx';
import { ChooseLook } from './ChooseLook.tsx';
import { HELP_PATH } from './Foot.tsx';
import { Step } from './Steps.tsx';
import { offersOwnWorkspace } from '../settings-place.ts';
import { isStandardLook } from '../theme-file.ts';

/** Whether the account's workspace is on the server or its own computer, and what of the two it may still have. */
const pairing = kept('GET /api/me/workspace');
/** The first step's content, which the page fills (page/): the person chooses tiles and adds them. */
export const FirstTiles = place<{
  /** The board has a workspace, or gets one now: a tile with a script may be suggested. */
  workspaceReady: boolean;
  /** The server is still making it: what the person adds waits for it. */
  making: boolean;
  /** The person began to choose: the card holds this step until they added or skipped. */
  onChoosing: () => void;
  onSkip: () => void;
  /** Every chosen tile was added, by their titles. */
  onAdded: (titles: string[]) => void;
}>();

/** What the card shows: one of its two steps, the offer to connect an AI, or that everything is done. */
type View = 'tiles' | 'look' | 'ai' | 'end';

/** The steps in their order; the offer after them is none, as nobody has to take it. */
const STEPS: readonly View[] = ['tiles', 'look'];

/**
 * Where the account's workspace is, for the offer:
 * - `ready`: it has connected; `own`, it runs on the person's own computer;
 * - `making`: the server makes it (the strip of /welcome says how far it is);
 * - `waiting`: a token of the person's own was made, and no workspace has connected with it yet;
 * - `ask`, `full`: the board is on the hub, and the server makes workspaces on request, with a place
 *   left or without; `failed`, a request of the account ended without a workspace;
 * - `own-only`: the board is on the hub, and the server takes workspaces on people's own computers only;
 * - `none`: the board is on the hub, and the server offers this account no way to a workspace;
 * - `loading`: not known yet.
 */
export type WorkspaceStep =
  | { kind: 'ready'; own: boolean }
  | { kind: 'making'; setup: WorkspaceSetup }
  | { kind: 'waiting' }
  | { kind: 'ask' | 'full'; failed: boolean }
  | { kind: 'own-only' | 'none' | 'loading' };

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

/** Where the workspace is, from the account's mode, the first visit's view and the pairing. */
function workspaceStep(board: BoardResponse, state: ClientState): WorkspaceStep {
  const mode = state.workspaceMode;
  const seen = Boolean(board.workspace?.online || board.workspace?.lastSeen);
  const setup = state.onboarding?.workspace ?? null;
  if (mode === null) return { kind: 'loading' };
  // Only a runner that connected says so: right after a token was made, the first visit's view may still be the hub's.
  if (mode === 'byo') return seen ? { kind: 'ready', own: true } : { kind: 'waiting' };
  if (mode === 'provisioned') {
    if (!setup) return { kind: 'loading' };
    // `ready` without a job and without a runner is what the hub says of a board on the hub: an account
    // that has just asked for a workspace, before its first visit's view is asked again.
    if (setup.state === 'ready' && (seen || setup.requestedAt !== null)) return { kind: 'ready', own: false };
    if (setup.state === 'ready' || setup.state === 'none') {
      return { kind: 'making', setup: { ...setup, state: 'queued', requestedAt: pairing.get().value?.request?.requestedAt ?? setup.requestedAt } };
    }
    return { kind: 'making', setup };
  }
  // The board is on the hub.
  const serverMode = state.mailOptions?.workspaceMode;
  if (!serverMode) return { kind: 'loading' };
  if (!offersOwnWorkspace(state)) return { kind: 'none' };
  const { value: offered } = pairing.get();
  if (!offered) return { kind: 'loading' };
  const failed = setup?.state === 'failed';
  if (offered.managedAvailable) return { kind: offered.managedSlotsLeft > 0 ? 'ask' : 'full', failed };
  return { kind: 'own-only' };
}

/** The server is making the account's workspace: asked for, and its create has not failed. */
function beingMade(step: WorkspaceStep): boolean {
  return step.kind === 'making' && step.setup.state !== 'failed';
}

/** The same, for the page's head: its mark then says that the workspace is being set up. */
export function workspaceBeingMade(board: BoardResponse, state: ClientState): boolean {
  return beingMade(workspaceStep(board, state));
}

/** The conversation the first request goes to. */
function firstConversation(state: ClientState): 'builder' | 'assistant' {
  return state.noBuilder ? 'assistant' : 'builder';
}

/** The state of every step, from what the page knows of the account; `ownTheme`: see FirstStepsCard. */
function firstSteps(board: BoardResponse, state: ClientState, skipped: boolean, askLook: boolean, ownTheme: ThemeFile | null): Steps {
  const tile = skipped || board.board.now.length + board.board.pinned.length > 0;
  // A look is stored on the hub, or by a workspace that can be reached.
  const look = !askLook || !ownTheme || !isStandardLook(ownTheme) || !(canReach(board.workspace) || state.workspaceMode === 'hub');
  const workspace = workspaceStep(board, state);
  const ready = workspace.kind === 'ready';
  const agents = state.agents;
  const signedIn = agents ? AGENT_NAMES.filter((name) => agents.agents[name]?.installed === true && agents.agents[name]?.signedIn === true) : [];
  const agent = !ready ? null : !agents ? undefined : ((agents.active && signedIn.includes(agents.active) ? agents.active : signedIn[0]) ?? null);
  // Without the builder (switched off by an administrator) the first request goes to the assistant.
  const builder = state.chats[firstConversation(state)];
  // Known once the workspace is ready, whether or not an AI is connected now.
  const asked = !ready ? false : builder ? builder.messages.some((message) => message.role === 'user') : undefined;
  const past = tile && ready && asked === true;
  // No tile settles it, and so does a workspace not ready, or the builder's conversation once it is.
  const known = !tile || (workspace.kind !== 'loading' && (!ready || asked !== undefined));
  return { tile, look, workspace, agent, asked, past, known };
}

interface UseFirstStepsOptions {
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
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
  focus: { part: FirstStepsPart; n: number } | null;
  hide: () => void;
  /** The person skipped the first step in this browser: an empty board says how to come back to it. */
  skipped: boolean;
  /** The person skipped the first step: kept in this browser, and the card goes on to the next. */
  skip: () => void;
  /** What was asked for is over for this load (tiles added or skipped, the offer left): the card goes on with what is next. */
  leave: (part: FirstStepsPart) => void;
  /** The board's own theme: `board` shows the one that is tried in its place. */
  ownTheme: ThemeFile | null;
  /** The person took a look or skipped the question: it is not asked again. */
  lookAnswered: () => void;
}

/** Whether the card shows, what it knows, and what the board asks of it. */
export function useFirstSteps({ board, state, client, eligible, onAsked }: UseFirstStepsOptions): FirstStepsCard {
  const handle = board.user ?? '';
  const [mark, setMark] = useState<FirstStepsMark | null>(() => (handle ? firstStepsMark(handle) : null));
  // Asked for in this load: shown whatever the mark says, until hidden.
  const [opened, setOpened] = useState(false);
  // Shown by itself in this load: it stays, also once its last step is done.
  const [shownOnce, setShownOnce] = useState(false);
  const [focus, setFocus] = useState<{ part: FirstStepsPart; n: number } | null>(null);
  const [skipped, setSkipped] = useState(() => (handle ? firstTilesSkipped(handle) : false));
  const [look, setLook] = useState(() => (handle ? firstLookMark(handle) : null));
  const ownTheme = useSyncExternalStore(client.subscribe, () => client.getState().board?.theme ?? null);
  // workspaceStep reads it.
  const { value: offered } = useKept(pairing);
  const steps = firstSteps(board, state, skipped, look === 'open', ownTheme);
  const wanted = eligible && (mark === null || opened);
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
  const needsPairing = wanted && state.workspaceMode === 'hub' && offersOwnWorkspace(state) && offered === null;
  useEffect(() => {
    if (needsPairing) void pairing.load();
  }, [needsPairing]);
  // What says whether the first request was made: the builder's conversation (the assistant's without the builder), once the workspace is ready.
  const conversation = firstConversation(state);
  const needsChat = wanted && steps.workspace.kind === 'ready' && state.chats[conversation] == null;
  useEffect(() => {
    if (needsChat) void client.loadChat(conversation);
  }, [client, needsChat, conversation]);

  // Asked for (the account menu, a sentence for an account without an AI): shown again, and no
  // longer hidden on later loads.
  const ask = state.firstStepsAsked;
  useEffect(() => {
    if (!ask || !handle) return;
    client.takeFirstSteps(ask.n);
    if (firstStepsMark(handle) === 'hidden') keepFirstStepsMark(handle, null);
    setMark(firstStepsMark(handle));
    setOpened(true);
    setFocus(ask);
    onAsked();
  }, [ask, handle, client, onAsked]);

  const hide = useCallback(() => {
    keepFirstStepsMark(handle, 'hidden');
    setMark('hidden');
    setOpened(false);
    setShownOnce(false);
    setFocus(null);
    client.dropChosenAi();
    // The focus goes to the account menu, which brings the card back.
    document.querySelector<HTMLElement>('.account-button')?.focus();
  }, [handle, client]);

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

  return { steps, shown, putAway: mark === 'hidden' && !opened, focus, hide, skipped, skip, leave, ownTheme, lookAnswered };
}

interface FirstStepsProps {
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  card: FirstStepsCard;
  /** The settings window stands over the board. */
  covered: boolean;
  /** Opens the workspace settings; `leave`, at the way back from a workspace of one's own. */
  onWorkspaceSettings: (leave?: boolean) => void;
  /** Opens the chat on the builder (on the assistant without the builder). */
  onBuilder: () => void;
}

/** The person is at something else on the page, or not at the page: no window opens over it by itself. */
function busyElsewhere(): boolean {
  if (document.hidden || document.querySelector('dialog[open]')) return true;
  const at = document.activeElement;
  return at instanceof HTMLIFrameElement || (at instanceof HTMLElement && at.matches('input:not([type=radio], [type=checkbox]), textarea, select, [contenteditable]'));
}

export function FirstSteps({ board, state, client, card, covered, onWorkspaceSettings, onBuilder }: FirstStepsProps) {
  const { steps, focus } = card;
  const app = board.appName;
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const offerRef = useRef<HTMLHeadingElement>(null);
  // The person is choosing their first tiles: the card holds that step until they added or skipped.
  const [choosing, setChoosing] = useState(false);
  // The offer stood after the steps in this load: a look that can be stored only now does not take its place.
  const [offered, setOffered] = useState(false);
  // What a step brought in this load (tiles, a look), said above the next thing the card shows, and only there.
  const [brought, setBrought] = useState<{ text: string; from: View; over: View | null } | null>(null);

  // Asked for: the heading, or the offer's, takes the focus, which brings it into view; from the
  // settings, once their window is gone.
  const focused = useRef<typeof focus>(null);
  useEffect(() => {
    if (!focus || covered || focused.current === focus) return;
    focused.current = focus;
    (focus.part === 'ai' ? (offerRef.current ?? headingRef.current) : headingRef.current)?.focus();
  }, [focus, covered]);

  const ws = steps.workspace;
  const reachable = canReach(board.workspace);
  // Nothing on the board can change: it waits for the person's own computer, or its workspace could not be made.
  const stuck = ws.kind === 'waiting' || (ws.kind === 'making' && !beingMade(ws));
  const chosen = state.aiChosen;
  const over: View = steps.agent && steps.asked ? 'end' : 'ai';
  const view: View = stuck
    ? 'ai'
    : choosing || focus?.part === 'tiles'
      ? 'tiles'
      : focus?.part === 'ai' || chosen
        ? over
        : !steps.tile
          ? 'tiles'
          : !steps.look && !offered
            ? 'look'
            : over;
  const step = STEPS.indexOf(view);
  const stepsDone = steps.tile && (steps.look || offered);

  useEffect(() => {
    if (view === 'ai' && stepsDone && !stuck && ws.kind !== 'loading') setOffered(true);
  }, [view, stepsDone, stuck, ws.kind]);

  useEffect(() => {
    setBrought((now) => {
      if (!now || (now.over === null && now.from === view)) return now;
      return now.over === null ? { ...now, over: view } : now.over === view ? now : null;
    });
  }, [view]);

  // The AI the person chose signs in as soon as its workspace is there; without one, nothing starts by itself any more.
  const ended = stuck || !(ws.kind === 'making' || ws.kind === 'ready' || ws.kind === 'loading');
  const signingIn = state.login !== null;
  useEffect(() => {
    if (!chosen) return;
    if (ended) {
      client.dropChosenAi();
      return;
    }
    if (!reachable || signingIn) return;
    const start = () => {
      if (!busyElsewhere()) client.signInFromCard(chosen);
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => document.removeEventListener('visibilitychange', start);
  }, [client, chosen, ended, reachable, signingIn]);

  const tilesOver = () => {
    setChoosing(false);
    card.leave('tiles');
  };

  return (
    <section className="first-steps" aria-labelledby={headingId} data-testid="first-steps">
      <div className="tile-bar first-steps-bar">
        <h2 className="tile-title" id={headingId} tabIndex={-1} ref={headingRef}>
          {t('First steps')}
        </h2>
        {step >= 0 && <span className="first-steps-count">{t('Step {n} of {total}', { n: step + 1, total: STEPS.length })}</span>}
        <button type="button" className="button button-small" title={t('First steps, in the account menu, brings it back.')} onClick={card.hide}>
          {t('Hide')}
        </button>
      </div>
      <div className="first-steps-body">
        {brought && view !== brought.from && (brought.over === null || brought.over === view) && (
          <p className="first-steps-lead" role="status" data-testid="first-steps-brought">
            {brought.text}
          </p>
        )}
        {view === 'end' && (
          <p className="first-steps-lead" role="status">
            {t('Everything is set up. Add another tile any time with +.')}
          </p>
        )}
        {view === 'ai' && (
          <AiOffer
            state={state}
            client={client}
            app={app}
            workspace={ws}
            reachable={reachable}
            agent={steps.agent}
            headingRef={offerRef}
            // Asked for before the steps were done: back to them. Else the card has done its work.
            onNotNow={() => {
              if (stepsDone) card.hide();
              else {
                card.leave('ai');
                headingRef.current?.focus();
              }
            }}
            onWorkspaceSettings={onWorkspaceSettings}
            onWrite={onBuilder}
          />
        )}
        {step >= 0 && (
          <ol className="first-steps-list" aria-label={t('Steps')} start={step + 1}>
            {view === 'tiles' && (
              <Step n={null} state="open" next title={t('Choose your first tiles')}>
                <FirstTiles
                  workspaceReady={ws.kind === 'ready' || ws.kind === 'making'}
                  making={ws.kind === 'making'}
                  onChoosing={() => setChoosing(true)}
                  onSkip={() => {
                    setChoosing(false);
                    card.skip();
                  }}
                  onAdded={(titles) => {
                    setBrought({ text: t('Added 1 tile. Press it to make your first entry.|Added {n} tiles. Press one to make your first entry.', { n: titles.length }), from: 'tiles', over: null });
                    tilesOver();
                  }}
                />
              </Step>
            )}
            {view === 'look' && card.ownTheme && (
              <Step n={null} state="open" next title={t('Choose your look')}>
                <ChooseLook
                  client={client}
                  own={card.ownTheme}
                  shown={board.theme}
                  waiting={editWaits(state, 'theme')}
                  onDone={(look) => {
                    if (look) setBrought({ text: t('Your board has the look {look} now.', { look }), from: 'look', over: null });
                    card.lookAnswered();
                    headingRef.current?.focus();
                  }}
                />
              </Step>
            )}
          </ol>
        )}
        <a className="first-steps-help" href={HELP_PATH} onClick={linkTo(HELP_PATH)}>
          {t('How it works')}
        </a>
      </div>
    </section>
  );
}
