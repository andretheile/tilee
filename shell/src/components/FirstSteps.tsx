// Server mode: the First steps card at the top of a person's own board. It looks like a tile, but the
// page draws it: it is not in board.json, not handed to a workspace, not shared and not on a page. It
// leads through five steps: the first tiles (two questions and tiles suggested from them,
// SuggestTiles.tsx), the board's look (ChooseLook.tsx), a workspace, the AI, and the first tile of
// one's own. It shows the step that is next, with its sentence and its button, and how far along that
// is ("Step 2 of 5"); the help says how the board works. Each step's state comes from what the page
// already knows of the account.
//
// It shows by itself while the account is not past the first steps and the person has not hidden it;
// "Hide" is kept in this browser for the account (first-steps.ts), and the account menu's "First steps"
// shows it again. The first step is done once the board has a tile, or once the person skipped it
// (kept in this browser, first-steps.ts). The look is asked about only where the card has shown a new
// board's first step, once, while nobody has chosen a look, and while one can be stored; it never
// keeps an account from being past the first steps. An account is past them once that step is done, its workspace is ready and the
// person has written to the builder (to the assistant, where an administrator switched the builder
// off), whether or not an AI is connected now (the chat says what to do about a sign-in that ended). The browser keeps that too, so that the page asks nothing more for it.
//
// The page is read by people without technical knowledge: plain sentences, with the server's own
// name (APP_NAME) in place of "Tilee", and "tile" for what the code calls a widget.

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { AGENT_NAMES, type AgentName, type BoardResponse, type ThemeFile, type ThemeTokens, type WorkspaceSetup } from '@tilee/hub/shared';
import { canReach, editWaits, errorSentence, type BoardClient, type ClientState, type FirstStepsPart } from '../client.ts';
import { firstLookMark, firstStepsMark, firstTilesSkipped, keepFirstLookMark, keepFirstStepsMark, keepFirstTilesSkipped, type FirstStepsMark } from '../first-steps.ts';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { ChooseLook } from './ChooseLook.tsx';
import { HELP_PATH } from './Foot.tsx';
import { SuggestTiles } from './SuggestTiles.tsx';
import { joinAnd } from './Tile.tsx';
import { SpinnerIcon } from './icons.tsx';
import { Step, type StepState } from './Steps.tsx';
import { WorkspaceStrip } from './Welcome.tsx';
import { offersOwnWorkspace } from './WorkspaceSettings.tsx';
import { settingsPlace } from '../settings-place.ts';
import { isStandardLook } from '../theme-file.ts';

/** The steps in their order, by their place in the list. */
const TILES = 0;
const LOOK = 1;
const WORKSPACE = 2;
const AI = 3;
const ASK = 4;

/**
 * Where the account's workspace is, for its step:
 * - `ready`: it has connected; `own`, it runs on the person's own computer;
 * - `making`: the server makes it (the strip of /welcome says how far it is);
 * - `waiting`: a token of the person's own was made, and no workspace has connected with it yet;
 * - `ask`, `full`: the board is on the hub, and the server makes workspaces on request, with a place
 *   left or without; `failed`, a request of the account ended without a workspace;
 * - `own-only`: the board is on the hub, and the server takes workspaces on people's own computers only;
 * - `none`: the board is on the hub, and the server offers this account no way to a workspace;
 * - `loading`: not known yet.
 */
type WorkspaceStep =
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
  /** Every step is done, the AI's too. */
  done: boolean;
  /** Enough is known to tell whether the account is past the first steps. */
  known: boolean;
}

/** The step of the workspace, from the account's mode, the first visit's view and the pairing. */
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
      return { kind: 'making', setup: { ...setup, state: 'queued', requestedAt: state.workspacePairing?.request?.requestedAt ?? setup.requestedAt } };
    }
    return { kind: 'making', setup };
  }
  // The board is on the hub.
  const serverMode = state.mailOptions?.workspaceMode;
  if (!serverMode) return { kind: 'loading' };
  if (!offersOwnWorkspace(state)) return { kind: 'none' };
  const pairing = state.workspacePairing;
  if (!pairing) return { kind: 'loading' };
  const failed = setup?.state === 'failed';
  if (pairing.managedAvailable) return { kind: pairing.managedSlotsLeft > 0 ? 'ask' : 'full', failed };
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

