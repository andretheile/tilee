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
import { Step } from '../../components/Steps.tsx';
import { linkTo } from '../../hooks.ts';
import { t } from '../../i18n/index.ts';
import { HELP_PATH } from '../../parts/Foot.tsx';
import { place } from '../../parts/offers.ts';
import { canReach } from '../../rules/workspace.ts';
import { useSurroundings } from '../surroundings.ts';
import { useBeginRequest } from './first-request.ts';
import { AiOffer } from './AiOffer.tsx';
import type { FirstStepsCard } from './card.ts';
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

/** The AI the person chose signs in as soon as its workspace is there; without one, nothing starts by itself any more. */
function useSignInWhenReady(ws: WorkspaceStep, stuck: boolean, reachable: boolean): void {
  const beginRequest = useBeginRequest();
  const { chosen, login } = useSignIn();
  const ended = stuck || !(ws.kind === 'making' || ws.kind === 'ready' || ws.kind === 'loading');
  const signingIn = login !== null;
  useEffect(() => {
    if (!chosen) return;
    if (ended) {
      chooseForLater(null);
      return;
    }
    if (!reachable || signingIn) return;
    const start = () => {
      if (!busyElsewhere()) beginAtOnce(chosen, beginRequest);
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => document.removeEventListener('visibilitychange', start);
  }, [chosen, ended, reachable, signingIn, beginRequest]);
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
  const { steps, focus } = card;
  const { workspace: runner } = useSurroundings();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const offerRef = useRef<HTMLHeadingElement>(null);
  // The person is choosing their first tiles: the card holds that step until they added or skipped.
  const [choosing, setChoosing] = useState(false);
  // The offer stood after the steps in this load: a look that can be stored only now does not take its place.
  const [offered, setOffered] = useState(false);

  // Asked for: the heading, or the offer's, takes the focus, which brings it into view; from the
  // settings, once their window is gone.
  const focused = useRef<typeof focus>(null);
  useEffect(() => {
    if (!focus || covered || focused.current === focus) return;
    focused.current = focus;
    (focus.part === 'ai' ? (offerRef.current ?? headingRef.current) : headingRef.current)?.focus();
  }, [focus, covered]);

  const ws = steps.workspace;
  const reachable = canReach(runner);
  // Nothing on the board can change: it waits for the person's own computer, or its workspace could not be made.
  const stuck = ws.kind === 'waiting' || (ws.kind === 'making' && !beingMade(ws));
  const { chosen } = useSignIn();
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

  const [brought, bring] = useBrought(view);
  useSignInWhenReady(ws, stuck, reachable);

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
                    bring(t('Added 1 tile. Press it to make your first entry.|Added {n} tiles. Press one to make your first entry.', { n: titles.length }), 'tiles');
                    tilesOver();
                  }}
                />
              </Step>
            )}
            {view === 'look' && (
              <Step n={null} state="open" next title={t('Choose your look')}>
                <FirstLook
                  onDone={(look) => {
                    if (look) bring(t('Your board has the look {look} now.', { look }), 'look');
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
