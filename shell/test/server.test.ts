// How the page asks the hub (src/server): one call by its route, an answer that stays current by itself, and the
// live stream behind it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ask, askOnce, closeStream, hear, kept, leaving, onceUp, openStream, outcomeOf, outcomeThere, signedOut, whenLeaving, type FitRules, type StreamHolder } from '../src/server/index.ts';
import { HOLDER, hubFromNow, settled, Stream, type Sent } from './hub-stand-in.ts';

vi.stubGlobal('window', globalThis);

let sent: Sent[];

beforeEach(() => {
  signedOut();
  sent = hubFromNow();
});

const rules = kept('GET /api/rules');
const answer = (...ids: string[]) => ({ rules: ids.map((id) => ({ id })) }) as unknown as FitRules;
const known = () => rules.get().value?.rules.map((rule) => rule.id) ?? null;

describe('a call', () => {
  it('goes to the address of its route, with what the address names and its body', async () => {
    const switched = ask('PATCH /api/rules/{id}', { id: 'a/b c', body: { on: true } });
    const { method, url, body } = sent[0]!;
    expect([method, url, body]).toEqual(['PATCH', '/api/rules/a%2Fb%20c', { on: true }]);
    await sent[0]!.answer({ id: 'a/b c' });
    expect(await switched).toEqual({ id: 'a/b c' });
  });

  it('asks with what its query names, and leaves out what has no value', () => {
    void askOnce('GET /api/library', { query: { lang: 'de', q: 'to do & more' } });
    void askOnce('GET /api/library', { query: { lang: 'en', q: undefined } });
    expect(sent.map(({ url }) => url)).toEqual(['/api/library?lang=de&q=to%20do%20%26%20more', '/api/library?lang=en']);
  });

  it('is sent once where it may not be sent again', () => {
    void ask('POST /api/routines/{id}/run', { id: 'a' });
    void askOnce('POST /api/routines/{id}/run', { id: 'a' });
    expect(sent.map(({ again }) => again)).toEqual([undefined, false]);
  });
});

describe('the outcome of what a workspace was asked to do', () => {
  const outcome = (id: string) => ({ id, type: 'refresh', ok: true, message: '' });

  it('is there whether the stream brings it before or after it is asked for, and once', async () => {
    openStream(HOLDER);
    Stream.now.says('trigger', outcome('early'));
    expect(await outcomeOf('early')).toMatchObject({ id: 'early', ok: true });
    expect(outcomeThere('early')).toBeNull();
    const late = outcomeOf('late');
    Stream.now.says('trigger', outcome('another'));
    Stream.now.says('trigger', outcome('late'));
    expect(await late).toMatchObject({ id: 'late' });
    expect(outcomeThere('another')).toMatchObject({ id: 'another' });
  });

  it('is nothing when none came in time', async () => {
    expect(await outcomeOf('never', 1)).toBeNull();
  });
});

