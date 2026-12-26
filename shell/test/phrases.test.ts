// What the page makes of a microphone's sound (shell/src/chat/voice/phrases.ts, resample.ts): phrases cut at the
// pauses, whatever the room is like, and samples at the speech service's rate.

import { describe, expect, it } from 'vitest';
import { Phrases, RATE } from '../src/chat/voice/phrases.ts';
import { Resampler } from '../src/chat/voice/resample.ts';

/** The same noise in each run. */
function noise(seed = 1): () => number {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return (state / 2_147_483_647) * 2 - 1;
  };
}

/** Something like a voice: a tone of 140 Hz with its overtones, that swells about four times a second, as syllables do. */
const voice = (seconds: number, loud: number) =>
  Float32Array.from({ length: seconds * RATE }, (_, i) => {
    const at = i / RATE;
    const swell = 0.55 - 0.45 * Math.cos(2 * Math.PI * 4 * at);
    return loud * swell * [1, 2, 3, 4, 5, 6].reduce((sum, n) => sum + Math.sin(2 * Math.PI * 140 * n * at) / n / 2, 0);
  });
const quiet = (seconds: number) => new Float32Array(seconds * RATE);

function joined(...parts: Float32Array[]): Float32Array {
  const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** In a room with this noise, what comes out: the length of each phrase in seconds, and the longest silence told. */
function heard(sound: Float32Array, room: (i: number) => number, piece = 341) {
  const phrases: number[] = [];
  const quietAt: number[] = [];
  let level = 0;
  const cut = new Phrases({ phrase: (samples) => phrases.push(samples.length / RATE), quiet: (ms) => quietAt.push(ms), level: (now) => (level = Math.max(level, now)) });
  const all = sound.map((sample, i) => sample + room(i));
  for (let at = 0; at < all.length; at += piece) cut.take(all.slice(at, at + piece));
  const before = phrases.length;
  cut.end();
  return { phrases, atEnd: phrases.length - before, quietAt, level };
}

const random = noise();
const rooms: Record<string, (i: number) => number> = {
  'a quiet room': () => 0.0005 * random(),
  'a room with a fan': () => 0.006 * random(),
  // Low and loud, as in a car: a hum far below a voice.
  'a car': (i) => 0.08 * Math.sin((2 * Math.PI * 45 * i) / RATE) + 0.002 * random(),
};

describe('phrases', () => {
  for (const [name, room] of Object.entries(rooms)) {
    it(`cuts at the pauses in ${name}`, () => {
      const sound = joined(quiet(1), voice(1.5, 0.15), quiet(1), voice(2, 0.15), quiet(1.5));
      const { phrases, atEnd, quietAt, level } = heard(sound, room);
      expect(phrases).toHaveLength(2);
      // With a little of the room around each, so that no soft sound is lost.
      for (const [i, spoke] of [1.5, 2].entries()) {
        expect(phrases[i]).toBeGreaterThan(spoke);
        expect(phrases[i]).toBeLessThan(spoke + 0.7);
      }
      expect(atEnd).toBe(0);
      expect(quietAt.at(-1)).toBeGreaterThan(1000);
      expect(level).toBeGreaterThan(0.2);
    });
  }

  it('hears a soft voice, and nothing where nobody speaks', () => {
    expect(heard(joined(quiet(1), voice(1.5, 0.015), quiet(1)), rooms['a quiet room']!).phrases).toHaveLength(1);
    for (const room of Object.values(rooms)) expect(heard(quiet(20), room)).toMatchObject({ phrases: [], atEnd: 0 });
  });

  it('takes a click for no phrase', () => {
    const click = Float32Array.from({ length: 0.06 * RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 900 * i) / RATE));
    expect(heard(joined(quiet(1), click, quiet(2)), rooms['a quiet room']!).phrases).toEqual([]);
  });

  it('hands over what is being said when the microphone goes off', () => {
    const { phrases, atEnd } = heard(joined(quiet(1), voice(1.5, 0.15)), rooms['a quiet room']!);
    expect([phrases.length, atEnd]).toEqual([1, 1]);
  });

  it('cuts somebody who never pauses, before the speech service has too much', () => {
    const { phrases } = heard(joined(quiet(1), voice(60, 0.15), quiet(1)), rooms['a quiet room']!);
    expect(phrases.length).toBeGreaterThan(2);
    expect(Math.max(...phrases)).toBeLessThan(25);
    expect(phrases.reduce((sum, seconds) => sum + seconds)).toBeGreaterThan(59.5);
  });
});

describe('the rate', () => {
  const tone = (hertz: number, rate: number, seconds = 1) => Float32Array.from({ length: seconds * rate }, (_, i) => Math.sin((2 * Math.PI * hertz * i) / rate));
  const inPieces = (samples: Float32Array, rate: number, piece: number) => {
    const resampler = new Resampler(rate);
    const parts: Float32Array[] = [];
    for (let at = 0; at < samples.length; at += piece) parts.push(resampler.take(samples.slice(at, at + piece)));
    return joined(...parts);
  };
  const loudness = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);

  it.each([48_000, 44_100, 16_000, 8000])('is 16,000 a second from %i, and a tone stays the same', (rate) => {
    const out = inPieces(tone(440, rate), rate, 1024);
    expect(out.length).toBeGreaterThan(RATE - 40);
    expect(out.length).toBeLessThanOrEqual(RATE);
    const wanted = tone(440, RATE);
    const off = out.slice(100, 15_000).map((sample, i) => sample - wanted[i + 100]!);
    expect(loudness(off)).toBeLessThan(0.02);
  });

  it('is the same in one piece and in many', () => {
    const samples = tone(1000, 44_100);
    const [whole, many] = [inPieces(samples, 44_100, samples.length), inPieces(samples, 44_100, 100)];
    expect(many.length).toBe(whole.length);
    expect(loudness(many.map((sample, i) => sample - whole[i]!))).toBeLessThan(1e-6);
  });

  it('leaves out tones that would come back as others', () => {
    expect(loudness(inPieces(tone(12_000, 48_000), 48_000, 1024))).toBeLessThan(0.05);
  });
});
