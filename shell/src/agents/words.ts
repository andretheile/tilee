// What the page says of an AI and of its sign-in: how it stands, for how long it is there, whose site its sign-in happens
// on, and what is different where a vendor has words of its own.

import { relativeTime } from '../parts/hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { errorSentence, HubError, notWoken, offlineSentence, type AgentInfo } from '../server/index.ts';
import { AGENT_SERVICES, AGENT_VENDORS, type AgentName, type SignInAgent } from '../shared/index.ts';
import { atText, leftText, untilText, type Availability } from './availability.ts';

/**
 * What the sign-in dialog says where a device sign-in has words of its own:
 * GitHub Copilot CLI's link is GitHub's device page, where the code shown here is entered;
 * Grok Build's link, without a code, is on cursor.com.
 */
export const DEVICE_TEXT: Partial<Record<AgentName, { readonly openTitle?: string; readonly openNote?: string; readonly codeTitle?: string; readonly codeNote?: string }>> = {
  copilot: {
    get openTitle() {
      return t("Open GitHub's device page");
    },
    get codeTitle() {
      return t('Enter this code there, then come back');
    },
    get codeNote() {
      return t('Enter it on GitHub and confirm there. Nothing comes back through this page: GitHub Copilot notices by itself when you are done, and this page says so.');
    },
  },
  grok: {
    get openNote() {
      return t("The sign-in page is on cursor.com and may say Cursor, as Grok's sign-in goes through it; choose your Grok account there.");
    },
  },
};

/**
 * Where "Sign out now" says more than signedOutText's sentence: GitHub Copilot
 * CLI's login stays valid at GitHub, where it is revoked.
 */
const SIGN_OUT_TEXT: Partial<Record<AgentName, () => string>> = {
  opencode: () => t('Signing out removes every key of OpenCode here. A key stays valid at its provider: that is where you delete it.'),
  copilot: () =>
    t("Signing out removes the sign-in of GitHub Copilot here. It does not revoke it at GitHub: that is done on GitHub under Settings, Applications, Authorized OAuth Apps, “GitHub Copilot CLI”."),
};

/** Whose computer the server's own AI works on, and who could read along: wherever somebody meets it first, and in the settings. */
export const serverAiReads = (): string => t('Whoever runs this server provides the computer that answers, and could read what you write to it.');

/** What the sign-in says in its own way; how a link and its code go, only where there is one. */
interface OwnSignIn {
  readonly lead: string;
  readonly openTitle?: string;
  readonly openNote?: string;
  readonly codeTitle: string;
  readonly codeFrom?: string;
  readonly codeNote: string;
  readonly failedNote: string;
}

/**
 * What the sign-in dialog says where an agent's sign-in differs from "the vendor's site shows a code":
 * where the link goes, where the code comes from, and that a link takes one code; or that it is a key.
 */
export const SIGN_IN_TEXT: Partial<Record<AgentName, OwnSignIn>> = {
  // Getters: each text is read in the page's language when it is shown.
  opencode: {
    get lead() {
      return t('OpenCode works with a key that you make at a provider, such as OpenRouter. What it uses, the provider bills you for.');
    },
    get codeTitle() {
      return t('Choose the provider and paste your key');
    },
    get codeNote() {
      return t('Most providers show a new key only once: copy it there right away.');
    },
    get failedNote() {
      return t('Check that you copied the whole key, and that it is of the provider you chose.');
    },
  },
  antigravity: {
    get lead() {
      return t("You sign in with your Google account on Google's own site, in a new tab. A page of Google's Antigravity then shows a code, which you paste here. This server never sees your password.");
    },
    get openTitle() {
      return t("Open Google's sign-in page");
    },
    get openNote() {
      return t("The link goes to Google. Sign in there with your Google account; afterwards Google sends you on to a page of its Antigravity, antigravity.google, which shows a code.");
    },
    get codeTitle() {
      return t("Paste the code that page shows");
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

/** What an error says beside an AI's controls. */
export function errorText(error: unknown): string {
  if (error instanceof HubError) {
    if (error.code === 'workspace_offline' && !notWoken(error)) return offlineSentence(error);
    if (error.code === 'not_signed_in') return t('Connect this AI first.');
    return errorSentence(error);
  }
  return t("Can't reach the server. Check your connection.");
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
export function stateText(agent: AgentInfo, now: number, state: Availability): string {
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
export function signedOutText(name: SignInAgent): string {
  return (
    SIGN_OUT_TEXT[name]?.() ??
    t("Signing out removes the sign-in of {agent} here. It does not end your session at {vendor}: sign out there too if you want that.", {
      agent: AGENT_SERVICES[name],
      vendor: AGENT_VENDORS[name],
    })
  );
}

/** The sentence under an agent about how long it is available, or null. */
export function accessText(state: Availability, now: number, label: string): string | null {
  switch (state.kind) {
    case 'ready':
      return state.until === null
        ? null
        : t('{left} left: {agent} is signed out {when}.', { left: leftText(state.until - now), agent: label, when: atText(state.until, now) });
    case 'paused':
      return state.until === null
        ? t('Paused until you resume it. The chat and routines wait; refresh scripts keep running.')
        : t('Paused until {until}. The chat and routines wait; refresh scripts keep running.', { until: untilText(state.until, now) });
    case 'time-up':
      return t('{agent} is signed out as soon as possible. Nothing that needs {agent} runs until you sign in again.', { agent: label });
    case 'ended':
      return t('Connect to use it again.');
    default:
      return null;
  }
}
