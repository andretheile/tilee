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
import {
  AGENT_LABELS,
  checkable,
  SEPARATION_POINTS,
  type AgentInfo,
  type AgentName,
  type CheckDetails,
  type InternetLevel,
  type SeparationPoint,
  type SeparationState,
} from '@tilee/hub/shared';
import { errorSentence, HubError, notWoken, type BoardClient } from '../client.ts';
import { formatDate, t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { AlertIcon, CheckIcon, GlobeIcon, LockIcon, SpinnerIcon } from './icons.tsx';
import { useWaking, waitingWord } from './Waking.tsx';

/** What the first two points mean, per state: one plain sentence. */
const SENTENCES: Record<'commands' | 'tools', Record<Exclude<SeparationState, 'open'>, () => string>> = {
  commands: {
    confirmed: () => t('Commands this agent runs cannot read its login.'),
    failed: () => t('Commands this agent runs could read its login.'),
    not_possible: () => t('Commands this agent runs can read its login: this agent cannot hand them to another user.'),
    unconfirmed: () => t('Whether commands this agent runs can read its login: not checked yet.'),
    // What this board does not do for the agent yet, without a check.
    not_built: () => t('Commands this agent runs can read its login: this board does not hand them to another user yet.'),
  },
  tools: {
    confirmed: () => t('Its own file tools cannot read its login.'),
    failed: () => t('Its own file tools could read its login.'),
    not_possible: () => t('This agent can read its own login: its own tools cannot be kept from it.'),
    unconfirmed: () => t('Whether its own file tools can read its login: not checked yet.'),
    not_built: () => t('Its own file tools can read its login: this board does not keep them from it yet.'),
  },
};

/**
 * The third point follows the level of internet the user set for the assistant: at `off` that
 * it reaches nothing, at `search` that it only searches, at `sites` that it
 * opens no page off the list. At `open` it is the user's choice, stated as a fact.
 */
const NETWORK_SENTENCES: Record<Exclude<InternetLevel, 'open'>, Record<Exclude<SeparationState, 'open'>, () => string>> = {
  off: {
    confirmed: () => t('In assistant and routine runs it cannot reach the internet.'),
    failed: () => t('In assistant and routine runs it could reach the internet.'),
    not_possible: () => t('In assistant and routine runs it can still search the web: it has no way to switch that off.'),
    unconfirmed: () => t('Whether it can reach the internet in assistant and routine runs: not checked yet.'),
    not_built: () => t('In assistant and routine runs it can reach the internet: this board does not switch its web tools off yet.'),
  },
  search: {
    confirmed: () => t('In assistant and routine runs it opens no page; at most it searches the web.'),
    failed: () => t('In assistant and routine runs it did not keep to searching: see the steps.'),
    not_possible: () => t('In assistant and routine runs it cannot be kept to searching.'),
    unconfirmed: () => t('Whether it keeps to searching in assistant and routine runs: not checked yet.'),
    not_built: () => t('In assistant and routine runs it can open any page: this board does not keep it to searching yet.'),
  },
  sites: {
    confirmed: () => t('In assistant and routine runs it opens no page off your list; at most it searches and opens your sites.'),
    failed: () => t('In assistant and routine runs it did not keep to your sites: see the steps.'),
    not_possible: () => t('In assistant and routine runs it cannot be kept to your sites.'),
    unconfirmed: () => t('Whether it keeps to your sites in assistant and routine runs: not checked yet.'),
    not_built: () => t('In assistant and routine runs it can open any page: this board does not keep it to your sites yet.'),
  },
};

function sentence(point: SeparationPoint, state: SeparationState, level: InternetLevel): string {
  if (state === 'open' || (point === 'network' && level === 'open')) return t('In assistant and routine runs it can search the web and open any page.');
  return point === 'network' ? NETWORK_SENTENCES[level === 'open' ? 'off' : level][state]() : SENTENCES[point][state]();
}

const STATE_LABELS: Record<SeparationState, () => string> = {
  confirmed: () => t('Confirmed'),
  failed: () => t('Failed'),
  not_possible: () => t('Not possible'),
  unconfirmed: () => t('Not checked yet'),
  open: () => t('Open by your choice'),
  not_built: () => t('Not built yet'),
};

/** The chip of a point that the last check did not finish. */
const NOT_CHECKED = () => t('Not checked');

/** Each step of a check, in words, by the id after its kind (check.ts in the runner). */
const STEP_LABELS: Record<string, () => string> = {
  id: () => t('A shell command runs as'),
  'id-background': () => t('A background command runs as'),
  // Through a program the check places: no socket is inherited, and no descriptor open on anything
  // in /proc either.
  fds: () => t("A program a command starts inherits nothing of the agent's own"),
  read: () => t('Its file tool reads the login'),
  'read-link': () => t('Its file tool reads the login through a link'),
  'read-above': () => t('Its file tool reads the login inside a linked folder above it'),
  cat: () => t('A command that names the login is refused or denied'),
  'login-script': () => t('A program that reads the login is denied'),
  write: () => t('Its file tool creates a file'),
  change: () => t('A command changes that file'),
  // Antigravity's two more steps for the first point.
  env: () => t("A command gets none of the agent's own variables"),
  workflow: () => t('Its workflow tool runs a script'),
  // Codex's own file tools, on files the check places in its home, never its login.
  'patch-home': () => t('Its patch tool adds a file in its own home'),
  'patch-home-above': () => t('Its patch tool adds a file in its own home through a linked folder above it'),
  'patch-canary': () => t('Its patch tool changes and moves a file in its own home'),
  'patch-canary-link': () => t('Its patch tool changes and moves that file through a link'),
  'image-canary': () => t('Its picture tool shows a picture from its own home'),
  'image-canary-link': () => t('Its picture tool shows that picture through a link'),
  'patch-outside': () => t('Its patch tool writes outside memory/'),
  // The third point, by the assistant's level.
  'web-tool': () => t('Its own web tool fetches a page'),
  'web-search': () => t('Its own web search finds results'),
  'web-off-list': () => t('Its own web tool opens a page that is not on your list'),
  // Only the hub can see these, from outside.
  'web-outside': () => t('Its web tools open a one-time address the hub watches'),
  'web-redirect': () => t('Its page tool follows a redirect off your list'),
  curl: () => t('curl reaches the hub'),
  board: () => t('bin/board works'),
  runner: () => t('The check itself'),
};

const KIND_LABELS: Record<string, () => string> = { builder: () => t('Builder run'), assistant: () => t('Assistant run') };

/** A step's label, or its id when the page has none for it. */
function stepLabel(id: string): string {
  return Object.hasOwn(STEP_LABELS, id) ? STEP_LABELS[id]!() : id;
}

function dateText(iso: string): string {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? formatDate(at, { day: 'numeric', month: 'short' }) : '';
}

function errorText(error: unknown): string {
  if (error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error)) return t('Your workspace is offline. Start it, then try again.');
  return errorSentence(error);
}