/** The conversation the last step writes to. */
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
  // Without the builder (switched off by an administrator) the last step is a message to the assistant.
  const builder = state.chats[firstConversation(state)];
  // Known once the workspace is ready, whether or not an AI is connected now.
  const asked = !ready ? false : builder ? builder.messages.some((message) => message.role === 'user') : undefined;
  const past = tile && ready && asked === true;
  const done = past && Boolean(agent);
  // No tile settles it, and so does a workspace not ready, or the builder's conversation once it is.
  const known = !tile || (workspace.kind !== 'loading' && (!ready || asked !== undefined));
  return { tile, look, workspace, agent, asked, past, done, known };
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
  /** What to put the focus on, once the card shows: its heading or the workspace's step; `tiles` also shows the first step when it is done. */
  focus: { part: FirstStepsPart; n: number } | null;
  hide: () => void;
  /** The person skipped the first step in this browser: an empty board says how to come back to it. */
  skipped: boolean;
  /** The person skipped the first step: kept in this browser, and the card goes on to the next. */
  skip: () => void;
  /** The first step is over for this load (tiles added, or skipped): the card no longer holds it. */
  leaveTiles: () => void;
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

  // What the workspace's step needs: the pairing, on a server that offers a workspace to a board on the hub.
  const needsPairing = wanted && state.workspaceMode === 'hub' && offersOwnWorkspace(state) && state.workspacePairing === null;
  useEffect(() => {
    if (needsPairing) void client.loadWorkspacePairing().catch(() => {});
  }, [client, needsPairing]);
  // What the last step needs: the builder's conversation (the assistant's without the builder), once the workspace is ready.
  const conversation = firstConversation(state);
  const needsChat = wanted && steps.workspace.kind === 'ready' && state.chats[conversation] == null;
  useEffect(() => {
    if (needsChat) void client.loadChat(conversation);
  }, [client, needsChat, conversation]);

  // Asked for (the account menu, a sentence for an account without a workspace): shown again, and no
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
    // The focus goes to the account menu, which brings the card back.
    document.querySelector<HTMLElement>('.account-button')?.focus();
  }, [handle]);

  const leaveTiles = useCallback(() => setFocus((now) => (now?.part === 'tiles' ? null : now)), []);
  const skip = useCallback(() => {
    if (handle) keepFirstTilesSkipped(handle);
    setSkipped(true);
    leaveTiles();
  }, [handle, leaveTiles]);

  const lookAnswered = useCallback(() => {
    if (handle) keepFirstLookMark(handle, 'answered');
    setLook('answered');
  }, [handle]);

  return { steps, shown, focus, hide, skipped, skip, leaveTiles, ownTheme, lookAnswered };
}

interface FirstStepsProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  state: ClientState;
  client: BoardClient;
  card: FirstStepsCard;
  onAgents: () => void;
  onWorkspaceSettings: () => void;
  /** Opens the chat on the builder (on the assistant without the builder). */
  onBuilder: () => void;
}

