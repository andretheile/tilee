// Server mode: the agents panel, the guided sign-in
// dialog, and the notice before a login ends. The panel shows how long each agent is available, with
// "Extend", "Pause", "Resume" and "Sign out now", and whether each agent is kept from its own login,
// with "Check" (Separation.tsx); the sign-in dialog asks first how long the agent stays signed in,
// and says where the login is kept.
//
// The sign-in happens on the vendor's own site, in a new tab opened without an opener. The dialog
// shows the host of that link before the user opens it, the user code of a device-code sign-in that has one,
// and, when the CLI waits for one, a field for the code the vendor shows; that code is encrypted
// in this browser for the user's workspace (login-crypto.ts) before it leaves the page.
//
// Antigravity: the link goes to Google's sign-in, and the code comes from
// Antigravity's own page that Google sends the browser to; each link takes one code.

import { useEffect, useRef, useState } from 'react';
import {
  AGENT_LABELS,
  AGENT_NAMES,
  SEPARATION_POINTS,
  STAY_SIGNED_IN,
  type AgentInfo,
  type AgentName,
  type AgentState,
  type StaySignedIn,
} from '@tilee/hub/shared';
import { atText, availability, deadlines, leftText, PAUSE_CHOICES, STAY_LABELS, untilText, type Availability } from '../availability.ts';
import { canReach, errorSentence, HubError, isWaking, notWoken, type BoardClient, type ClientState, type LoginView } from '../client.ts';
import { fullTime, relativeTime, useNow, useNowUntil } from '../hooks.ts';
import { formatDate, t, tx, useLanguage } from '../i18n/index.ts';
import { AlertIcon, CheckIcon, ClockIcon, CloseIcon, CopyIcon, ExternalIcon, KeyIcon, LockIcon, PlugIcon, SpinnerIcon } from './icons.tsx';
import { initials } from './people.ts';
import { SeparationSection } from './Separation.tsx';
import { SleepChoice } from './Settings.tsx';
import { useWaking, waitingWord } from './Waking.tsx';
import { saidText, toldText } from '../i18n/said.ts';

/** Whose site the sign-in happens on. */
export const VENDORS: Record<AgentName, string> = {
  claude: 'Anthropic',
  codex: 'OpenAI',
  grok: 'SpaceXSI',
  antigravity: 'Google',
  copilot: 'GitHub',
  opencode: 'OpenCode',
};

/**
 * What the sign-in dialog says where a device sign-in has words of its own:
 * GitHub Copilot CLI's link is GitHub's device page, where the code shown here is entered;
 * Grok Build's link, without a code, is on cursor.com.
 */
const DEVICE_TEXT: Partial<Record<AgentName, { readonly openTitle?: string; readonly openNote?: string; readonly codeTitle?: string; readonly codeNote?: string }>> = {
  copilot: {
    get openTitle() {
      return t("Open GitHub's device page");
    },
    get codeTitle() {
      return t('Enter this code there, then come back');
    },
    get codeNote() {
      return t('Enter it on GitHub and confirm there. Nothing comes back through this page: GitHub Copilot CLI notices by itself when you are done, and this dialog says so.');
    },
  },
  grok: {
    get openNote() {
      return t("The sign-in page is on cursor.com and may say Cursor, as Grok Build's sign-in goes through it; choose your Grok account there.");
    },
  },
};

/**
 * Where "Sign out now" says more than signedOutText's sentence: GitHub Copilot
 * CLI's login stays valid at GitHub, where it is revoked.
 */
const SIGN_OUT_TEXT: Partial<Record<AgentName, () => string>> = {
  copilot: () =>
    t("Signing out removes GitHub Copilot CLI's login from your workspace. It does not revoke it at GitHub: that is done on GitHub under Settings, Applications, Authorized OAuth Apps, “GitHub Copilot CLI”."),
};

/**
 * What the sign-in dialog says where an agent's sign-in differs from "the vendor's site shows a code":
 * where the link goes, where the code comes from, and that a link takes one code.
 */
export const SIGN_IN_TEXT: Partial<
  Record<AgentName, { readonly lead: string; readonly openTitle: string; readonly openNote: string; readonly codeTitle: string; readonly codeFrom: string; readonly codeNote: string; readonly failedNote: string }>
