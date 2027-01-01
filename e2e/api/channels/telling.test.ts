// What reaches a person who is not at their board: the answer to what they wrote from their phone, the result of a routine
// that they let tell them, and what an assistant tells them by itself, in Telegram or by mail. What did not arrive is said
// on the board, and nothing is sent twice.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { channelsOf, letTell, madeRoutine, messagesOf, remarks, withAssistant, type Assistant } from '../support/assistant.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { createTelegramWorld, pairTelegram, type TelegramWorld } from '../support/telegram-world.ts';
import type { ChannelsResponse, Routine } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, DAY_MS } from '../support/world.ts';

const CHAT = 77001;

let world: TelegramWorld;
let assistant: Assistant;
let answered: number;
beforeEach(async () => {
  world = await createTelegramWorld({ waits: { patience: 2000 } });
  await world.addUser('alice');
  assistant = await withAssistant(world, 'alice');
  await pairTelegram(world, world.telegram, 'alice', CHAT);
  answered = 0;
});
afterEach(closeWorlds);

/** The person writes from their phone, and the assistant answers. */
async function answer(text: string): Promise<void> {
  await world.writes(CHAT, 'and now?');
  await assistant.answers(await assistant.run(answered++), text);
}

describe('what does not arrive at once', () => {
  const tries = (text: string) => world.telegram.seen.filter(({ method, body }) => method === 'sendMessage' && body.text === text);

  it('refused with 429, it goes once more after the time that Telegram says, as it was', async () => {
    world.telegram.hostile('sendMessage', { kind: 'refuse', status: 429, retryAfter: 1 });
    await answer('a ~~first~~ one');
    await world.said(CHAT, 'a first one');
    const [refused, sent, ...more] = tries('a first one');
    expect(more).toEqual([]);
    expect(sent!.at - refused!.at).toBeGreaterThanOrEqual(950);
    expect([refused!.body, sent!.body].map(({ entities }) => entities)).toEqual(Array(2).fill([{ type: 'strikethrough', offset: 2, length: 5 }]));
    expect(await remarks(world, 'alice')).toEqual([]);
  });

  it('what may have arrived is not sent again, and the board says so: after no answer, and after a stop of the server in between', async () => {
    world.telegram.hostile('sendMessage', { kind: 'hang' });
    await answer('second');
    await waitFor(async () => (await remarks(world, 'alice')).length === 1);
    world.telegram.hostile('sendMessage', { kind: 'hang' });
    await answer('third');
    await world.telegram.waitFor(() => tries('third').length === 1);
    await world.restart();
    await waitFor(async () => (await remarks(world, 'alice')).length === 2);
    expect(await remarks(world, 'alice')).toEqual(Array(2).fill('channel.telegram.perhaps'));
    assistant = await withAssistant(world, 'alice');
    answered = 0;
    await answer('fourth');
    await world.said(CHAT, 'fourth');
    expect([tries('second').length, tries('third').length]).toEqual([1, 1]);
  });

  it('entities that Telegram refuses: the text goes once more at once without them; refused again, the board says so', async () => {
    world.telegram.hostile('sendMessage', { kind: 'refuse', status: 400, description: "Bad Request: can't parse entities" });
    await answer('a **bold** one');
    expect((await world.said(CHAT, 'a bold one')).body).toEqual({ chat_id: String(CHAT), text: 'a bold one', link_preview_options: { is_disabled: true } });
    expect(tries('a bold one').map(({ body }) => body.entities)).toEqual([[{ type: 'bold', offset: 2, length: 4 }], undefined]);
    await world.settled();
    expect(world.logged('telegram.entities-refused')).toEqual([expect.stringMatching(/@alice\b.*refused 400 Bad Request: can't parse entities/)]);
    expect(world.log.join('\n')).not.toContain('bold one');
    expect(await remarks(world, 'alice')).toEqual([]);

    world.telegram.hostile('sendMessage', { kind: 'refuse', status: 400 }, 2);
    await answer('a *second* one');
    await waitFor(async () => (await remarks(world, 'alice')).length > 0);
    expect(await remarks(world, 'alice')).toEqual(['channel.telegram.refused']);
    expect(tries('a second one')).toHaveLength(2);
  });

  it('40 a day go to a chat; then the board says that one was not sent and why, until the next day', async () => {
    const before = (await channelsOf(world, 'alice')).telegram!.sentToday;
    for (let n = before; n < 40; n++) await answer(`number ${n}`);
    await world.said(CHAT, 'number 39');
    await answer('one too many');
    const [remark] = await waitFor(async () => {
      const remarks = (await messagesOf(world, 'alice')).filter(({ notice }) => notice === 'channel');
      return remarks.length > 0 && remarks;
    });
    expect(remark).toMatchObject({ channel: 'telegram', textSaid: { code: 'channel.telegram.daily_limit' } });
    expect(remark!.text).toContain('the limit of 40 messages a day is reached');
    expect((await channelsOf(world, 'alice')).telegram!.sentToday).toBe(40);
    await world.pass(DAY_MS);
    await answer('a new day');
    await world.said(CHAT, 'a new day');
    expect(tries('one too many')).toEqual([]);
  }, 30_000);
});

describe('a routine’s result', () => {
  it('goes to the channels that the person let it tell them in, under its title; one without goes nowhere', async () => {
    const telling = await madeRoutine(world, 'alice', 'Morning', { tell: ['telegram'] });
    expect(telling).toMatchObject({ tell: ['telegram'], wantsTell: [] });
    const silent = await madeRoutine(world, 'alice', 'Quiet one');
    await assistant.reports(silent, 'Nothing for the phone');
    await assistant.reports(telling, 'Rain at noon.');
    expect((await world.said(CHAT, 'Rain at noon.')).text).toBe('Morning\n\nRain at noon.');
    expect(world.telegram.sent.some(({ text }) => text.includes('Nothing for the phone'))).toBe(false);
  });

  it('only the person lets it tell them: a builder may ask for it, an assistant and a script may not, and a builder’s change of the routine makes it a question again', async () => {
    const telling = await madeRoutine(world, 'alice', 'Morning', { tell: ['telegram'] });
    const silent = await madeRoutine(world, 'alice', 'Quiet one');
    const change = (token: string, { id }: Routine, body: unknown) => world.api('PATCH', `/api/routines/${id}`, { token, body });
    const byScript = await world.api('POST', '/api/routines', { token: 'alice', body: { title: 'T', prompt: 'p', schedule: { kind: 'daily', times: ['09:00'] }, tell: ['telegram'] } });
    expect(byScript.body.error.code).toBe('tell_needs_user');
    const builder = await assistant.asked('build', 'builder');
    expect((await change(builder.runToken, silent, { wantsTell: ['telegram'] })).body).toMatchObject({ tell: [], wantsTell: ['telegram'] });
    const chat = await assistant.asked('hi');
    expect((await change(chat.runToken, silent, { wantsTell: ['mail'] })).body.error.code).toBe('tell_needs_builder');
    expect((await change(builder.runToken, telling, { prompt: 'Brief me twice.' })).body).toMatchObject({ tell: [], wantsTell: ['telegram'] });
    const agreed = await world.api('PATCH', `/api/routines/${silent.id}`, { as: 'alice', body: { tell: ['telegram'], wantsTell: [] } });
    expect(agreed.body).toMatchObject({ tell: ['telegram'], wantsTell: [] });
  });
});

describe('what an assistant tells by itself (bin/board tell)', () => {
  it('reaches the channels that are on for it, five times a run; a builder, a script and an assistant without a channel are refused', async () => {
    const run = await assistant.asked('remind me');
    expect((await assistant.tells(run, 'Leave now.')).body.error.code).toBe('no_channel');
    await letTell(world, 'alice');
    expect((await assistant.tells(run, 'Leave now.')).body).toEqual({ told: [{ channel: 'telegram', sent: true }] });
    await world.said(CHAT, 'Leave now.');
    expect((await messagesOf(world, 'alice')).find(({ notice }) => notice === 'told')).toMatchObject({ text: 'Leave now.', channel: 'telegram', run: run.run });

    expect((await assistant.tells(run, 'x', ['/files/a.png'])).body.error.message).toContain('file:<id>');
    expect((await assistant.tells(run, 'x', ['file:000000000000000000000000'])).body.error.code).toBe('unknown_file');
    for (let n = 0; n < 4; n++) expect((await assistant.tells(run, `again ${n}`)).status).toBe(200);
    expect((await assistant.tells(run, 'one more')).body.error.code).toBe('tell_limit');

    const builder = await assistant.asked('build', 'builder');
    expect((await assistant.tells(builder, 'from the builder')).status).toBe(403);
    expect((await assistant.tells({ ...run, runToken: 'alice' }, 'from a script')).body.error.code).toBe('run_token_required');
    await world.said(CHAT, 'again 3');
    expect(world.telegram.sent.some(({ text }) => text.startsWith('from '))).toBe(false);
  });
});

describe('by mail', () => {
  it('an account with a confirmed address can be told there, one without cannot switch it on; a mail is the text a person reads, and off is off', async () => {
    const mail = await createMailWorld();
    await mail.person('ann', 'ann@example.org');
    await mail.person('ben');
    expect((await mail.api('PATCH', '/api/channels/mail', { as: 'ben', body: { on: true } })).body.error.code).toBe('no_address');
    const on = await mail.api<ChannelsResponse>('PATCH', '/api/channels/mail', { as: 'ann', body: { on: true, assistant: true } });
    expect(on.body.mail).toMatchObject({ address: 'ann@example.org', on: true, assistant: true });
    expect(on.body.telegram).toBeNull();
    const anns = await withAssistant(mail, 'ann');
    const weekly = await madeRoutine(mail, 'ann', 'Weekly money', { tell: ['mail'] });
    await anns.reports(weekly, 'You spent **120 EUR**. {app} stays as typed.\n- See [it](https://example.org/s).');
    const [first, ...more] = await mail.mailsTo('ann@example.org');
    expect(more).toEqual([]);
    expect(first!.subject).toBe('Example: Weekly money');
    expect(first!.text).toContain('You spent 120 EUR. {app} stays as typed.');
    expect(first!.text).toContain('• See it (https://example.org/s).');
    expect(first!.text).toContain('You can switch mail off in Settings, Notifications.');
    expect(mail.log.some((line) => line.includes('120 EUR'))).toBe(false);
    await mail.api('PATCH', '/api/channels/mail', { as: 'ann', body: { on: false } });
    await anns.reports(weekly, 'again');
    expect(await mail.mailsTo('ann@example.org')).toHaveLength(1);
  });
});
