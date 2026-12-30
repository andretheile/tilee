// The guided sign-in of an AI, from the question how long it stays signed in to the end: what the page knows of the one
// that runs in the person's workspace. It happens on the vendor's own site; the hub tells its steps by the `login` events,
// and an answer with the agents says what a page missed that was loaded again or whose stream was down.

import { t } from '../i18n/index.ts';
import type { Told } from '../i18n/said.ts';
import { held, useHeld } from '../parts/held.ts';
import { ask, EncryptionError, encryptLoginCode, errorSentence, hear, HubError, notWoken, notWokenSentence, offlineSentence, UnreachableError, whenSignedOut, type LoginGoing, type LoginTold, type PublicKey, type StaySignedIn, type TriggerOutcome } from '../server/index.ts';
import { hasSignIn, type AgentName, type Said, type SignInAgent } from '../shared/index.ts';
import { agentOf, agents, lacksProgram, staySignedIn, stayOf } from './agents.ts';

/**
 * A guided sign-in as the dialog shows it. It begins with the question how long
 * the agent stays signed in (`choose`); nothing has started in the workspace then.
 * Before that comes the agent's program (`install`), where the person has to have it put there.
 */
export interface LoginView {
  /** Null until the hub has answered the start. */
  id: string | null;
  agent: SignInAgent;
  phase: 'install' | 'choose' | 'starting' | 'waiting' | 'link' | 'need-code' | 'sending-code' | 'checking' | 'done' | 'error';
  /** "Stay signed in": the user's last choice for this agent, preselected. */
  stay: StaySignedIn;
  /** The person has answered that, so the sign-in starts by itself once the program is there. */
  goesOn?: boolean;
  url: string | null;
  userCode: string | null;
  /** The runner's one-time key, while it waits for the pasted code. */
  publicKey: PublicKey | null;
  /** Why the last code did not work, shown next to the field; read in the page's language when shown. */
  codeError: Told | null;
  ok: boolean | null;
  message: string;
  /** The code of `message`. */
  messageSaid?: Said | null;
}

export interface SignIn {
  /** The one that the page shows, if any. */
  login: LoginView | null;
  /** The AI that the person chose before there was a workspace to sign it in to. */
  chosen: AgentName | null;
  /** One that just ended well, until the workspace reports its agent as signed in. */
  fresh: { agent: SignInAgent; at: number } | null;
}

export const signIn = held<SignIn>({ login: null, chosen: null, fresh: null });

export const useSignIn = (): SignIn => useHeld(signIn);

const change = (to: Partial<SignIn>) => signIn.set({ ...signIn.get(), ...to });
const show = (login: LoginView | null) => change({ login });
const shown = () => signIn.get().login;

/** It has an end, good or bad. */
export const hasEnded = ({ phase }: LoginView): boolean => phase === 'done' || phase === 'error';

/** It runs in the workspace, or is about to. */
export const runs = (login: LoginView | null): login is LoginView => login !== null && !hasEnded(login) && login.phase !== 'install' && login.phase !== 'choose';

const before = (agent: SignInAgent, phase: LoginView['phase'], stay: StaySignedIn): LoginView => ({
  id: null, agent, phase, stay, url: null, userCode: null, publicKey: null, codeError: null, ok: null, message: '',
});

type Step = NonNullable<LoginGoing['step']>;

function withStep(view: LoginView, step: Step): LoginView {
  switch (step.step) {
    case 'link':
      return { ...view, phase: view.phase === 'need-code' ? 'need-code' : 'link', url: step.url, userCode: step.userCode };
    case 'need-code': {
      // Every need-code carries a fresh key, and the page encrypts with the latest. One after a
      // code the CLI took means the CLI did not accept it.
      const again = () => (view.agent === 'opencode' ? t('That key did not work. Copy the whole key and paste it again.') : t('That code did not work. Copy the newest code from the sign-in page and paste it again.'));
      const codeError: Told | null = view.phase === 'checking' ? again : view.codeError;
      return { ...view, phase: 'need-code', publicKey: step.publicKey, codeError };
    }
    case 'done':
      return { ...view, phase: 'done', ok: step.ok, message: step.message, messageSaid: step.messageSaid ?? null, publicKey: null };
  }
}

