// "Check" in the agents panel: whether an agent is kept from its own login, as
// three points, each with its state and one plain sentence; a "Check" that says first that it uses
// the user's own model allowance; a calm state while it runs; and the steps of the last check on
// request. A point that failed says what to do; one that is not possible is a fact about that agent,
// stated once and not as a failure. The third point follows the assistant's level of internet;
// at `open` it is the user's choice, neither a pass nor a failure. A point that
// this board does not protect yet is "Not built yet", with what that
// means for the user; "Check" is offered only when a check can confirm at least one point.
//
// A check whose agent stopped before every step was done is shown as what it
// is: "Not checked" on a point it did not finish, one line that says so, its steps not done marked
// "Not done" in a plain colour, and "Check again"; "Failed" and the alarm only for a step that failed.
// A point that shows what an earlier check found says from when. What the runner says about a step
// comes with its code and is shown in the page's language.

import { useState } from 'react';
import { AlertIcon, CheckIcon, GlobeIcon, LockIcon, SpinnerIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { waitingWord } from '../components/Waking.tsx';
import { errorSentence, notWoken, offlineSentence } from '../error-sentence.ts';
import { formatDate, t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { HubError } from '../request.ts';
import type { AgentInfo, AgentSeparation, CheckDetails, SeparationState } from '../server/index.ts';
import { AGENT_SERVICES, SEPARATION_POINTS, type AgentName } from '../shared/index.ts';
import { checkDetails, startCheck } from './agents.ts';
import { CheckSteps } from './CheckSteps.tsx';
import { NOT_CHECKED, sentence, STATE_LABELS } from './separation-words.ts';

/** Whether a check can confirm a point in this state: not one that is not built, not possible, or open by the user's choice. */
const checkable = (state: SeparationState): boolean => state === 'unconfirmed' || state === 'confirmed' || state === 'failed';

const anyPoint = (separation: AgentSeparation, is: (state: SeparationState) => boolean): boolean => SEPARATION_POINTS.some((point) => is(separation[point]));

function dateText(iso: string): string {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? formatDate(at, { day: 'numeric', month: 'short' }) : '';
}

function errorText(error: unknown): string {
  if (error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error)) return offlineSentence(error);
  return errorSentence(error);
}

/** Whether the last check says something of the agent as it is now, and what else it is of. */
function ageOf({ separation, version, separationRev }: AgentInfo): 'current' | 'version' | 'way' {
  if (separation.version !== null && version !== null && separation.version !== version) return 'version';
  // A result counts for the way the workspace runs the CLI as well (separationRev).
  return separation.separationRev !== null && separation.separationRev !== separationRev ? 'way' : 'current';
}

/** The last check, which counts, stopped before it was finished. */
const isIncomplete = (agent: AgentInfo): boolean => agent.separation.incomplete && ageOf(agent) === 'current';

interface SeparationProps {
  name: AgentName;
  agent: AgentInfo;
  online: boolean;
  /** The workspace wakes: a check that is started waits for it at the hub, and says so. */
  waking: boolean;
  /** The agent can run now: signed in, not paused, its time not up. */
  available: boolean;
  /** A check of any of the user's agents is going (one at a time). */
  anyChecking: boolean;
}

export function SeparationSection({ name, agent, online, waking, available, anyChecking }: SeparationProps) {
  const [confirming, setConfirming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [details, setDetails] = useState<CheckDetails | null | 'loading' | 'none'>(null);
  const [error, setError] = useState<string | null>(null);
  const label = AGENT_SERVICES[name];
  const { separation } = agent;
  const checking = separation.checking !== null;
  // "Check" only where a check can confirm at least one point.
  const checkOffered = anyPoint(separation, checkable);
  const canStart = online && available && !anyChecking && !starting;

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await startCheck(name);
      setConfirming(false);
      setDetails(null);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setStarting(false);
    }
  };

  const toggleDetails = async () => {
    if (details !== null) {
      setDetails(null);
      return;
    }
    setDetails('loading');
    try {
      setDetails((await checkDetails(name)) ?? 'none');
    } catch (failure) {
      setDetails(null);
      setError(errorText(failure));
    }
  };

  return (
    <section
      className="separation"
      aria-label={t('How {agent} is kept from its own sign-in', { agent: label })}
      data-testid="separation"
      data-failed={anyPoint(separation, (state) => state === 'failed') ? '' : undefined}
    >
      <header className="separation-head">
        <p className="separation-title">
          <LockIcon size={12} />
          {t('Kept from its own sign-in')}
        </p>
        {checkOffered && !checking && !confirming && (
          <button
            type="button"
            className="button button-small"
            disabled={!canStart}
            title={!online ? t('Your AI is offline') : !available ? t('{agent} cannot run now', { agent: label }) : anyChecking ? t('Another check is going') : undefined}
            onClick={() => setConfirming(true)}
          >
            {isIncomplete(agent) ? t('Check again') : t('Check')}
          </button>
        )}
      </header>

      {checkOffered && confirming && !checking && (
        <Confirm label={label} canStart={canStart} starting={starting} waking={waking} onStart={() => void start()} onCancel={() => setConfirming(false)} />
      )}

      {checking && (
        <p className="separation-checking" role="status" data-testid="separation-checking">
          <SpinnerIcon size={12} />
          <span>{t('Checking {agent}: two short runs, usually a minute or two. Messages you send meanwhile wait until it is done.', { agent: label })}</span>
        </p>
      )}

      <Points separation={separation} />
      <Notes label={label} agent={agent} checkOffered={checkOffered} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {checkOffered && separation.checkedAt && !checking && (
        <button type="button" className="link-button separation-details-button" aria-expanded={details !== null} onClick={() => void toggleDetails()}>
          {details === null ? t('Show the steps of the last check') : t('Hide the steps')}
        </button>
      )}
      {details === 'loading' && <LoadingRows n={2} />}
      {details === 'none' && <p className="separation-note">{t('There is no check to show yet.')}</p>}
      {details !== null && typeof details === 'object' && <CheckSteps steps={details.steps} />}
    </section>
  );
}

