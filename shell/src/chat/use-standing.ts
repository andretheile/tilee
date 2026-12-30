// Whether a conversation takes a message now, and why not.

import { agentOf, agents, availability, canRun, deadlines, useSignIn, type Availability } from '../agents/index.ts';
import { session } from '../entry/index.ts';
import { useNow, useNowUntil } from '../parts/hooks.ts';
import { canReach, isWaking } from '../rules/workspace.ts';
import { useKept, type AgentName, type Agents } from '../server/index.ts';
import { AGENT_NAMES, AGENT_SERVICES, hasSignIn } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import type { ChatView } from './conversations.ts';

/**
 * `no-workspace`: the board is on the hub, and there is no workspace for an AI to work in. `paused` and `time-up`: nothing
 * that needs the model runs; the chat says why and what to do. `getting-ready`: a sign-in in this page ended well, and the
 * runner has not yet said that the AI is signed in; the input says so and takes nothing.
 */
export type ChatStatus = 'loading' | 'no-workspace' | 'offline' | 'no-agent' | 'expired' | 'paused' | 'time-up' | 'getting-ready' | 'ready';

export interface Standing {
  status: ChatStatus;
  /** The input takes nothing. */
  blocked: boolean;
  /** The AI that answers the chat. */
  active: AgentName | null;
  /** Its name; null while there is none. */
  named: string | null;
  /** Its name, or words that stand for it. */
  label: string;
  available: Availability;
  now: number;
  /** The runner is there. */
  online: boolean;
  /** It is there, or is woken for a message, which waits for it meanwhile. */
  reachable: boolean;
  waking: boolean;
  /** It is the server's own, whose model is still being fetched: nothing answers until it is there. */
  comes: boolean;
  /** The AI that signed in a moment ago, while the runner has not said so. */
  fresh: AgentName | null;
  /** A check of one of the AIs goes: the person's runs wait for it. */
  checking: AgentName | null;
  /** Others that are signed in and could answer too. */
  others: readonly AgentName[];
}

/** How long the chat waits for the runner's report after a sign-in before it shows what the report says. */
const GETTING_READY_MS = 60_000;

/** The AI that signed in on this page a moment ago, before the runner's report says so. */
function useFresh(ais: Agents | null): AgentName | null {
  const { fresh } = useSignIn();
  const now = useNowUntil(fresh ? [fresh.at + GETTING_READY_MS] : []);
  if (!fresh || now >= fresh.at + GETTING_READY_MS || (ais?.active && ais.active !== fresh.agent)) return null;
  const known = agentOf(fresh.agent, ais);
  return known?.installed === true && known.signedIn !== false ? null : fresh.agent;
}

export function useStanding(view: ChatView | null): Standing {
  const { value: ais } = useKept(agents);
  const { onHub } = session.use();
  const fresh = useFresh(ais);
  const active = ais?.active ?? null;
  const agent = active ? agentOf(active, ais) : undefined;
  const workspace = useWorkspace() ?? ais?.workspace;
  const online = workspace?.online ?? false;
  const reachable = online || canReach(workspace);
  // Paused, or the time the person chose is up; a pause or a limit ends by itself.
  const now = Math.max(useNow(30_000), useNowUntil(deadlines(agent)));
  const available = availability(agent, now);
  // The login ended when the runner says so, or when the last word in the chat about it was "sign in again".
  const saysExpired = view?.messages.findLast(({ notice }) => notice === 'auth' || notice === 'signed-in')?.notice === 'auth';

  const status = (): ChatStatus => {
    if (onHub) return 'no-workspace';
    if (!view || !ais) return 'loading';
    if (!reachable) return 'offline';
    if (fresh) return 'getting-ready';
    if (!active || !agent?.installed) return 'no-agent';
    if (available.kind === 'paused' || available.kind === 'time-up') return available.kind;
    // What the chat last said of a sign-in is of another AI then.
    if (!hasSignIn(active)) return 'ready';
    return agent.signedIn === false || saysExpired ? 'expired' : 'ready';
  };
  const is = status();
  const named = active && AGENT_SERVICES[active];
  return {
    status: is,
    // A login the runner still reports as fine may only have looked expired to the chat: let the person try; the hub refuses
    // when the runner knows better.
    blocked: is !== 'ready' && (is !== 'expired' || agent?.signedIn === false),
    active,
    named,
    label: named ?? t('your AI'),
    available,
    now,
    online,
    reachable,
    waking: isWaking(workspace),
    comes: active === 'server' && ais?.serverAi.every(({ stands }) => stands === 'comes') === true,
    fresh,
    checking: AGENT_NAMES.find((name) => agentOf(name, ais)?.separation.checking) ?? null,
    others: AGENT_NAMES.filter((name) => {
      const other = agentOf(name, ais);
      return name !== active && other?.installed === true && other.signedIn === true && canRun(availability(other, now));
    }),
  };
}
