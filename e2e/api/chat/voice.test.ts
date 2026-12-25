// Speaking to the assistant and the builder: the page sends the sound of a phrase and gets its words, on a
// server that has the service for it, and the message that is made of them says that it was spoken, so that
// the AI knows. Nothing of what somebody said is kept or logged but the message.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { SpeechService } from '../support/speech-service.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const SECOND = 16_000 * 2;

let service: SpeechService;
let world: World;
beforeEach(async () => {
  service = await SpeechService.start();
  world = await createWorld({ env: { SPEECH_URL: service.address } });
  await world.addUsers('alice', 'bob');
});
afterEach(async () => {
  await closeWorlds();
  await service.close();
});

/** So many seconds of sound, loud enough to be found again wherever it should not be. */
const sound = (seconds: number) => Buffer.alloc(seconds * SECOND, 'hum!');
const says = (seconds: number, who: { as?: string; token?: string } = { as: 'alice' }) => world.api('POST', '/api/speech/words', { ...who, raw: sound(seconds) });

describe('the words of a sound', () => {
  it('come from the service, for whoever has a session', async () => {
    service.words = ['What is on my list today?'];
    const heard = await says(1.5);
    expect([heard.status, heard.body]).toEqual([200, { text: 'What is on my list today?' }]);
    expect(service.heard).toEqual([1.5]);
    // Nobody spoke.
    expect((await says(1)).body).toEqual({ text: '' });
    expect((await says(1, {})).status).toBe(401);
    expect((await says(1, { token: 'alice' })).status).toBe(403);
    expect(world.log.join('\n')).not.toMatch(/on my list|hum!/);
  });

  it('are refused for what is too short, too long or half a sample', async () => {
    for (const raw of [Buffer.alloc(0), sound(0.05), Buffer.alloc(SECOND + 1)]) expect(await world.api('POST', '/api/speech/words', { as: 'alice', raw })).toMatchObject({ status: 400, body: { error: { code: 'invalid_body' } } });
    expect((await says(31)).status).toBe(413);
    expect(service.heard).toEqual([]);
  });

  it('are for 150 seconds a minute, and each person has their own', async () => {
    for (let i = 0; i < 5; i++) expect((await says(30)).status).toBe(200);
    expect(await says(1)).toMatchObject({ status: 429, body: { error: { code: 'too_many_requests' } } });
    expect((await says(1, { as: 'bob' })).status).toBe(200);
    world.pass(60_000);
    expect((await says(1)).status).toBe(200);
  });

  it('cannot be had while the service is not ready or not there', async () => {
    service.isAway = true;
    expect(await says(1)).toMatchObject({ status: 503, body: { error: { code: 'speech_away' } } });
    await service.close();
    expect((await says(1)).status).toBe(503);
    service = await SpeechService.start();
  });
});

it('a page learns whether the server hears it, and a server without the service has no such address', async () => {
  const options = async (on: World) => (await on.api('GET', '/api/signin/options')).body.voice;
  expect(await options(world)).toBe(true);
  const other = await createWorld();
  await other.addUsers('alice');
  expect(await options(other)).toBeUndefined();
  expect((await other.api('POST', '/api/speech/words', { as: 'alice', raw: sound(1) })).status).toBe(404);
});

describe('a message that was spoken', () => {
  const triggers = (runner: EventStream) => runner.events.filter((e) => e.event === 'trigger').map((e) => e.data as Record<string, any>).filter(({ type }) => type === 'agent-run');
  let runner: EventStream;
  beforeEach(async () => {
    runner = await world.runner('alice');
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  });
  const sends = (body: object) => world.api('POST', '/api/chat/messages', { as: 'alice', body });

  it('says so to the AI, in either chat, and stands in the chat as it was said', async () => {
    const [read, aloud] = [await sends({ text: 'What is due?', voice: 'read' }), await sends({ text: 'Make it blue', conversation: 'builder', voice: 'aloud' })];
    expect([read.status, aloud.status]).toEqual([202, 202]);
    expect(read.body.message).toMatchObject({ text: 'What is due?', voice: 'read' });
    await waitFor(() => triggers(runner).length === 2 || undefined);
    const prompt = (words: string) => String(triggers(runner).find((run) => String(run.prompt).endsWith(words))?.prompt);
    expect(prompt('What is due?')).toMatch(/^The user said this message aloud/);
    expect(prompt('What is due?')).not.toContain('reads your final answer');
    expect(prompt('Make it blue')).toMatch(/reads your final answer to them/);
    expect((await world.api('GET', '/api/chat?conversation=builder', { as: 'alice' })).body.messages[0]).toMatchObject({ text: 'Make it blue', voice: 'aloud' });
  });

  it('is marked with nothing else, and one that was typed has no mark', async () => {
    expect(await sends({ text: 'Hello', voice: 'loud' })).toMatchObject({ status: 400 });
    const typed = await sends({ text: 'Hello' });
    expect(typed.status).toBe(202);
    expect(typed.body.message).not.toHaveProperty('voice');
  });
});
