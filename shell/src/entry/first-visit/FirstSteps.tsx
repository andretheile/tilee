// The First steps card at the top of a person's own board. It looks like a tile, but the page draws it: it is not in
// board.json, not handed to a workspace, not shared and not on a page. It has two steps: the first tiles (two questions
// and tiles suggested from them, `FirstTiles`) and the board's look (`FirstLook`). It shows the one that is next, and how
// far along that is ("Step 1 of 2"). Then the board is ready, and the card makes one offer, which the person may leave: to
// connect their own AI for tiles made just for them (AiOffer.tsx). What that needs, a workspace, is asked for with the
// same press. The help says how the board works. What is done comes from what the page already knows of the account
// (card.ts).
//
// While the server still makes the workspace of an account (an invited person's), the first step is there already: what the
// person picks is added once the workspace is ready. Nothing is offered that cannot be added: a board that waits for the
// workspace on the person's own computer, or whose workspace could not be made, says that first.
//
// The page is read by people without technical knowledge: plain sentences, with the server's own name (APP_NAME) in place
// of "Tilee", and "tile" for what the code calls a widget.

import { useEffect, useId, useRef, useState } from 'react';
import { beginAtOnce, chooseForLater, useSignIn } from '../../agents/index.ts';
import { Step } from '../../parts/Steps.tsx';
import { linkTo } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { HELP_PATH } from '../../parts/Foot.tsx';
import { place } from '../../parts/offers.ts';
import { canReach } from '../../rules/workspace.ts';
import { hasSignIn, type AgentName } from '../../shared/index.ts';
import { useWorkspace } from '../../workspace/index.ts';
import { AiOffer } from './AiOffer.tsx';
import type { FirstStepsCard } from './card.ts';
import { beginRequest } from './first-request.ts';
import { beingMade, type WorkspaceStep } from './workspace-step.ts';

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

/** The second step's content, which the page fills: the person takes one of the looks (then `onDone` has its name) or skips it. */
export const FirstLook = place<{ onDone: (look: string | null) => void }>();

/** What the card shows: one of its two steps, the offer to connect an AI, or that everything is done. */
type View = 'tiles' | 'look' | 'ai' | 'end';

/** The steps in their order; the offer after them is none, as nobody has to take it. */
const STEPS: readonly View[] = ['tiles', 'look'];

/** What a step brought in this load (tiles, a look): said above the next thing the card shows, and only there. */
function useBrought(view: View): [string | null, (text: string, from: View) => void] {
  const [brought, setBrought] = useState<{ text: string; from: View; over: View | null } | null>(null);
  useEffect(() => {
    setBrought((now) => {
      if (!now || (now.over === null && now.from === view)) return now;
      return now.over === null ? { ...now, over: view } : now.over === view ? now : null;
    });
  }, [view]);
  const says = brought && view !== brought.from && (brought.over === null || brought.over === view);
  return [says ? brought.text : null, (text, from) => setBrought({ text, from, over: null })];
}

/** The person is at something else on the page, or not at the page: no window opens over it by itself. */
function busyElsewhere(): boolean {
  if (document.hidden || document.querySelector('dialog[open]')) return true;
  const at = document.activeElement;
  return at instanceof HTMLIFrameElement || (at instanceof HTMLElement && at.matches('input:not([type=radio], [type=checkbox]), textarea, select, [contenteditable]'));
}

/**
 * The AI the person chose signs in as soon as its workspace is there; without one, nothing starts by itself any more. The
 * server's own is there with the workspace: then it is the `agent` that is connected.
 */
