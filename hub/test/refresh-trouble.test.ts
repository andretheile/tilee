// A tile whose refresh script fails run after run: which cause the page guesses from the script's own
// words, when it offers the repair, and which line of the script's words it quotes. The notices with
// their buttons are in e2e/tests/notices.spec.ts.

import { describe, expect, it } from 'vitest';
import { failureWords, refreshCause, repairOffered } from '../src/shared/refresh-trouble.ts';

const causes = (messages: readonly string[], tile = { hasKey: true, newer: false }) => Object.fromEntries(messages.map((m) => [m, refreshCause(m, tile)]));
const all = (messages: readonly string[], cause: string) => Object.fromEntries(messages.map((m) => [m, cause]));

const KEY = [
  'Error: API answered 401',
  'Open-Meteo answered 403: {"reason":"no"}',
  'HTTP/1.1 401 Unauthorized',
  'Request failed with statusCode: 403',
  'Error: invalid api key',
  'WEATHER_API_KEY is not set',
  'the token has expired',
  'Example Fitness no longer accepts the sign-in: press Connect on the tile again',
];
const SERVICE = [
  'The service answered 503.',
  'Example Fitness answered 429 for the activities',
  'requests.exceptions.HTTPError: 502 Server Error: Bad Gateway for url',
  'TypeError: fetch failed\n  [cause]: Error: getaddrinfo ENOTFOUND api.example.org',
  'connect ECONNREFUSED 192.0.2.1:443',
  'TimeoutError: The operation was aborted due to timeout',
  'Too Many Requests',
];
const SCRIPT = [
  'Error: API answered 404',
  'API answered 410',
  'API answered 400: the token parameter is missing',
  "TypeError: Cannot read properties of undefined (reading 'slice')\n    at file:///w/widgets/weather/refresh.mjs:12:503\n    at node:internal/process/task_queues:95:429",
  "KeyError: 'temperature'",
  'exited with code 1',
  '',
];

describe('the probable cause of a failing refresh', () => {
  it('a key that is refused or missing, a service that waiting helps, and everything else', () => {
    expect(causes(KEY)).toEqual(all(KEY, 'key'));
    expect(causes(SERVICE)).toEqual(all(SERVICE, 'service'));
    expect(causes(SCRIPT)).toEqual(all(SCRIPT, 'script'));
  });

  it('a tile without a key has none to look at, and a newer version of a taken tile comes before its repair alone', () => {
    expect(causes(KEY, { hasKey: false, newer: false })).toEqual(all(KEY, 'script'));
    expect(causes(SCRIPT, { hasKey: true, newer: true })).toEqual(all(SCRIPT, 'update'));
    expect(causes([...KEY, ...SERVICE], { hasKey: true, newer: true })).toEqual({ ...all(KEY, 'key'), ...all(SERVICE, 'service') });
  });

  it('200 failing tiles are sorted at once, whatever their scripts printed', () => {
    const hostile = ['status '.repeat(70), 'key '.repeat(125), `${'time'.repeat(120)}out`, '4'.repeat(500)];
    const started = performance.now();
    for (let i = 0; i < 200; i++) refreshCause(hostile[i % hostile.length]!, { hasKey: true, newer: false });
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('when a repair is offered', () => {
  it('after three failures in a row, after two for a tile that runs less often than every six hours, never without a count', () => {
    const since = '2026-12-01T07:00:00.000Z';
    const offered = (every: string) => [1, 2, 3, 4].map((times) => repairOffered({ times, since }, every));
    expect(offered('15m')).toEqual([false, false, true, true]);
    expect(offered('6h')).toEqual([false, false, true, true]);
    expect(offered('361m')).toEqual([false, true, true, true]);
    expect(offered('1d')).toEqual([false, true, true, true]);
    expect(repairOffered(undefined, '1d')).toBe(false);
  });
});

describe('the words of a script a notice quotes', () => {
  it('the line that names the error, without the places in the code around it, as one line of shown letters', () => {
    expect(failureWords("file:///w/refresh.mjs:5\nif (!res.ok) throw new Error(`API answered`);\n               ^\n\nError: API answered 500\n    at file:///w/refresh.mjs:5:21\n    at async main (file:///w/refresh.mjs:9:3)\n\nNode.js v24.1.0")).toBe('Error: API answered 500');
    expect(failureWords('Traceback (most recent call last):\n  File "/w/refresh.py", line 4, in <module>\n    data["x"]\nKeyError: \'x\'')).toBe("KeyError: 'x'");
    expect(failureWords('one\nthe plug did not answer\n')).toBe('the plug did not answer');
    expect(failureWords('a \u202e“quoted”\u0007 word')).toBe('a "quoted" word');
    expect([...failureWords('é'.repeat(400))!]).toHaveLength(160);
    expect(failureWords(' \n ')).toBeNull();
  });
});
