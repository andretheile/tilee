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
      return t('Open GitHub’s device page');
    },
    get codeTitle() {
      return t('Enter this code there, then come back');
    },
    get codeNote() {
      return t('Enter it on GitHub and confirm there. Then come back here.');
    },
  },
  grok: {
    get openNote() {
      return t('The page is on cursor.com and may say Cursor. Choose your Grok account there.');
    },
  },
};

/**
 * Where "Sign out now" says more than signedOutText's sentence: GitHub Copilot
 * CLI's login stays valid at GitHub, where it is revoked.
 */
const SIGN_OUT_TEXT: Partial<Record<AgentName, () => string>> = {
  opencode: () => t('Removes all OpenCode keys here. They stay valid at the provider until you delete them there.'),
  copilot: () =>
    t('GitHub keeps the sign-in. You can revoke it there under Settings, Applications, Authorized OAuth Apps, “GitHub Copilot CLI”.'),
};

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
      return t('OpenCode needs a key from a provider such as OpenRouter. You pay the provider for what it uses.');
    },
    get codeTitle() {
      return t('Choose the provider and paste your key');
    },
    get codeNote() {
      return t('Copy a new key right away. Most providers only show it once.');
    },
    get failedNote() {
      return t('Is the key complete and from the provider you chose?');
    },
  },
  antigravity: {
    get lead() {
      return t('You sign in at Google in a new tab. Then you see a code. Paste it here.');
    },
    get openTitle() {
      return t('Open Google’s sign-in page');
    },
    get openNote() {
      return t('Sign in there with your Google account. Then antigravity.google shows you a code.');
    },
    get codeTitle() {
      return t("Paste the code that page shows");
    },
    codeFrom: 'antigravity.google',
    get codeNote() {
      return t('Each link works for one code. If it doesn’t work, start again.');
    },
    get failedNote() {
      return t('Each link works for one code. Start again.');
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
  return t('Can’t reach the server. Check your connection.');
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
  if (state.kind === 'ended') return t('Signed out {when} because the time you chose was up', { when: atText(state.at, now) });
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
    t('{agent} is signed out here. You stay signed in at {vendor}.', {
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
        : t('{left} left, then {agent} is signed out ({when}).', { left: leftText(state.until - now), agent: label, when: atText(state.until, now) });
    case 'paused':
      return state.until === null
        ? t('Paused until you resume. The chat and routines wait.')
        : t('Paused until {until}. The chat and routines wait.', { until: untilText(state.until, now) });
    case 'time-up':
      return t('{agent} will be signed out in a moment. Nothing runs with it until you sign in again.', { agent: label });
    case 'ended':
      return t('Connect to use it again.');
    default:
      return null;
  }
}