> = {
  // Getters: each text is read in the page's language when it is shown.
  antigravity: {
    get lead() {
      return t("You sign in with your Google account on Google's own site, in a new tab. Antigravity's own page then shows a code, which you paste here. This board never sees your password, and Antigravity keeps its login in your workspace.");
    },
    get openTitle() {
      return t("Open Google's sign-in page");
    },
    get openNote() {
      return t("The link goes to Google. Sign in there with the Google account you use for Antigravity; afterwards Google sends you on to Antigravity's own page, antigravity.google, which shows a code.");
    },
    get codeTitle() {
      return t("Paste the code Antigravity's page shows");
    },
    codeFrom: 'antigravity.google',
    get codeNote() {
      return t('Each link takes one code. If the code is not accepted, start again for a new link.');
    },
    get failedNote() {
      return t('Each link takes one code: start again for a new link and a new code.');
    },
  },
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** The notice before a login ends appears this long before. */
const EXPIRY_NOTICE_MS = 14 * DAY_MS;

function errorText(error: unknown): string {
  if (error instanceof HubError) {
    if (error.code === 'workspace_offline' && !notWoken(error)) return t('Your workspace is offline. Start it, then try again.');
    if (error.code === 'not_signed_in') return t('Sign in to this agent first.');
    return errorSentence(error);
  }
  return t("Can't reach the hub. Check your connection and try again.");
}

/** When a login ends, exactly enough to plan for: "in 9 days, on 4 December", "tomorrow", "in 5 hours". */
function endsText(expiresAt: string, now: number): string {
  const at = Date.parse(expiresAt);
  if (at - now < DAY_MS) return relativeTime(expiresAt, now);
  const days = Math.round((at - now) / DAY_MS);
  const date = formatDate(at, { day: 'numeric', month: 'long' });
  return days === 1 ? t('tomorrow, on {date}', { date }) : t('in {n} day, on {date}|in {n} days, on {date}', { n: days, date });
}

/** "Signed in with a subscription, until 12 Dec", "Not signed in", ... */
function stateText(agent: Omit<AgentState, 'internetLevels'>, now: number, state: Availability): string {
  if (state.kind === 'ended') return t('Signed out {when}: the time you chose was up', { when: atText(state.at, now) });
  if (state.kind === 'paused') return t('Paused');
  if (state.kind === 'time-up') return t('The time you chose is up');
  if (agent.signedIn === false) return t('Not signed in');
  if (agent.signedIn === null) return t('Sign-in state unknown');
  if (agent.expiresAt) {
    const when = endsText(agent.expiresAt, now);
    if (agent.method === 'subscription') return t('Signed in with a subscription, ends {when}', { when });
    if (agent.method === 'api-key') return t('Signed in with an API key, ends {when}', { when });
    return t('Signed in, ends {when}', { when });
  }
  if (agent.method === 'subscription') return t('Signed in with a subscription');
  if (agent.method === 'api-key') return t('Signed in with an API key');
  return t('Signed in');
}

/**
 * What "Sign out now" does and does not end, as for every agent;
 * an agent whose login is revoked somewhere of its own says where (SIGN_OUT_TEXT).
 */
function signedOutText(name: AgentName): string {
  return (
    SIGN_OUT_TEXT[name]?.() ??
    t("Signing out removes {agent}'s login from your workspace. It does not end your session at {vendor}: sign out there too if you want that.", {
      agent: AGENT_LABELS[name],
      vendor: VENDORS[name],
    })
  );
}

/** The sentence under an agent about how long it is available, or null. */
function accessText(state: Availability, now: number, label: string): string | null {
  switch (state.kind) {
    case 'ready':
      return state.until === null
        ? t('Stays signed in until you sign it out.')
        : t('{left} left: your workspace signs {agent} out {when}.', { left: leftText(state.until - now), agent: label, when: atText(state.until, now) });
    case 'paused':
      return state.until === null
        ? t('Paused until you resume it. The chat and routines wait; refresh scripts keep running.')
        : t('Paused until {until}. The chat and routines wait; refresh scripts keep running.', { until: untilText(state.until, now) });
    case 'time-up':
      return t('Your workspace signs {agent} out as soon as it can. Nothing that needs {agent} runs until you sign in again.', { agent: label });
    case 'ended':
      return t('Connect to use it again.');
    default:
      return null;
  }
}

interface AccessControlsProps {
  name: AgentName;
  agent: AgentInfo;
  state: Availability;
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>) => Promise<void>;
  client: BoardClient;
}

