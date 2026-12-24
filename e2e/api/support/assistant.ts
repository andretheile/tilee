// A person's assistant as they and their workspace have it: what is asked of it, the runs that come of that, what it says and
// what it tells them by itself; and what a person hears of on which channel.

import { expect } from 'vitest';
import { REPORT } from './board.ts';
import type { ChannelName, ChannelsResponse, ChatMessage, ChatResponse, Routine } from './types.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, World } from './world.ts';

/** What a person sets in Settings, Notifications, as their page has it. */
export async function channelsOf(world: World, handle: string): Promise<ChannelsResponse> {
  return (await world.api<ChannelsResponse>('GET', '/api/channels', { as: handle })).body;
}

/** Lets the assistant tell this person things there by itself. */
export async function letTell(world: World, handle: string, channel: ChannelName = 'telegram'): Promise<void> {
  const { status, body } = await world.api('PATCH', `/api/channels/${channel}`, { as: handle, body: { assistant: true } });
  expect([status, body[channel].assistant]).toEqual([200, true]);
}

/** The codes of what the board said about a person's channels, in the chat with their assistant or in another one. */
export async function remarks(world: World, handle: string, conversation = 'assistant'): Promise<(string | undefined)[]> {
  return (await messagesOf(world, handle, conversation)).filter(({ notice }) => notice === 'channel').map(({ textSaid }) => textSaid?.code);
}

/** A routine that the person makes; every day at seven, unless `more` says otherwise. */
export async function madeRoutine(world: World, handle: string, title: string, more: Record<string, unknown> = {}): Promise<Routine> {
  const made = await world.api<Routine>('POST', '/api/routines', { as: handle, body: { title, prompt: 'Brief me.', schedule: { kind: 'daily', times: ['07:00'] }, ...more } });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

/** What stands in one of a person's chats on the board. */
export async function messagesOf(world: World, handle: string, conversation = 'assistant'): Promise<ChatMessage[]> {
  return (await world.api<ChatResponse>('GET', `/api/chat?conversation=${encodeURIComponent(conversation)}`, { as: handle })).body.messages;
}

/** Somebody's agent that is signed in, and the workspace that has it. */
export interface Assistant {
  runner: EventStream;
  /** The runs that were begun there. */
  runs(): Record<string, any>[];
  /** The run with this number, from 0, once it is there. */
  run(number: number): Promise<Record<string, any>>;
  /** What the person asks for on their board, and the run it is, which goes on until it `answers`. */
  asked(text: string, conversation?: string): Promise<Record<string, any>>;
  /** Ends a run with what the agent says at last. */
  answers(run: Record<string, any>, text: string): Promise<void>;
  /** The person starts this routine now, and it says that. */
  reports(routine: Routine, text: string): Promise<void>;
  /** What an agent tells its person while its run goes, with `bin/board tell`. */
  tells(run: Record<string, any>, text: string, files?: string[]): Promise<Answer<any>>;
  /** The same for this many things to one channel, five of them a run, so that as many are gone of the day's. */
  tellsMany(channel: ChannelName, count: number): Promise<void>;
}

/** `connected`: the runner that they have already. */
export async function withAssistant(world: World, handle: string, connected?: EventStream): Promise<Assistant> {
  expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
  const runner = connected ?? (await world.runner(handle));
  const run = (number: number) => waitFor(() => runs()[number]);
  const runs = (): Record<string, any>[] => runner.events.map(({ event, data }) => ({ event, ...(data as Record<string, any>) })).filter(({ event, type }: Record<string, any>) => event === 'trigger' && type === 'agent-run');
  const assistant: Assistant = {
    runner,
    runs,
    run,
    async asked(text, conversation = 'assistant') {
      const number = runs().length;
      const sent = await world.api('POST', '/api/chat/messages', { as: handle, body: { text, conversation } });
      expect(sent.status, sent.text).toBe(202);
      const begun = await run(number);
      expect(begun.run).toBe(sent.body.run.id);
      await world.answer(handle, begun.id, true);
      return begun;
    },
    async answers(run, text) {
      // One that is taken on already says nothing more.
      await world.answer(handle, run.id, true);
      const ended = await world.api('POST', `/api/workspace/runs/${run.run}/events`, { token: handle, body: { events: [{ type: 'end', ok: true, text, error: null, commit: null }] } });
      expect(ended.status, ended.text).toBe(200);
    },
    async reports({ id }, text) {
      const number = runs().length;
      expect((await world.api('POST', `/api/routines/${id}/run`, { as: handle })).status).toBe(202);
      await assistant.answers(await run(number), text);
    },
    tells: (run, text, files) => world.api('POST', `/api/workspace/runs/${run.run}/tell`, { token: run.runToken, body: { text, ...(files ? { files } : {}) } }),
    async tellsMany(channel, count) {
      for (let told = 0; told < count; ) {
        const run = await assistant.asked('go on');
        for (let ofRun = 0; ofRun < 5 && told < count; ofRun++, told++) expect((await assistant.tells(run, `number ${told}`)).body.told).toEqual([{ channel, sent: true }]);
        await assistant.answers(run, 'Done.');
      }
    },
  };
  return assistant;
}