export function FirstSteps({ board, tokens, state, client, card, onAgents, onWorkspaceSettings, onBuilder }: FirstStepsProps) {
  const { steps, focus } = card;
  const app = board.appName;
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const workspaceRef = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The person is choosing their first tiles: the card holds that step until they added or skipped.
  const [choosing, setChoosing] = useState(false);
  // What the step before brought in this load (tiles, a look), said above the next one.
  const [brought, setBrought] = useState<string | null>(null);

  // Asked for: the heading, or the workspace's step, takes the focus, which brings it into view.
  useEffect(() => {
    if (!focus) return;
    (focus.part === 'workspace' ? workspaceRef : headingRef).current?.focus();
  }, [focus]);

  const ws = steps.workspace;
  // The first step, held while the person chooses or brought back to choose: open again, whatever was skipped or taken before.
  const holdTiles = choosing || focus?.part === 'tiles';
  const states: StepState[] = [
    steps.tile && !holdTiles ? 'done' : 'open',
    steps.look ? 'done' : 'open',
    ws.kind === 'ready' ? 'done' : beingMade(ws) || ws.kind === 'waiting' ? 'going' : ws.kind === 'none' || ws.kind === 'making' ? 'blocked' : 'open',
    steps.agent ? 'done' : ws.kind !== 'ready' ? 'blocked' : 'open',
    steps.asked ? 'done' : !steps.agent ? 'blocked' : 'open',
  ];
  // The next step stands out: the first that is neither done nor waits for another.
  const next = states.findIndex((s) => s === 'open' || s === 'going');
  // The step the card shows: the workspace's when it was asked for and is not done; else one on its
  // way (the workspace being made says so here); else the next; else the first not done, with what it
  // waits for.
  const current = holdTiles
    ? TILES
    : focus?.part === 'workspace' && states[WORKSPACE] !== 'done'
      ? WORKSPACE
      : [states.indexOf('going'), next, states.findIndex((s) => s !== 'done')].find((i) => i >= 0) ?? -1;
  const tilesOver = () => {
    setChoosing(false);
    card.leaveTiles();
  };

  const requestWorkspace = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.requestManagedWorkspace();
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  const button = (n: number) => (n === next ? 'button button-small button-primary' : 'button button-small');
  // The way to a workspace on one's own computer: beside the request, or in its place.
  const ownComputer = (only: boolean) =>
    only ? (
      <button type="button" className={button(WORKSPACE)} onClick={onWorkspaceSettings}>
        {t('Use your own computer')}
      </button>
    ) : (
      <button type="button" className="link-button" onClick={onWorkspaceSettings}>
        {t('Or use your own computer')}
      </button>
    );

  return (
    <section className="first-steps" aria-labelledby={headingId} data-testid="first-steps">
      <div className="tile-bar first-steps-bar">
        <h2 className="tile-title" id={headingId} tabIndex={-1} ref={headingRef}>
          {t('First steps')}
        </h2>
        {current >= 0 && <span className="first-steps-count">{t('Step {n} of {total}', { n: current + 1, total: states.length })}</span>}
        <button type="button" className="button button-small" title={t('First steps, in the account menu, brings it back.')} onClick={card.hide}>
          {t('Hide')}
        </button>
      </div>
      <div className="first-steps-body">
        {brought && current !== TILES && (
          <p className="first-steps-lead" role="status" data-testid="first-steps-brought">
            {brought}
          </p>
        )}
        {current < 0 ? (
          <p className="first-steps-lead" role="status">
            {t('Everything is set up. Add another tile any time with +.')}
          </p>
        ) : (
          <ol className="first-steps-list" aria-label={t('Steps')} start={current + 1}>
            {current === TILES && (
              <Step n={TILES + 1} state={states[TILES]!} next={next === TILES} title={t('Choose your first tiles')}>
                <SuggestTiles
                  client={client}
                  tokens={tokens}
                  app={app}
                  workspaceReady={ws.kind === 'ready'}
                  onChoosing={() => setChoosing(true)}
                  onSkip={() => {
                    setChoosing(false);
                    card.skip();
                  }}
                  onAdded={(titles) => {
                    setBrought(t('Added: {titles}. Press a tile to make your first entry.', { titles: joinAnd(titles) }));
                    tilesOver();
                  }}
                />
              </Step>
            )}

            {current === LOOK && card.ownTheme && (
              <Step n={LOOK + 1} state={states[LOOK]!} next={next === LOOK} title={t('Choose your look')}>
                <ChooseLook
                  client={client}
                  own={card.ownTheme}
                  shown={board.theme}
                  waiting={editWaits(state, 'theme')}
                  onDone={(look) => {
                    if (look) setBrought(t('Your board has the look {look} now.', { look }));
                    card.lookAnswered();
                    headingRef.current?.focus();
                  }}
                />
              </Step>
            )}

            {current === WORKSPACE && (
              <Step n={WORKSPACE + 1} state={states[WORKSPACE]!} next={next === WORKSPACE} title={t('Get your workspace')} headingRef={workspaceRef} reason={ws.kind === 'none' ? t('{app} offers no workspace to this account at the moment. Ask the person who runs it.', { app }) : null}>
                {/* While it is made, the strip says what it is. */}
                {ws.kind !== 'making' && <p>{t('Your workspace is a private place where your AI builds your tiles and where their small scripts run.')}</p>}
                {ws.kind === 'loading' && <p className="share-hint">{t('Loading…')}</p>}
                {ws.kind === 'making' && <WorkspaceStrip workspace={ws.setup} appName={app} mailed={Boolean(state.address && state.mailOptions?.codes)} />}
                {ws.kind === 'waiting' && (
                  <>
                    <p>{t('Your board waits for the workspace on your own computer to connect. Start it there with the command {place} showed you with its token; if you no longer have it, Replace token there shows a new one.', { place: settingsPlace('workspace') })}</p>
                    <div className="first-step-actions">
                      <button type="button" className={button(WORKSPACE)} onClick={onWorkspaceSettings}>
                        {t('Open the workspace settings')}
                      </button>
                    </div>
                  </>
                )}
                {(ws.kind === 'ask' || ws.kind === 'full') && (
                  <>
                    {ws.failed && <p>{t("The workspace you asked for couldn't be made.")}</p>}
                    {ws.kind === 'ask' ? (
                      <>
                        <p>{ws.failed ? t('You can ask for one again.') : t('{app} makes one for you on its server.', { app })}</p>
                        <div className="first-step-actions">
                          <button type="button" className={button(WORKSPACE)} disabled={busy} onClick={() => void requestWorkspace()}>
                            {busy && <SpinnerIcon size={12} />}
                            {t('Get a workspace on this server')}
                          </button>
                          {ownComputer(false)}
                        </div>
                      </>
                    ) : (
                      <>
                        <p>{t('{app} has no place left for a new workspace right now. You can run one on your own computer instead.', { app })}</p>
                        <div className="first-step-actions">{ownComputer(true)}</div>
                      </>
                    )}
                  </>
                )}
                {ws.kind === 'own-only' && (
                  <>
                    <p>{t('On {app}, it runs on your own computer, which needs Docker there. {place} shows each step.', { app, place: settingsPlace('workspace') })}</p>
                    <div className="first-step-actions">
                      <button type="button" className={button(WORKSPACE)} onClick={onWorkspaceSettings}>
                        {t('Open the workspace settings')}
                      </button>
                    </div>
                  </>
                )}
                {error && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )}
              </Step>
            )}

            {current === AI && (
              <Step n={AI + 1} state={states[AI]!} next={next === AI} title={t('Connect your AI')} reason={states[AI] === 'blocked' ? t('Possible once your workspace is ready.') : null}>
                <p>{t("{app} works with an AI subscription you already have. Pick yours: you'll sign in on its own website, and {app} never sees your password.", { app })}</p>
                {states[AI] !== 'blocked' && (
                  <div className="first-step-actions">
                    <button type="button" className={button(AI)} onClick={onAgents}>
                      {t('Choose your AI')}
                    </button>
                  </div>
                )}
              </Step>
            )}

            {current === ASK && (
              <Step
                n={ASK + 1}
                state={states[ASK]!}
                next={next === ASK}
                title={state.noBuilder ? t('Write to the assistant') : t('Ask for your first tile')}
                reason={states[ASK] === 'blocked' ? t('Possible once your AI is connected.') : null}
              >
                <p>
                  {state.noBuilder
                    ? t('The assistant answers about your data and your day, and can change your data and what is in Today.')
                    : t('The builder builds what you describe in your own words and puts it on your board.')}
                </p>
                {states[ASK] !== 'blocked' && (
                  <div className="first-step-actions">
                    <button type="button" className={button(ASK)} onClick={onBuilder}>
                      {state.noBuilder ? t('Write to the assistant') : t('Write to the builder')}
                    </button>
                  </div>
                )}
                {states[ASK] === 'open' && !state.noBuilder && (
                  <div className="first-step-examples" role="group" aria-label={t('Examples')}>
                    {[t('Show the weather where I live'), t('A list of things to do this week'), t('Make the colours warmer')].map((text) => (
                      // Into the builder's input; nothing is sent.
                      <button key={text} type="button" className="chat-suggest" onClick={() => client.askBuilder(text)}>
                        {text}
                      </button>
                    ))}
                  </div>
                )}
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