/** "Stay signed in", "Extend", "Pause" and "Resume" for one agent that is signed in. */
function AccessControls({ name, agent, state, busy, run, client }: AccessControlsProps) {
  const [choosingPause, setChoosingPause] = useState(false);
  const stay = agent.access?.staySignedIn ?? 'always';
  const label = AGENT_LABELS[name];
  if (state.kind === 'paused') {
    return (
      <div className="agent-access-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void run(`resume:${name}`, () => client.resumeAgent(name))}>
          {busy === `resume:${name}` && <SpinnerIcon size={12} />}
          {t('Resume')}
        </button>
      </div>
    );
  }
  if (state.kind !== 'ready' && state.kind !== 'unknown') return null;
  if (choosingPause) {
    return (
      <div className="agent-access-actions agent-pause-choices" role="group" aria-label={t('Pause {agent}', { agent: label })}>
        <span className="agent-access-label">{t('Pause for')}</span>
        {PAUSE_CHOICES.map((choice) => (
          <button
            key={choice.label}
            type="button"
            className="button button-small"
            disabled={busy !== null}
            onClick={() => void run(`pause:${name}`, () => client.pauseAgent(name, choice.hours)).then(() => setChoosingPause(false))}
          >
            {choice.label}
          </button>
        ))}
        <button type="button" className="button button-small" onClick={() => setChoosingPause(false)}>
          {t('Cancel')}
        </button>
      </div>
    );
  }
  return (
    <div className="agent-access-actions">
      <label className="agent-stay">
        <span className="agent-access-label">{t('Stay signed in')}</span>
        <select
          className="input agent-stay-select"
          aria-label={t('How long {agent} stays signed in', { agent: label })}
          value={String(stay)}
          disabled={busy !== null}
          onChange={(event) => {
            const value = event.target.value === 'always' ? 'always' : (Number(event.target.value) as StaySignedIn);
            void run(`stay:${name}`, () => client.setStaySignedIn(name, value));
          }}
        >
          {STAY_SIGNED_IN.map((choice) => (
            <option key={String(choice)} value={String(choice)}>
              {STAY_LABELS[choice]}
            </option>
          ))}
        </select>
      </label>
      {stay !== 'always' && state.kind === 'ready' && (
        <button
          type="button"
          className="button button-small"
          title={t('Counts {duration} again from now', { duration: STAY_LABELS[stay] })}
          disabled={busy !== null}
          onClick={() => void run(`stay:${name}`, () => client.setStaySignedIn(name, stay))}
        >
          {busy === `stay:${name}` && <SpinnerIcon size={12} />}
          {t('Extend')}
        </button>
      )}
      <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setChoosingPause(true)}>
        {t('Pause')}
      </button>
    </div>
  );
}

function AgentMark({ agent }: { agent: AgentName }) {
  return (
    <span className="agent-mark" aria-hidden="true">
      {initials(AGENT_LABELS[agent])}
    </span>
  );
}

// --- the agents panel ------------------------------------------------------------------------

interface AgentsPanelProps {
  state: ClientState;
  client: BoardClient;
  /** Goes to the settings' Models and internet: model and thinking level. */
  onModels?: () => void;
  /** Shows the First steps card at its workspace's step, for an account without a workspace. */
  onFirstSteps?: () => void;
}

