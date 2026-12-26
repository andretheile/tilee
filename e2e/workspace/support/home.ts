// Alice at her page, with a workspace in which agents answer her.

import { expect } from 'vitest';
import type { AgentName, AgentsResponse } from '../../api/support/types.ts';
import { waitFor } from './wait.ts';
import { createWorld, type World } from '../../api/support/world.ts';
import { StandIn } from './agents.ts';
import { Chat } from './chat.ts';
import { Page } from './page.ts';
import { newWorkspace, type Workspace } from './workspace.ts';

export interface Home {
  world: World;
  workspace: Workspace;
  page: Page;
  chat: Chat;
}

/** Her workspace goes, and she is signed in to these agents in it. The first of them answers. */
export async function atHome(...agents: [AgentName, ...AgentName[]]): Promise<Home> {
  return atHomeOn(await createWorld(), ...agents);
}

/** The same on this server. */
export async function atHomeOn(world: World, ...agents: [AgentName, ...AgentName[]]): Promise<Home> {
  await world.addUser('alice');
  await world.separateUsers('alice');
  const workspace = await newWorkspace(world, 'alice');
  await workspace.start();
  for (const agent of agents) await new StandIn(workspace, agent).signsIn();
  // The runner looks at them when it starts.
  await workspace.stop();
  await workspace.start();
  const page = await Page.open(world, 'alice');
  await letAnswer(world, page, agents[0]);
  // The server hears of the agents first. What needs users of their own, the page offers only from here on.
  await waitFor(async () => {
    const said = await page.get<AgentsResponse>('/api/agents');
    return said.separateUsers && agents.every((agent) => said.agents[agent]?.signedIn === true);
  }, 15_000);
  return { world, workspace, page, chat: new Chat(world, 'alice', page) };
}

/** She has this agent answer from now on. */
export async function letAnswer(world: World, page: Page, agent: AgentName): Promise<void> {
  await waitFor(async () => (await page.get<AgentsResponse>('/api/agents')).agents[agent]?.signedIn === true, 15_000);
  await asAlice(world, 'PUT', '/api/agents/active', { agent });
}

/** She does something at the page that the server answers itself. */
export async function asAlice(world: World, method: string, path: string, body?: unknown) {
  const answer = await world.api(method, path, { as: 'alice', body });
  expect(answer.status, answer.text).toBeLessThan(300);
  return answer.body;
}