/** What a check does and costs, before it is started. */
function Confirm({ label, canStart, starting, waking, onStart, onCancel }: { label: string; canStart: boolean; starting: boolean; waking: boolean; onStart: () => void; onCancel: () => void }) {
  return (
    <div className="separation-confirm" role="group" aria-label={t('Check {agent}', { agent: label })}>
      <p>
        {t('A check runs two short runs of {agent}, one as the builder and one as the assistant, to confirm what it can reach. They use a little of your own model allowance.', { agent: label })}
      </p>
      <div className="separation-confirm-actions">
        <button type="button" className="button button-small button-primary" disabled={!canStart} data-waiting={starting && waking ? '' : undefined} onClick={onStart}>
          {starting && <SpinnerIcon size={12} />}
          {starting && waking ? waitingWord() : t('Start the check')}
        </button>
        <button type="button" className="button button-small" onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </div>
  );
}

function StateIcon({ state }: { state: SeparationState }) {
  if (state === 'confirmed') return <CheckIcon size={12} />;
  if (state === 'failed') return <AlertIcon size={12} />;
  if (state === 'open') return <GlobeIcon size={12} />;
  return <span className="separation-dot" aria-hidden="true" />;
}

function Points({ separation }: { separation: AgentSeparation }) {
  return (
    <ul className="separation-points">
      {SEPARATION_POINTS.map((point) => {
        const state = separation[point];
        const notChecked = state === 'unconfirmed' && separation.unfinished.includes(point);
        const from = separation.keptFrom[point];
        return (
          <li key={point} className="separation-point" data-point={point} data-state={state} data-unfinished={notChecked ? '' : undefined}>
            <span className="separation-icon">
              <StateIcon state={state} />
            </span>
            <span className="separation-text">
              {sentence(point, state, separation.internet)}
              {from && <span className="separation-kept">{t('From the check of {date}.', { date: dateText(from) })}</span>}
            </span>
            <span className="separation-chip">{notChecked ? NOT_CHECKED() : STATE_LABELS[state]()}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** What the last check was of, and what follows from it. */
function Notes({ label, agent, checkOffered }: { label: string; agent: AgentInfo; checkOffered: boolean }) {
  const { separation } = agent;
  const { version, checkedAt } = separation;
  const age = ageOf(agent);
  const checking = separation.checking !== null;
  // The hub never says `failed` for a point that is not built.
  const failed = anyPoint(separation, (state) => state === 'failed');
  const notBuilt = anyPoint(separation, (state) => state === 'not_built');
  const checkedFor = (date: string) => {
    if (age === 'version') return t('Checked for version {version} on {date}; this is version {current} now, so it needs a new check.', { version: version!, date, current: agent.version ?? '' });
    if (age === 'way') return t('Checked for version {version} on {date}; {agent} runs another way since then, so it needs a new check.', { version: version!, date, agent: label });
    return t('Checked for version {version} on {date}.', { version: version!, date });
  };
  return (
    <>
      {checkOffered && version !== null && checkedAt && (
        <p className="separation-note" data-testid="separation-version">
          {checkedFor(dateText(checkedAt))}
        </p>
      )}
      {/* An agent that stopped early, and nothing it did showed a leak. */}
      {isIncomplete(agent) && !failed && !checking && (
        <p className="separation-note separation-incomplete" data-testid="separation-incomplete">
          {t('{agent} stopped before the check was finished. What it did do was fine.', { agent: label })}
        </p>
      )}
      {failed && (
        <p className="separation-failed" role="alert">
          <AlertIcon size={12} />
          <span>
            {t("Tell the administrator of this server. Until it is fixed, do not use {agent} for routines that read other people's text, such as mail or web pages.", { agent: label })}
          </span>
        </p>
      )}
      {/* A fact about this board, not a failure, and nothing to report. */}
      {notBuilt && (
        <p className="separation-not-built" data-testid="separation-not-built">
          {t("{agent} is fine for chatting. Until this server keeps it from its own sign-in, do not use it for routines that read other people's text, such as mail or web pages.", { agent: label })}
        </p>
      )}
      {separation.problem && !checking && (
        <p className="separation-note separation-problem" data-testid="separation-problem">
          {/* Why the last check ended without a result: the hub's sentence in the page's language. */}
          {saidText(separation.problem, separation.problemSaid)}
        </p>
      )}
    </>
  );
}