describe('an answer that is kept', () => {
  it('is asked for once somebody wants it, and again whenever the hub says that it is another one', async () => {
    openStream(HOLDER);
    Stream.now.onopen();
    Stream.now.says('rules');
    expect(sent).toHaveLength(0);
    void rules.load();
    await sent[0]!.answer(answer('one'));
    expect(known()).toEqual(['one']);
    Stream.now.says('routines');
    expect(sent).toHaveLength(1);
    Stream.now.says('rules');
    await sent[1]!.answer(answer('one', 'two'));
    expect(known()).toEqual(['one', 'two']);
  });

  it('is one for the whole page, and tells everyone who looks at it', async () => {
    let told = 0;
    const leave = rules.subscribe(() => told++);
    void kept('GET /api/rules').load();
    await sent[0]!.answer(answer('one'));
    expect([known(), told]).toEqual([['one'], 1]);
    leave();
    rules.change(() => answer());
    expect([known(), told]).toEqual([[], 1]);
  });

  it('is the newest one, also where an older answer comes later', async () => {
    void rules.load();
    void rules.load();
    await sent[1]!.answer(answer('new'));
    await sent[0]!.answer(answer('old'));
    expect(known()).toEqual(['new']);
  });

  it('is asked for by whoever only makes sure of it where it is neither here nor on its way', async () => {
    void rules.need();
    void rules.need();
    expect(sent).toHaveLength(1);
    await sent[0]!.refuse(new Error('away'));
    void rules.need();
    expect(sent).toHaveLength(2);
    await sent[1]!.answer(answer('one'));
    void rules.need();
    expect(sent).toHaveLength(2);
    signedOut();
    void rules.need();
    expect(sent).toHaveLength(3);
  });

  it('stays while asking again fails, and says why', async () => {
    void rules.load();
    await sent[0]!.answer(answer('one'));
    const away = new Error('away');
    void rules.load();
    await sent[1]!.refuse(away);
    expect([known(), rules.get().error]).toEqual([['one'], away]);
    void rules.load();
    await sent[2]!.answer(answer('two'));
    expect([known(), rules.get().error]).toEqual([['two'], null]);
  });

  it('is asked for again by the news also where the first try failed, but not for whoever signs in next', async () => {
    openStream(HOLDER);
    void rules.load();
    await sent[0]!.refuse(new Error('away'));
    Stream.now.says('rules');
    expect(sent).toHaveLength(2);
    signedOut();
    Stream.now.says('rules');
    expect(sent).toHaveLength(2);
  });

  it('is asked for again after a gap in the stream, in which it may have changed', async () => {
    openStream(HOLDER);
    Stream.now.onopen();
    void rules.load();
    await sent[0]!.answer(answer('one'));
    Stream.now.onopen();
    expect(sent).toHaveLength(2);
  });

  it('is asked for again while it is on its way, as that answer may be older than the news', async () => {
    openStream(HOLDER);
    Stream.now.says('rules', {});
    expect(sent).toHaveLength(0);
    void rules.load();
    Stream.now.says('rules', {});
    expect(sent).toHaveLength(2);
    await sent[1]!.answer(answer('new'));
    await sent[0]!.answer(answer('old'));
    expect(known()).toEqual(['new']);
  });

  it('is asked for once more when the stream is up the first time, where it may not be older than that', async () => {
    const shares = kept('GET /api/shares');
    void shares.load();
    void rules.load();
    openStream(HOLDER);
    Stream.now.onopen();
    expect(sent.map(({ url }) => url)).toEqual(['/api/shares', '/api/rules', '/api/shares']);
  });

  it('waits a moment after a gap where every page has it, so that what somebody looks at goes first', async () => {
    const shares = kept('GET /api/shares');
    openStream(HOLDER);
    Stream.now.onopen();
    void shares.load();
    void rules.load();
    vi.useFakeTimers();
    Stream.now.onopen();
    const [first, later] = [sent.slice(2).map(({ url }) => url), vi.runAllTimers() && sent.slice(3).map(({ url }) => url)];
    vi.useRealTimers();
    expect([first, later]).toEqual([['/api/rules'], ['/api/shares']]);
  });

  it('is forgotten when the person is signed out, and so is what was on its way for them', async () => {
    void rules.load();
    await sent[0]!.answer(answer('theirs'));
    void rules.load();
    signedOut();
    expect(known()).toBeNull();
    await sent[1]!.answer(answer('theirs'));
    expect(known()).toBeNull();
    void rules.load();
    await sent[2]!.answer(answer('of the next one'));
    expect(known()).toEqual(['of the next one']);
  });

  it('is there only while somebody shows it, where the page keeps it no longer than that', async () => {
    const secrets = kept('GET /api/secrets');
    openStream(HOLDER);
    Stream.now.says('secrets');
    expect(sent).toHaveLength(0);
    const leave = [secrets.subscribe(() => {}), secrets.subscribe(() => {})];
    void secrets.load();
    await sent[0]!.answer({ secrets: [] });
    leave[0]!();
    Stream.now.says('secrets');
    await sent[1]!.answer({ secrets: [{ name: 'KEY' }] });
    expect(secrets.get().value?.secrets).toEqual([{ name: 'KEY' }]);
    Stream.now.says('secrets');
    leave[1]!();
    expect(secrets.get().value).toBeNull();
    await sent[2]!.answer({ secrets: [] });
    expect(secrets.get().value).toBeNull();
    Stream.now.says('secrets');
    expect(sent).toHaveLength(3);
  });

  it('is tried again by the next news where every page has it and the first try failed', async () => {
    const jobs = kept('GET /api/jobs');
    openStream(HOLDER);
    void jobs.load();
    await sent[0]!.refuse(new Error('away'));
    Stream.now.says('jobs');
    await sent[1]!.answer({ jobs: [] });
    expect(jobs.get().value).toEqual({ jobs: [] });
  });
});