function viewOf({ id, agent, link, step }: LoginGoing): LoginView | null {
  if (!hasSignIn(agent)) return null;
  return [link, step].filter((one) => one !== null).reduce(withStep, { ...before(agent, 'waiting', stayOf(agent)), id });
}

function errorText(error: unknown): string {
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return offlineSentence(error);
      case 'too_many_logins':
        return t('Too many sign-ins were started. Wait 10 minutes, then try again.');
      case 'not_installed':
        return t('This AI is not offered here.');
      case 'not_waiting_for_code':
        return t('The sign-in is not waiting for a code right now.');
      case 'code_too_large':
        return t('That is too long to be a sign-in code. Copy only the code.');
      case 'unknown_login':
        return t('This sign-in has ended. Start it again.');
      default:
        return errorSentence(error);
    }
  }
  if (error instanceof EncryptionError) return error.message;
  return t("Can't reach the server. Check your connection.");
}

// --- what the hub says of it -----------------------------------------------------------------

/** The steps that came before the hub's answer to the start, by the sign-in they are about. */
const early = new Map<string, LoginTold[]>();
/** What to do once the one that runs ended well; it is not shown then. */
let onward: (() => void) | null = null;
whenSignedOut(() => void (onward = null));
const connected: ((agent: AgentName) => void)[] = [];

/** `then` runs whenever a sign-in ended well. */
export function whenConnected(then: (agent: AgentName) => void): void {
  connected.push(then);
}

/**
 * The runner sends a fresh report now. The hub chooses the only signed-in agent itself, never one whose CLI cannot say
 * whether it is signed in; the page only shows what it chose, and never chooses by itself.
 */
function ended(view: LoginView): void {
  if (view.ok) {
    change({ fresh: { agent: view.agent, at: Date.now() } });
    for (const then of connected) then(view.agent);
    const next = onward;
    if (next) {
      closeLogin();
      next();
    }
  }
  void agents.load();
}

function told(event: LoginTold): void {
  const login = shown();
  if (!login) return;
  if (login.id === null) {
    // The start has not come back yet: keep the step for when it does.
    if (login.agent === event.agent) early.set(event.login, [...(early.get(event.login) ?? []), event]);
    return;
  }
  if (login.id !== event.login || hasEnded(login)) return;
  const view = withStep(login, event);
  show(view);
  if (event.step === 'done') ended(view);
}

hear<LoginTold>('login', told);

/** The answer to a pasted code: the runner could not use it (it then asks again with a fresh key, or ends the sign-in), or it typed the code into the CLI. */
hear<TriggerOutcome>('trigger', (outcome) => {
  const login = shown();
  if (outcome.type !== 'login-code' || !login || login.id !== outcome.login) return;
  if (!outcome.ok) {
    const codeError: Told = outcome.message ? { text: outcome.message, said: outcome.messageSaid } : () => t('The code could not be used.');
    // A fresh need-code may already have arrived: then the field stays.
    const phase = login.phase === 'sending-code' || login.phase === 'checking' ? 'waiting' : login.phase;
    show({ ...login, phase, codeError });
  } else if (login.phase === 'sending-code') {
    show({ ...login, phase: 'checking', codeError: null });
  }
});

/** The last answer that was looked through here: a change of the page's own in it says nothing of a sign-in. */
let looked: { login: unknown; ended: unknown } = { login: null, ended: null };

agents.subscribe(() => {
  const all = agents.get().value;
  if (!all) return;
  // The runner reported the agent of a sign-in that just ended well: it is ready, and a later
  // report that it is signed out is what it says again.
  const { fresh } = signIn.get();
  const reported = fresh ? agentOf(fresh.agent, all) : undefined;
  if (reported?.installed && reported.signedIn !== false) change({ fresh: null });

  // Which programs are there may be known only now, and one that was missing may be there now.
  const asks = shown();
  if (asks && asks.phase !== 'install' && !asks.ok && lacksProgram(asks.agent, all)) {
    // A workspace says it right after it came. A sign-in that was quicker finds nothing there, and starts anew once it is.
    if (runs(asks) && asks.id) cancel(asks.id);
    show({ ...before(asks.agent, 'install', asks.stay), goesOn: asks.phase !== 'choose' });
  } else if (asks?.phase === 'install' && agentOf(asks.agent, all)?.installed) {
    if (asks.goesOn) void beginLogin(asks.agent, asks.stay);
    else show({ ...asks, phase: 'choose' });
  }

  const { login: going, loginEnded } = all;
  if (looked.login === going && looked.ended === loginEnded) return;
  looked = { login: going, ended: loginEnded };
  const login = shown();
  // A sign-in that runs, but that this page does not show (it was reloaded): show it again.
  if (going && !login) show(viewOf(going));
  // The one it shows, with what it did not hear while its stream was down: the link and the
  // latest step, each only when it is new to the page (a need-code by its fresh key).
  else if (going && login && login.id === going.id && !hasEnded(login)) {
    let view = login;
    const { link, step } = going;
    if (link && view.url !== link.url) view = withStep(view, link);
    if (step?.step === 'need-code' && JSON.stringify(view.publicKey) !== JSON.stringify(step.publicKey)) view = withStep(view, step);
    if (view !== login) show(view);
  }
  // The one it shows ended while its stream was down; of any other this says nothing here.
  if (login?.id && loginEnded) told(loginEnded);
});