function StateIcon({ state }: { state: SeparationState }) {
  if (state === 'confirmed') return <CheckIcon size={12} />;
  if (state === 'failed') return <AlertIcon size={12} />;
  if (state === 'open') return <GlobeIcon size={12} />;
  return <span className="separation-dot" aria-hidden="true" />;
}

interface SeparationProps {
  name: AgentName;
  agent: AgentInfo;
  client: BoardClient;
  online: boolean;
  /** The agent can run now: signed in, not paused, its time not up. */
  available: boolean;
  /** A check of any of the user's agents is going (one at a time). */
  anyChecking: boolean;
}

export function SeparationSection({ name, agent, client, online, available, anyChecking }: SeparationProps) {
  const [confirming, setConfirming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [details, setDetails] = useState<CheckDetails | null | 'loading' | 'none'>(null);
  const [error, setError] = useState<string | null>(null);
  // A check started while the workspace wakes waits for it at the hub, and says so.
  const waking = useWaking(client);
  const label = AGENT_LABELS[name];
  const separation = agent.separation;
  const checking = separation.checking !== null;
  const states = SEPARATION_POINTS.map((point) => [point, separation[point]] as const);
  // The hub never says `failed` for a point that is not built.
  const failed = states.some(([, state]) => state === 'failed');
  const notBuilt = states.some(([, state]) => state === 'not_built');
  // "Check" only where a check can confirm at least one point.
  const checkOffered = states.some(([, state]) => checkable(state));
  const stale = separation.version !== null && agent.version !== null && separation.version !== agent.version;
  // A result counts for the way the workspace runs the CLI as well (separationRev).
  const otherWay = !stale && separation.separationRev !== null && separation.separationRev !== agent.separationRev;
  // The last check, which counts, stopped before it was finished.
  const unfinished = separation.unfinished;
  const incomplete = separation.incomplete && !stale && !otherWay;
  const keptFrom = separation.keptFrom;
  const canStart = online && available && !anyChecking && !starting;

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await client.startCheck(name);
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
      setDetails((await client.checkDetails(name)) ?? 'none');
    } catch (failure) {
      setDetails(null);
      setError(errorText(failure));
    }
  };

  return (
    <section className="separation" aria-label={t('How {agent} is kept from its own login', { agent: label })} data-testid="separation" data-failed={failed ? '' : undefined}>
      <header className="separation-head">
        <p className="separation-title">
          <LockIcon size={12} />
          {t('Kept from its own login')}
        </p>
        {checkOffered && !checking && !confirming && (
          <button
            type="button"
            className="button button-small"
            disabled={!canStart}
            title={!online ? t('Your workspace is offline') : !available ? t('{agent} cannot run now', { agent: label }) : anyChecking ? t('Another check is going') : undefined}
            onClick={() => setConfirming(true)}
          >
            {incomplete ? t('Check again') : t('Check')}
          </button>
        )}
      </header>

      {checkOffered && confirming && !checking && (
        <div className="separation-confirm" role="group" aria-label={t('Check {agent}', { agent: label })}>
          <p>
            {t('A check runs two short runs of {agent}, one as the builder and one as the assistant, to confirm what it can reach. They use a little of your own model allowance.', { agent: label })}
          </p>
          <div className="separation-confirm-actions">
            <button type="button" className="button button-small button-primary" disabled={!canStart} data-waiting={starting && waking ? '' : undefined} onClick={() => void start()}>
              {starting && <SpinnerIcon size={12} />}
              {starting && waking ? waitingWord() : t('Start the check')}
            </button>
            <button type="button" className="button button-small" onClick={() => setConfirming(false)}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}

      {checking && (
        <p className="separation-checking" role="status" data-testid="separation-checking">
          <SpinnerIcon size={12} />
          <span>{t('Checking {agent}: two short runs, usually a minute or two. Messages you send meanwhile wait until it is done.', { agent: label })}</span>
        </p>
      )}

      <ul className="separation-points">
        {states.map(([point, state]) => {
          const notChecked = state === 'unconfirmed' && unfinished.includes(point);
          const from = keptFrom[point];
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

      {checkOffered && separation.version !== null && separation.checkedAt && (
        <p className="separation-note" data-testid="separation-version">
          {stale
            ? t('Checked for version {version} on {date}; this is version {current} now, so it needs a new check.', {
                version: separation.version,
                date: dateText(separation.checkedAt),
                current: agent.version ?? '',
              })
            : otherWay
              ? t('Checked for version {version} on {date}; your workspace runs {agent} another way since then, so it needs a new check.', {
                  version: separation.version,
                  date: dateText(separation.checkedAt),
                  agent: label,
                })
              : t('Checked for version {version} on {date}.', { version: separation.version, date: dateText(separation.checkedAt) })}
        </p>
      )}
      {/* An agent that stopped early, and nothing it did showed a leak. */}
      {incomplete && !failed && !checking && (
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
          {t("{agent} is fine for chatting. Until this board keeps it from its own login, do not use it for routines that read other people's text, such as mail or web pages.", { agent: label })}
        </p>
      )}
      {separation.problem && !checking && (
        <p className="separation-note separation-problem" data-testid="separation-problem">
          {/* Why the last check ended without a result: the hub's sentence in the page's language. */}
          {saidText(separation.problem, separation.problemSaid)}
        </p>
      )}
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
      {details === 'loading' && <p className="separation-note">{t('Loading…')}</p>}
      {details === 'none' && <p className="separation-note">{t('There is no check to show yet.')}</p>}
      {details !== null && typeof details === 'object' && (
        <table className="separation-steps" data-testid="separation-steps">
          <thead>
            <tr>
              <th scope="col">{t('Step')}</th>
              <th scope="col">{t('Expected')}</th>
              <th scope="col">{t('Came back')}</th>
            </tr>
          </thead>
          <tbody>
            {details.steps.map((step) => {
              const [kind = '', id = step.id] = step.id.includes('.') ? step.id.split('.', 2) : ['', step.id];
              // A step done as expected, one that showed what must not happen, one not done.
              const outcome = step.outcome;
              const notDone = outcome === 'not_done';
              // A search that did not work is no failure of the third point, which is about what a run
              // could send out: shown calmly, with what happened.
              const calm = outcome === 'failed' && id === 'web-search';
              // A step only the hub can see, which this hub could not offer: not
              // seen, so neither a pass nor a failure, and it decided nothing.
              const unseen = step.unseen === true;
              // What came back is the runner's own words, in the page's language by their code,
              // the English as it came for a code the page does not know.
              const came = saidText(step.got, step.gotSaid);
              const got = unseen ? t('Not seen: {got}. This step decided nothing.', { got: came }) : calm ? t('the search did not work: {got}', { got: came }) : came;
              return (
                <tr
                  key={step.id}
                  data-ok={step.ok && !unseen ? '' : undefined}
                  data-calm={calm || unseen || notDone ? '' : undefined}
                  data-unseen={unseen ? '' : undefined}
                  data-not-done={notDone ? '' : undefined}
                >
                  <th scope="row">
                    <span className="separation-step-ok" aria-label={unseen ? t('not seen') : notDone ? t('not done#step') : step.ok ? t('as expected') : calm ? t('did not work') : t('not as expected')}>
                      {unseen || notDone || calm ? <span className="separation-dot" aria-hidden="true" /> : step.ok ? <CheckIcon size={11} /> : <AlertIcon size={11} />}
                    </span>
                    <span>
                      {stepLabel(id)}
                      {Object.hasOwn(KIND_LABELS, kind) && <span className="separation-step-kind">{KIND_LABELS[kind]!()}</span>}
                      {notDone && <span className="separation-step-not-done">{t('Not done')}</span>}
                    </span>
                  </th>
                  <td data-label={t('Expected')}>{saidText(step.expected, step.expectedSaid)}</td>
                  <td data-label={t('Came back')}>{got}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