describe('an answer that is another one for many people at once', () => {
  const notices = kept('GET /api/notices');
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  it('is asked for within three seconds, once for all that was said meanwhile', () => {
    openStream(HOLDER);
    Stream.now.says('notices');
    notices.again();
    vi.advanceTimersByTime(3000);
    // Nobody wants it yet.
    expect(sent).toHaveLength(0);
    void notices.load();
    expect(sent).toHaveLength(1);
    for (let i = 0; i < 5; i++) Stream.now.says('notices');
    notices.again();
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(3000);
    expect(sent).toHaveLength(2);
  });

  it('is not asked for any more once the person is signed out', () => {
    openStream(HOLDER);
    void notices.load();
    Stream.now.says('notices');
    signedOut();
    vi.advanceTimersByTime(3000);
    expect(sent).toHaveLength(1);
  });
});

describe('signing out', () => {
  it('waits for every part that has something to end first, and goes on where one cannot', async () => {
    const ended: string[] = [];
    whenLeaving(() => Promise.reject(new Error('away')));
    whenLeaving(async () => {
      await settled();
      ended.push('this device');
    });
    await leaving();
    expect(ended).toEqual(['this device']);
  });
});

describe('the live stream', () => {
  it('tells everyone who hears its news, whether they came before it was opened or after', () => {
    const heard: string[] = [];
    hear<{ name: string }>('data', ({ name }) => heard.push(`before: ${name}`));
    openStream(HOLDER);
    hear<{ name: string }>('data', ({ name }) => heard.push(`after: ${name}`));
    Stream.now.says('data', { name: 'shopping' });
    openStream(HOLDER);
    Stream.now.says('data', { name: 'plants' });
    expect(heard).toEqual(['before: shopping', 'after: shopping', 'before: plants', 'after: plants']);
    closeStream();
    expect(Stream.now.readyState).toBe(Stream.CLOSED);
  });

  it('says how it is: not up yet, up, up again after a gap, and given up', async () => {
    const was: string[] = [];
    const holder: StreamHolder = { at: '/api/events', up: (again) => was.push(again ? 'up again' : 'up'), down: (how) => was.push(how), stillWanted: () => Promise.resolve(false) };
    openStream(holder);
    Stream.now.onopen();
    Stream.now.onerror();
    Stream.now.onopen();
    Stream.now.close();
    Stream.now.onerror();
    await settled();
    expect(was).toEqual(['up', 'reconnecting', 'up again', 'offline']);
  });

  it('has what would else be asked for twice wait until it is up, and forgets it for whoever signs in next', () => {
    const asked: string[] = [];
    onceUp(() => asked.push('for nobody'));
    signedOut();
    openStream(HOLDER);
    onceUp(() => asked.push('waits'));
    expect(asked).toEqual([]);
    Stream.now.onopen();
    onceUp(() => asked.push('at once'));
    expect(asked).toEqual(['waits', 'at once']);
    Stream.now.onerror();
    onceUp(() => asked.push('after a gap'));
    Stream.now.onopen();
    expect(asked).toEqual(['waits', 'at once', 'after a gap']);
  });

  it('missed something also where the very first try failed', () => {
    const was: string[] = [];
    openStream({ ...HOLDER, up: (again) => was.push(again ? 'up again' : 'up'), down: (how) => was.push(how) });
    Stream.now.onerror();
    Stream.now.onopen();
    expect(was).toEqual(['connecting', 'up again']);
  });
});