// --- what the person does --------------------------------------------------------------------

/** "Cancel" while the hub has not answered the start. */
let cancelStarting = false;

/**
 * Opens the dialog for `agent` at its first question, "Stay signed in", with the user's
 * last choice for it, or at its program when that is missing. No sign-in starts in the workspace before `beginLogin`.
 */
export const startLogin = (agent: SignInAgent): void => show(before(agent, lacksProgram(agent) ? 'install' : 'choose', stayOf(agent)));

const cancel = (id: string) => void ask('POST /api/agents/logins/{id}/cancel', { id }).catch(() => {});

/** Starts it, after the user chose how long the agent stays signed in. A program that is missing comes before that. */
export async function beginLogin(agent: SignInAgent, stay: StaySignedIn): Promise<void> {
  if (lacksProgram(agent)) return show({ ...before(agent, 'install', stay), goesOn: true });
  cancelStarting = false;
  early.clear();
  const starting = before(agent, 'starting', stay);
  show(starting);
  const given = () => cancelStarting || shown() !== starting;
  try {
    // The choice first, so that the hub counts from it when the sign-in ends.
    if (agentOf(agent)?.access.staySignedIn !== stay) await staySignedIn(agent, stay);
    if (given()) return;
    const { login: id } = await ask('POST /api/agents/{agent}/login', { agent });
    if (given()) return cancel(id);
    const view = (early.get(id) ?? []).reduce<LoginView>(withStep, { ...starting, id, phase: 'waiting' });
    early.clear();
    show(view);
    if (view.phase === 'done') ended(view);
  } catch (error) {
    if (shown() !== starting) return;
    if (error instanceof HubError && error.code === 'login_in_progress') {
      // Another tab or an earlier visit started one: show that one.
      show(null);
      await agents.load();
      if (shown()) return;
    }
    show({ ...starting, phase: 'error', ok: false, message: errorText(error) });
  }
}

/**
 * The same at once, with the last choice of how long, or "Always"; `then` runs when it ended well, in place of the
 * dialog's word that it did.
 */
export function beginAtOnce(agent: SignInAgent, then: () => void): void {
  change({ chosen: null });
  onward = then;
  void beginLogin(agent, stayOf(agent));
}

/** The AI to sign in as soon as there is a workspace; null when the person thought better of it. */
export const chooseForLater = (chosen: AgentName | null): void => change({ chosen });

/** Encrypts the pasted code for the runner and sends it. */
export async function submitLoginCode(code: string): Promise<void> {
  const login = shown();
  if (!login?.id || !login.publicKey || login.phase !== 'need-code') return;
  show({ ...login, phase: 'sending-code', codeError: null });
  try {
    const body = await encryptLoginCode(code, login.id, login.publicKey);
    await ask('POST /api/agents/logins/{id}/code', { id: login.id, body });
    // The runner answers the trigger; the outcome arrives as a `trigger` event.
  } catch (error) {
    const current = shown();
    if (current?.id !== login.id || current.phase !== 'sending-code') return;
    show({ ...current, phase: 'need-code', codeError: () => errorText(error) });
  }
}

/** Cancels the sign-in in progress, or closes the dialog of one that ended or never started. */
export function closeLogin(): void {
  const login = shown();
  onward = null;
  show(null);
  if (!runs(login)) return;
  if (login.id) cancel(login.id);
  else cancelStarting = true;
}