/** The settings' Agent sign-in: the agents in the workspace, each signed in, paused or out. */
export function AgentsPanel({ state, client, onModels, onFirstSteps }: AgentsPanelProps) {
  // The time left counts down, and a pause or a limit ends by itself, also while the panel is open.
  const ticking = useNow(15_000);
  const now = Math.max(ticking, useNowUntil(AGENT_NAMES.flatMap((name) => deadlines(state.agents?.agents[name]))));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The agent the user just signed out here: the panel says what that did and did not end. */
  const [signedOut, setSignedOut] = useState<AgentName | null>(null);
  const agents = state.agents;
  const installed = AGENT_NAMES.filter((name) => agents?.agents[name]?.installed);
  const missing = AGENT_NAMES.filter((name) => agents?.agents[name] && !agents.agents[name]?.installed);
  const online = agents?.workspace.online ?? state.board?.workspace?.online ?? false;
  // Signing in and out, and a check, wake a sleeping workspace and wait for it.
  const waking = isWaking(state.board?.workspace);
  // Without sleeping this is `online`.
  const reachable = online || (state.board?.workspace?.sleep !== undefined && canReach(state.board?.workspace));
  // The board is on the hub: there is no workspace for an agent to sign in to.
  const noWorkspace = state.workspaceMode === 'hub';
  const signingInTo = (name: AgentName) => state.login?.agent === name && state.login.phase !== 'done' && state.login.phase !== 'error' && state.login.phase !== 'choose';
  // Whose checks of how it is kept from its own login the details show.
  const checked = installed.filter((name) => agents?.separateUsers && agents.agents[name]?.signedIn !== false && !signingInTo(name));
  // The details open by themselves while a check runs or one of its points failed, and then stay
  // open until the person closes them: a check that ends well does not shut them under its reader.
  const checkNeedsEyes = checked.some((name) => {
    const separation = agents?.agents[name]?.separation;
    return separation && (separation.checking !== null || SEPARATION_POINTS.some((point) => separation[point] === 'failed'));
  });
  const [detailsOpen, setDetailsOpen] = useState(false);
  useEffect(() => {
    if (checkNeedsEyes) setDetailsOpen(true);
  }, [checkNeedsEyes]);

  useEffect(() => {
    void client.loadAgents();
  }, [client]);

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  };

  return (
      <div className="settings-body agents-panel">
        {noWorkspace && (
          <div className="dialog-notice dialog-notice-action" role="status" data-testid="agents-no-workspace">
            <p>
              <PlugIcon size={13} /> {t("You don't have a workspace yet. Your AI signs in there, so a workspace comes first.")}
            </p>
            {onFirstSteps && (
              <button type="button" className="button button-small button-primary" onClick={onFirstSteps}>
                {t('First steps')}
              </button>
            )}
          </div>
        )}
        {agents && !online && !noWorkspace && (
          <p className="dialog-notice" role="status">
            {waking ? (
              // It was asleep, and wakes now; what is started here waits for it.
              <>
                <SpinnerIcon size={13} /> {t('Your workspace is waking. What you start here waits for it a moment.')}
              </>
            ) : (
              <>
                <PlugIcon size={13} /> {t('Your workspace is offline. Signing in and out needs it running.')}
              </>
            )}
          </p>
        )}

        {agents && !agents.separateUsers && installed.length > 0 && (
          <p className="agents-separation-off" data-testid="separation-off">
            <LockIcon size={12} />{' '}
            {agents.workspace.ownMachine
              ? t('Your workspace runs on your own computer and has not said that it keeps each agent apart from its own login, which it does only in the container of compose.workspace.yaml. Start it that way.')
              : t('Your workspace does not run with separate users yet, so it cannot be checked whether each agent is kept from its own login. Your administrator can update it.')}
          </p>
        )}
        {/* Where the workspace runs. */}
        {agents?.workspace.ownMachine && (
          <p className="share-hint" data-testid="own-machine">
            {t('Your workspace runs on your own computer: your agents, their sign-ins and your tiles\' scripts are there, not on this server.')}
          </p>
        )}

        {!agents ? (
          <p className="share-hint">{t('Loading…')}</p>
        ) : noWorkspace ? null : installed.length === 0 ? (
          <p className="agents-empty">{t('Your workspace has not reported its agents yet. They show up here once it has started.')}</p>
        ) : (
          <ul className="agent-list" aria-label={t('Agents in your workspace')}>
            {installed.map((name) => {
              const agent = agents.agents[name]!;
              const active = agents.active === name;
              const logout = state.triggers.filter((t) => t.type === 'logout' && t.agent === name).at(-1);
              const signingIn = signingInTo(name);
              const available = availability(agent, now);
              const access = signingIn ? null : accessText(available, now, AGENT_LABELS[name]);
              return (
                <li key={name} className="agent-row" data-agent={name} data-signed-in={String(agent.signedIn)} data-availability={available.kind}>
                  <AgentMark agent={name} />
                  <div className="agent-text">
                    <p className="agent-name">{AGENT_LABELS[name]}</p>
                    <p className="agent-state" title={agent.expiresAt ? t('Ends {time}', { time: fullTime(agent.expiresAt) }) : undefined}>
                      <span className="agent-dot" aria-hidden="true" />
                      {signingIn ? t('Signing in…') : stateText(agent, now, available)}
                    </p>
                    {access && (
                      <p className="agent-access" data-testid="agent-access">
                        <ClockIcon size={11} />
                        <span>{access}</span>
                      </p>
                    )}
                    {!signingIn && agent.signedIn !== false && <AccessControls name={name} agent={agent} state={available} busy={busy} run={run} client={client} />}
                    {/* What the workspace says about it, such as a sign-out that did not work: plainly, with the agent. */}
                    {agent.detail && (
                      <p className="agent-detail" data-testid="agent-detail">
                        <AlertIcon size={12} />
                        {/* The runner's sentence in the page's language. */}
                        <span>{saidText(agent.detail, agent.detailSaid)}</span>
                      </p>
                    )}
                    {logout?.status === 'failed' && (
                      <p className="agent-detail agent-error" role="alert">
                        {logout.message ? saidText(logout.message, logout.messageSaid) : t('The sign-out did not work.')}
                      </p>
                    )}
                    {signedOut === name && agent.signedIn === false && (
                      <p className="agent-detail agent-signed-out" role="status" data-testid="agent-signed-out">
                        {signedOutText(name)}
                      </p>
                    )}
                  </div>
                  <div className="agent-actions">
                    <label className="agent-choice" title={agent.signedIn === false ? t('Sign in first') : t('This agent answers the chat')}>
                      <input
                        type="radio"
                        name="active-agent"
                        checked={active}
                        disabled={agent.signedIn === false || busy !== null}
                        onChange={() => void run(`active:${name}`, () => client.setActiveAgent(name))}
                      />
                      <span>{t('Chat')}</span>
                    </label>
                    {agent.signedIn !== true ? (
                      <button
                        type="button"
                        className="button button-small button-primary"
                        disabled={!reachable || signingIn}
                        onClick={() => void client.startLogin(name)}
                      >
                        <KeyIcon size={12} />
                        {agent.signedIn === false ? t('Connect') : t('Sign in')}
                      </button>
                    ) : null}
                    {agent.signedIn !== false && (
                      <button
                        type="button"
                        className="button button-small"
                        title={signedOutText(name)}
                        disabled={!reachable || busy !== null || logout?.status === 'pending'}
                        data-waiting={busy === `logout:${name}` && waking ? '' : undefined}
                        onClick={() => void run(`logout:${name}`, () => client.signOutAgent(name).then(() => setSignedOut(name)))}
                      >
                        {(busy === `logout:${name}` || logout?.status === 'pending') && <SpinnerIcon size={12} />}
                        {busy === `logout:${name}` && waking ? waitingWord() : t('Sign out now')}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {missing.length > 0 && <p className="share-hint">{t('Not installed in your workspace: {agents}.', { agents: missing.map((n) => AGENT_LABELS[n]).join(', ') })}</p>}
        {/* Whether the workspace sleeps while nobody uses it, and the account's switch. */}
        <SleepChoice state={state} client={client} className="agents-sleep" />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        {/* For whoever wants them: each agent's version and its checks, and the way to a terminal. */}
        {agents && !noWorkspace && (
          <details className="quiet-details agents-details" open={detailsOpen} onToggle={(event) => setDetailsOpen(event.currentTarget.open)} data-testid="agents-details">
            <summary>{t('Details')}</summary>
            {installed.map((name) => {
              const agent = agents.agents[name]!;
              const available = availability(agent, now);
              return (
                <section key={name} className="agents-detail" data-checks-agent={name} aria-label={AGENT_LABELS[name]}>
                  <p className="agents-detail-name">
                    {AGENT_LABELS[name]}
                    {agent.version && <span className="agent-version">{agent.version}</span>}
                  </p>
                  {checked.includes(name) && (
                    <SeparationSection
                      name={name}
                      agent={agent}
                      client={client}
                      online={reachable}
                      available={available.kind === 'ready' || available.kind === 'unknown'}
                      anyChecking={AGENT_NAMES.some((other) => agents.agents[other]?.separation?.checking)}
                    />
                  )}
                </section>
              );
            })}
            <p className="dialog-link agents-foot">
              {agents.workspace.ownMachine
                ? t('Prefer a terminal? On your computer, in the agent\'s home and never in /workspace: docker compose -f compose.workspace.yaml exec --user <the agent\'s user> --workdir /home/<the agent\'s user> workspace <its command>.')
                : t("Prefer a terminal? Your administrator can open one in your workspace with scripts/ws, also as the agent's user.")}
            </p>
          </details>
        )}
        {onModels && (
          <div className="agents-foot-row">
            <button type="button" className="button" onClick={onModels}>
              {t('Model and thinking level')}
            </button>
          </div>
        )}
      </div>
  );
}

// --- the sign-in dialog ----------------------------------------------------------------------

function hostOf(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** Where the login is kept, beside "Stay signed in"; an element, so that it is in the page's language wherever it is shown. */
function StayNote() {
  useLanguage();
  return t('Your login is stored in your workspace. A time limit removes it when the time is up.');
}

export const STAY_NOTE = <StayNote />;

export function SignInDialog({ login, client }: { login: LoginView; client: BoardClient }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [stay, setStay] = useState<StaySignedIn>(login.stay);
  const choosing = login.phase === 'choose';
  const label = AGENT_LABELS[login.agent];
  const own = SIGN_IN_TEXT[login.agent];
  const ended = login.phase === 'done' || login.phase === 'error';

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const close = () => ref.current?.close();

  return (
    <dialog
      ref={ref}
      className="dialog signin-dialog"
      aria-labelledby="signin-title"
      data-phase={login.phase}
      // Escape and the close buttons end here: a sign-in in progress is cancelled. A click on the
      // backdrop does nothing, so that a stray click cannot cancel it.
      onClose={() => client.closeLogin()}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id="signin-title">{t('Sign in to {agent}', { agent: label })}</h2>
            <p className="dialog-lead">
              {own?.lead ??
                t("You sign in on {vendor}'s own site, in a new tab. This board never sees your password, and {agent} keeps its login in your workspace.", {
                  vendor: VENDORS[login.agent],
                  agent: label,
                })}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label={ended ? t('Close') : t('Cancel sign-in')} onClick={close}>
            <CloseIcon size={14} />
          </button>
        </header>

        {choosing && (
          <form
            id="signin-stay-form"
            className="signin-stay"
            onSubmit={(event) => {
              event.preventDefault();
              void client.beginLogin(login.agent, stay);
            }}
          >
            <fieldset>
              <legend className="signin-step-title">{t('Stay signed in')}</legend>
              <div className="stay-choices" role="radiogroup" aria-label={t('Stay signed in')}>
                {STAY_SIGNED_IN.map((choice) => (
                  <label key={String(choice)} className="stay-choice">
                    <input type="radio" name="stay" value={String(choice)} checked={stay === choice} onChange={() => setStay(choice)} />
                    <span>{STAY_LABELS[choice]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="signin-note signin-stay-note" data-testid="signin-stay-note">
              <LockIcon size={11} /> {STAY_NOTE}
            </p>
          </form>
        )}

        {!choosing && <SignInProgress login={login} client={client} />}

        {ended && (
          <div className="signin-outcome" data-ok={login.ok ? '' : undefined} role={login.ok ? 'status' : 'alert'}>
            <span className="signin-outcome-icon">{login.ok ? <CheckIcon size={16} /> : <AlertIcon size={16} />}</span>
            <div>
              <p className="signin-outcome-title">{login.ok ? t('Signed in to {agent}', { agent: label }) : t('The sign-in did not finish')}</p>
              {login.message && <p className="signin-outcome-text">{saidText(login.message, login.messageSaid)}</p>}
              {!login.ok && own && <p className="signin-outcome-text" data-testid="signin-failed-note">{own.failedNote}</p>}
            </div>
          </div>
        )}

        <footer className="dialog-foot">
          {choosing ? (
            <>
              <button type="button" className="button" onClick={close}>
                {t('Cancel')}
              </button>
              <button type="submit" form="signin-stay-form" className="button button-primary">
                {t('Start sign-in')}
              </button>
            </>
          ) : ended ? (
            <>
              {!login.ok ? (
                <button type="button" className="button" onClick={() => void client.startLogin(login.agent)}>
                  {t('Try again')}
                </button>
              ) : (
                <span />
              )}
              <button type="button" className="button button-primary" onClick={close}>
                {t('Done')}
              </button>
            </>
          ) : (
            <>
              <span className="dialog-link">{t('The sign-in stops by itself after 10 minutes.')}</span>
              <button type="button" className="button" onClick={close}>
                {t('Cancel sign-in')}
              </button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

/**
 * A sign-in that runs: what it waits for, the link with its host, a code to
 * enter on the vendor's site, and the field for a code to paste, which is encrypted here for the
 * workspace. The sign-in dialog and /welcome show the same.
 */
export function SignInProgress({ login, client }: { login: LoginView; client: BoardClient }) {
  const ref = useRef<HTMLDivElement>(null);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const label = AGENT_LABELS[login.agent];
  const host = hostOf(login.url);
  const own = SIGN_IN_TEXT[login.agent];
  const device = DEVICE_TEXT[login.agent];
  const openNote = own?.openNote ?? device?.openNote;
  const ended = login.phase === 'done' || login.phase === 'error';
  const wantsCode = login.publicKey !== null || login.phase === 'sending-code' || login.phase === 'checking' || (login.codeError !== null && !ended);
  const sending = login.phase === 'sending-code' || login.phase === 'checking';
  // A sign-in started while the workspace wakes waits for it at the hub, and says so.
  const waking = useWaking(client);

  // A fresh key means the runner asks (again): the field starts empty and gets the focus.
  const key = login.publicKey?.x;
  useEffect(() => {
    if (!key) return;
    setCode('');
    ref.current?.querySelector<HTMLInputElement>('.signin-code-form input')?.focus();
  }, [key]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (ended) return null;
  return (
    <div className="signin-progress" ref={ref}>
      {!login.url && !wantsCode && (
        <p className="signin-waiting" role="status" data-waiting={login.phase === 'starting' && waking ? '' : undefined}>
          <SpinnerIcon size={13} /> {login.phase === 'starting' && waking ? waitingWord() : t("Starting {agent}'s sign-in in your workspace…", { agent: label })}
        </p>
      )}

      {/*
        * A page loaded again while the workspace waits for the code (as a phone does with a tab left
        * for the vendor's site) knows only the last step: the field, without the link. As the
        * connect dialog does, it shows what it has.
        */}
      {(login.url || wantsCode) && (
        <ol className="signin-steps">
          {login.url && (
            <li className="signin-step">
              <span className="signin-step-num" aria-hidden="true">
                1
              </span>
              <div className="signin-step-body">
                <p className="signin-step-title">{own?.openTitle ?? device?.openTitle ?? t('Open the sign-in page')}</p>
                <div className="signin-link">
                  <span className="signin-host">
                    <LockIcon size={12} />
                    <span data-testid="signin-host">{host}</span>
                  </span>
                  <code className="signin-url" title={login.url}>
                    {login.url}
                  </code>
                </div>
                <a className="button button-primary signin-open" href={login.url} target="_blank" rel="noopener noreferrer">
                  {t('Open {host}', { host })}
                  <ExternalIcon size={13} />
                </a>
                {openNote && (
                  <p className="signin-note" data-testid="signin-open-note">
                    {openNote}
                  </p>
                )}
              </div>
            </li>
          )}

          {login.userCode && (
            <li className="signin-step">
              <span className="signin-step-num" aria-hidden="true">
                2
              </span>
              <div className="signin-step-body">
                <p className="signin-step-title">{device?.codeTitle ?? t('Enter this code there')}</p>
                <div className="signin-usercode">
                  <code aria-label={t('Code to enter')}>{login.userCode}</code>
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() =>
                      void navigator.clipboard.writeText(login.userCode ?? '').then(
                        () => setCopied(true),
                        () => {},
                      )
                    }
                  >
                    {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                    {copied ? t('Copied') : t('Copy')}
                  </button>
                </div>
                <p className="signin-note" data-testid="signin-code-note">
                  {device?.codeNote ?? t('Nothing comes back through this page: {agent} notices by itself when you are done there.', { agent: label })}
                </p>
              </div>
            </li>
          )}

          {wantsCode && (
            <li className="signin-step">
              <span className="signin-step-num" aria-hidden="true">
                {login.url ? 2 : 1}
              </span>
              <div className="signin-step-body">
                <p className="signin-step-title">{own?.codeTitle ?? t('Paste the code shown after you sign in')}</p>
                <form
                  className="signin-code-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (code.trim() && login.phase === 'need-code') void client.submitLoginCode(code);
                  }}
                >
                  <input
                    className="input"
                    aria-label={t('Code from {source}', { source: own?.codeFrom ?? (host || VENDORS[login.agent]) })}
                    placeholder={t('Paste the code here')}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={1024}
                    value={code}
                    disabled={login.phase !== 'need-code'}
                    onChange={(e) => setCode(e.target.value)}
                  />
                  <button type="submit" className="button button-primary" disabled={login.phase !== 'need-code' || !code.trim()}>
                    {sending && <SpinnerIcon size={13} />}
                    {sending ? t('Checking') : t('Continue')}
                  </button>
                </form>
                {login.codeError && (
                  <p className="form-error" role="alert">
                    {toldText(login.codeError)}
                  </p>
                )}
                {own && (
                  <p className="signin-note" data-testid="signin-code-note">
                    {own.codeNote}
                  </p>
                )}
                <p className="signin-note signin-where">
                  <LockIcon size={11} />{' '}
                  {t('The code is encrypted here in your browser so that only your workspace can read it; the hub passes it on unread, and nothing stores it.')}
                </p>
              </div>
            </li>
          )}
        </ol>
      )}

      {login.url && !wantsCode && (
        <p className="signin-waiting" role="status">
          <SpinnerIcon size={13} /> {t('Waiting for you to finish on {host}…', { host })}
        </p>
      )}
      {login.phase === 'waiting' && wantsCode && (
        <p className="signin-waiting" role="status">
          <SpinnerIcon size={13} /> {t('Waiting for {agent}…', { agent: label })}
        </p>
      )}
    </div>
  );
}

// --- the notice before a login ends ----------------------------------------------------------

/** Server mode: from 14 days before a login ends, when the runner knows when. */
export function LoginExpiryNotice({ state, client }: { state: ClientState; client: BoardClient }) {
  const now = useNow(60_000);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const agents = state.agents;
  if (!agents) return null;
  const ending = AGENT_NAMES.flatMap((name) => {
    const agent = agents.agents[name];
    if (!agent?.installed || agent.signedIn === false || !agent.expiresAt) return [];
    const at = Date.parse(agent.expiresAt);
    const key = `${name}@${agent.expiresAt}`;
    if (!Number.isFinite(at) || at - now > EXPIRY_NOTICE_MS || dismissed.includes(key)) return [];
    return [{ name, at, key, expiresAt: agent.expiresAt }];
  });
  if (ending.length === 0) return null;
  return (
    <>
      {ending.map(({ name, at, key, expiresAt }) => (
        <div key={key} className="view-banner expiry-banner" role="status" data-agent={name}>
          <KeyIcon size={15} />
          <p>
            {at > now ? (
              tx('Your sign-in to {agent} ends {when}. Sign in again before then to keep the chat working.', {
                agent: <strong>{AGENT_LABELS[name]}</strong>,
                when: <span title={fullTime(expiresAt)}>{endsText(expiresAt, now)}</span>,
              })
            ) : (
              tx('Your sign-in to {agent} has ended. Sign in again to use the chat.', { agent: <strong>{AGENT_LABELS[name]}</strong> })
            )}
          </p>
          <button type="button" className="button button-small" disabled={state.login !== null} onClick={() => void client.startLogin(name)}>
            {t('Sign in again')}
          </button>
          <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => setDismissed((d) => [...d, key])}>
            <CloseIcon size={12} />
          </button>
        </div>
      ))}
    </>
  );
}
