// The streams that belong to a session (src/session-streams.ts), without a hub: how many a person may
// have, which ones a change of a session closes, and that nobody else's are touched. What the hub does
// with them over HTTP is in sign-out-everyone, page-accounts and main-loop.

import { describe, expect, it } from 'vitest';
import { MAX_STREAMS_PER_USER, SessionStreams } from '../src/session-streams.ts';

/** Who each session acts for; a session that is not in it has ended. */
type Sessions = Map<string, { person: string; account: string }>;

function world() {
  const sessions: Sessions = new Map();
  const streams = new SessionStreams((session) => sessions.get(session) ?? null);
  const closed: { name: string; retryMs: number | undefined }[] = [];
  /** Opens a stream of `session` for the account it acts for now. Closing it is noted by its name, and forgets it, as sse.ts does. */
  const open = (name: string, session: string, counted = true): (() => void) => {
    const { person, account } = sessions.get(session)!;
    const release = streams.add({ person, session, account, counted, close: (options) => (closed.push({ name, retryMs: options?.retryMs }), release()) });
    return release;
  };
  return { sessions, streams, closed, open };
}

describe('the streams of a session', () => {
  it('are at most twelve of a person\'s board, over all their sessions: one more closes the oldest', () => {
    const { sessions, streams, closed, open } = world();
    sessions.set('a1', { person: 'ann', account: 'ann' }).set('a2', { person: 'ann', account: 'ann' }).set('b', { person: 'ben', account: 'ben' });
    open('ben', 'b');
    // The stream of a page does not count, and is never closed for one that does.
    open('page', 'a1', false);
    const releases = Array.from({ length: MAX_STREAMS_PER_USER }, (_, i) => open(`ann ${i}`, i % 2 ? 'a1' : 'a2'));
    expect(closed).toEqual([]);
    expect([streams.count('ann'), streams.count('ann', false), streams.count('ben'), streams.count('nobody')]).toEqual([12, 13, 1, 0]);
    open('ann 12', 'a1');
    expect(closed).toEqual([{ name: 'ann 0', retryMs: 60_000 }]);
    // One that closed by itself makes room.
    releases[1]!();
    releases[1]!();
    open('ann 13', 'a1');
    expect(closed).toHaveLength(1);
    expect([streams.count('ann'), streams.count('ann', false), streams.count('ben')]).toEqual([12, 13, 1]);
  });

  it('close when their session ends or acts for somebody else, of the person asked about or of everyone', () => {
    const { sessions, streams, closed, open } = world();
    sessions.set('a1', { person: 'ann', account: 'ann' }).set('a2', { person: 'ann', account: 'band' }).set('b', { person: 'ben', account: 'ben' }).set('c', { person: 'cleo', account: 'cleo' });
    for (const session of ['a1', 'a2', 'b', 'c']) open(session, session);
    open('a1 page', 'a1', false);
    expect(streams.recheck()).toBe(0);
    sessions.delete('a1');
    sessions.delete('b');
    expect(streams.recheck('ann')).toBe(2);
    expect(closed.map((c) => c.name)).toEqual(['a1', 'a1 page']);
    // Without a time to come back at: the page asks for itself whether it is signed in.
    expect(closed.every((c) => c.retryMs === undefined)).toBe(true);
    sessions.set('a2', { person: 'ann', account: 'ann' });
    expect(streams.recheck()).toBe(2);
    expect(closed.map((c) => c.name)).toEqual(['a1', 'a1 page', 'a2', 'b']);
    expect([streams.recheck(), streams.recheck('nobody'), streams.count('ann', false), streams.count('cleo')]).toEqual([0, 0, 0, 1]);
  });

  it('are found by their person: what one does with theirs looks at nobody else\'s', () => {
    const { sessions, streams, open } = world();
    let looked = 0;
    for (let i = 0; i < 1000; i++) {
      const person = `p${i}`;
      sessions.set(person, { person, account: person });
      streams.add({ get person() { looked += 1; return person; }, session: person, account: person, counted: true, close: () => {} });
    }
    looked = 0;
    sessions.set('a', { person: 'ann', account: 'ann' });
    const release = open('ann', 'a');
    expect([streams.count('ann'), streams.recheck('ann')]).toEqual([1, 0]);
    release();
    expect([streams.count('ann'), looked]).toEqual([0, 0]);
  });
});
