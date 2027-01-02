// The AIs that the person's workspace has: which of them answers, for how long each is there, whether it is kept from its
// own sign-in, and with which model and how much internet it runs. The hub's answers, and what the person changes in them.

import type { Told } from '../i18n/said.ts';
import { held } from '../parts/held.ts';
import { ask, askOnce, hear, HubError, kept, outcomeOf, type AgentAccess, type AgentInfo, type Agents, type CheckDetails, type InternetChoice, type RunSettingChoice, type StaySignedIn, type TriggerOutcome } from '../server/index.ts';
import type { AgentName, RunKind } from '../shared/index.ts';
import { errorText } from './words.ts';

export const agents = kept('GET /api/agents');
export const models = kept('GET /api/agents/models');

/** What is known of one; nothing before the first answer, or when it is not offered here. */
export const agentOf = (name: AgentName, all: Agents | null = agents.get().value): AgentInfo | undefined => all?.agents[name];

/** It can be connected here: its program is there, or the person can have it put there. */
export const isOffered = (name: AgentName, all?: Agents | null): boolean => {
  const agent = agentOf(name, all);
  return Boolean(agent?.installed || agent?.program);
};

/** Its program is not there, and the person can have it put there. */
export const lacksProgram = (name: AgentName, all?: Agents | null): boolean => isOffered(name, all) && !agentOf(name, all)?.installed;

/** The person's last choice of how long it stays signed in. */
export const stayOf = (name: AgentName): StaySignedIn => agentOf(name)?.access.staySignedIn ?? 'always';

/** Chooses the one that answers the chat; the choice shows at once and is undone if refused. */
export async function chooseAgent(agent: AgentName): Promise<void> {
  const before = agents.get().value;
  agents.change((all) => ({ ...all, active: agent, activeChosenBy: 'user' }));
  try {
    await ask('PUT /api/agents/active', { body: { agent } });
  } catch (error) {
    if (before) agents.change((all) => (all.active === agent ? { ...all, active: before.active, activeChosenBy: before.activeChosenBy } : all));
    throw error;
  }
}

// --- for how long one is there ---------------------------------------------------------------

function nowThere(agent: AgentName, { access }: { access: AgentAccess }): void {
  agents.change((all) => {
    const current = all.agents[agent];
    return current ? { ...all, agents: { ...all.agents, [agent]: { ...current, access } } } : all;
  });
}

/** "Stay signed in": from now while it is signed in ("Extend" is the same choice again), and for later sign-ins. */
export async function staySignedIn(agent: AgentName, stay: StaySignedIn): Promise<void> {
  nowThere(agent, await ask('PUT /api/agents/{agent}/access', { agent, body: { staySignedIn: stay } }));
}

/** Stops it now, for `hours` or until it is resumed; a run that is going stops. */
export async function pauseAgent(agent: AgentName, hours: number | null): Promise<void> {
  nowThere(agent, await askOnce('POST /api/agents/{agent}/pause', { agent, body: { hours } }));
}

export async function resumeAgent(agent: AgentName): Promise<void> {
  nowThere(agent, await ask('POST /api/agents/{agent}/resume', { agent }));
}

// --- signing one out -------------------------------------------------------------------------

/** How the sign-outs went that this page asked for: under way, or as the workspace said. */
export const signOuts = held<Partial<Record<AgentName, 'going' | TriggerOutcome>>>({});

/** Runs the CLI's own sign-out in the workspace. */
export async function signOutAgent(agent: AgentName): Promise<void> {
  const { trigger } = await ask('POST /api/agents/{agent}/logout', { agent });
  const became = (now: 'going' | TriggerOutcome | undefined) => signOuts.set({ ...signOuts.get(), [agent]: now });
  became('going');
  void outcomeOf(trigger).then((outcome) => became(outcome ?? undefined));
}

hear<TriggerOutcome>('trigger', ({ type }) => {
  if (type === 'logout') void agents.load();
});

// --- its program, where the server leaves that to the person ----------------------------------

/** What this page asked for is under way, or did not work and why. How far a program is, the agents say. */
export const programsAsked = held<Partial<Record<AgentName, 'going' | Told>>>({});

async function askOfProgram(route: 'POST /api/agents/{agent}/program' | 'DELETE /api/agents/{agent}/program', agent: AgentName): Promise<void> {
  if (programsAsked.get()[agent] === 'going') return;
  const became = (now: 'going' | Told | undefined) => programsAsked.set({ ...programsAsked.get(), [agent]: now });
  became('going');
  try {
    const { trigger } = await ask(route, { agent });
    const outcome = await outcomeOf(trigger);
    await agents.load();
    became(outcome && !outcome.ok ? { text: outcome.message, said: outcome.messageSaid } : undefined);
  } catch (error) {
    became(() => errorText(error));
  }
}

/** Has it fetched from its vendor, for this person alone. */
export const installProgram = (agent: AgentName): Promise<void> => askOfProgram('POST /api/agents/{agent}/program', agent);

/** Takes it away again, and the sign-in with it; one that is still on its way does not come. */
export const removeProgram = (agent: AgentName): Promise<void> => askOfProgram('DELETE /api/agents/{agent}/program', agent);

// --- "Check": whether one is kept from its own sign-in ----------------------------------------

/** Starts a check, which `separation.checking` follows. Not sent twice. */
export async function startCheck(agent: AgentName): Promise<void> {
  await askOnce('POST /api/agents/{agent}/check', { agent });
  await agents.load();
}

/** The last check with its steps, or null when there was none. */
export async function checkDetails(agent: AgentName): Promise<CheckDetails | null> {
  try {
    return await ask('GET /api/agents/{agent}/check', { agent });
  } catch (error) {
    if (error instanceof HubError && error.code === 'no_check') return null;
    throw error;
  }
}

// --- with what it runs -----------------------------------------------------------------------

/** The model and thinking level for one kind of run; null for the default. */
export async function setModel(agent: AgentName, kind: RunKind, setting: RunSettingChoice): Promise<void> {
  const { settings } = await ask('PUT /api/agents/models', { body: { agent, [kind]: setting } });
  models.change((all) => ({ ...all, settings }));
}

/** How much internet the assistant and the routines have, and the sites for the level `sites`. */
export async function setInternet(patch: InternetChoice): Promise<void> {
  const { internet } = await ask('PUT /api/agents/models', { body: { internet: patch } });
  models.change((all) => ({ ...all, internet }));
}