function useSignInWhenReady(ws: WorkspaceStep, stuck: boolean, reachable: boolean, agent: AgentName | null | undefined): void {
  const { chosen, login } = useSignIn();
  const ended = stuck || !(ws.kind === 'making' || ws.kind === 'ready' || ws.kind === 'loading');
  const signingIn = login !== null;
  useEffect(() => {
    if (!chosen) return;
    if (ended) {
      chooseForLater(null);
      return;
    }
    if (!hasSignIn(chosen)) {
      if (!agent) return;
      chooseForLater(null);
      if (!busyElsewhere()) beginRequest();
      return;
    }
    if (!reachable || signingIn) return;
    const start = () => {
      if (!busyElsewhere()) beginAtOnce(chosen, beginRequest);
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => document.removeEventListener('visibilitychange', start);
  }, [chosen, ended, reachable, signingIn, agent]);
}

/** Nothing on the board can change: it waits for the person's own computer, or its workspace could not be made. */
const isStuck = (ws: WorkspaceStep): boolean => ws.kind === 'waiting' || (ws.kind === 'making' && !beingMade(ws));

/** `choosing`: the person is choosing their first tiles. `offered`: the offer stood after the steps in this load. */
function viewOf({ steps, focus }: FirstStepsCard, { choosing, offered, chosen }: { choosing: boolean; offered: boolean; chosen: boolean }): View {
  if (isStuck(steps.workspace)) return 'ai';
  if (choosing || focus?.part === 'tiles') return 'tiles';
  const over = steps.agent && steps.asked ? 'end' : 'ai';
  if (focus?.part === 'ai' || chosen) return over;
  if (!steps.tile) return 'tiles';
  return !steps.look && !offered ? 'look' : over;
}

/** What the card shows, and whether both steps are done. */
function useView(card: FirstStepsCard): { view: View; stepsDone: boolean; setChoosing: (choosing: boolean) => void } {
  const { steps } = card;
  // The card holds the first step until the person added tiles or skipped it.
  const [choosing, setChoosing] = useState(false);
  // A look that can be stored only now does not take the place of the offer.
  const [offered, setOffered] = useState(false);
  const { chosen } = useSignIn();
  const view = viewOf(card, { choosing, offered, chosen: Boolean(chosen) });
  const stepsDone = steps.tile && (steps.look || offered);
  const settled = !isStuck(steps.workspace) && steps.workspace.kind !== 'loading';
  useEffect(() => {
    if (view === 'ai' && stepsDone && settled) setOffered(true);
  }, [view, stepsDone, settled]);
  return { view, stepsDone, setChoosing };
}

/** Asked for: the heading, or the offer's, takes the focus, which brings it into view; from the settings, once their window is gone. */
function useFocusWhenAsked(focus: FirstStepsCard['focus'], covered: boolean) {
  const heading = useRef<HTMLHeadingElement>(null);
  const offer = useRef<HTMLHeadingElement>(null);
  const focused = useRef<typeof focus>(null);
  useEffect(() => {
    if (!focus || covered || focused.current === focus) return;
    focused.current = focus;
    (focus.part === 'ai' ? (offer.current ?? heading.current) : heading.current)?.focus();
  }, [focus, covered]);
  return { heading, offer };
}

interface StepProps {
  card: FirstStepsCard;
  /** Says what the step brought, above the next thing that the card shows. */
  bring: (text: string, from: View) => void;
}

function TilesStep({ card, bring, setChoosing }: StepProps & { setChoosing: (choosing: boolean) => void }) {
  const { kind } = card.steps.workspace;
  return (
    <Step n={null} state="open" next title={t('Choose your first tiles')}>
      <FirstTiles
        workspaceReady={kind === 'ready' || kind === 'making'}
        making={kind === 'making'}
        onChoosing={() => setChoosing(true)}
        onSkip={() => {
          setChoosing(false);
          card.skip();
        }}
        onAdded={(titles) => {
          bring(t('Added 1 tile. Press it to make your first entry.|Added {n} tiles. Press one to make your first entry.', { n: titles.length }), 'tiles');
          setChoosing(false);
          card.leave('tiles');
        }}
      />
    </Step>
  );
}

function LookStep({ card, bring, onDone }: StepProps & { onDone: () => void }) {
  return (
    <Step n={null} state="open" next title={t('Choose your look')}>
      <FirstLook
        onDone={(look) => {
          if (look) bring(t('Your board has the look {look} now.', { look }), 'look');
          card.lookAnswered();
          onDone();
        }}
      />
    </Step>
  );
}

interface Props {
  card: FirstStepsCard;
  /** The settings window stands over the board. */
  covered: boolean;
  /** Opens the workspace settings; `leave`, at the way back from a workspace of one's own. */
  onWorkspaceSettings: (leave?: boolean) => void;
  /** Opens the chat on the builder (on the assistant without the builder). */
  onBuilder: () => void;
}

export function FirstSteps({ card, covered, onWorkspaceSettings, onBuilder }: Props) {
  const { workspace, agent } = card.steps;
  const headingId = useId();
  const { heading, offer } = useFocusWhenAsked(card.focus, covered);
  const { view, stepsDone, setChoosing } = useView(card);
  const step = STEPS.indexOf(view);
  const [brought, bring] = useBrought(view);
  const reachable = canReach(useWorkspace());
  useSignInWhenReady(workspace, isStuck(workspace), reachable, card.steps.agent);
  const toHeading = () => heading.current?.focus();

  return (
    <section className="first-steps" aria-labelledby={headingId} data-testid="first-steps">
      <div className="tile-bar first-steps-bar">
        <h2 className="tile-title" id={headingId} tabIndex={-1} ref={heading}>
          {t('First steps')}
        </h2>
        {step >= 0 && <span className="first-steps-count">{t('Step {n} of {total}', { n: step + 1, total: STEPS.length })}</span>}
        <button type="button" className="button button-small" title={t('First steps, in the account menu, brings it back.')} onClick={card.hide}>
          {t('Hide')}
        </button>
      </div>
      <div className="first-steps-body">
        {brought !== null && (
          <p className="first-steps-lead" role="status" data-testid="first-steps-brought">
            {brought}
          </p>
        )}
        {view === 'end' && (
          <p className="first-steps-lead" role="status">
            {t('Everything is set up. Add another tile any time with +.')}
          </p>
        )}
        {view === 'ai' && (
          <AiOffer
            workspace={workspace}
            reachable={reachable}
            agent={agent}
            headingRef={offer}
            // Asked for before the steps were done: back to them. Else the card has done its work.
            onNotNow={() => {
              if (stepsDone) return card.hide();
              card.leave('ai');
              toHeading();
            }}
            onWorkspaceSettings={onWorkspaceSettings}
            onWrite={onBuilder}
          />
        )}
        {step >= 0 && (
          <ol className="first-steps-list" aria-label={t('Steps')} start={step + 1}>
            {view === 'tiles' && <TilesStep card={card} bring={bring} setChoosing={setChoosing} />}
            {view === 'look' && <LookStep card={card} bring={bring} onDone={toHeading} />}
          </ol>
        )}
        <a className="first-steps-help" href={HELP_PATH} onClick={linkTo(HELP_PATH)}>
          {t('How it works')}
        </a>
      </div>
    </section>
  );
}
