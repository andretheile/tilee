// Finds what somebody says in the sound of the microphone, and cuts it into phrases at the pauses, so
// that each can be turned into words while the next is being said. What is quiet leaves the device
// never. It works on samples alone, in frames of 20 ms, and so does the same in a test.

/** Samples a second, as the server's speech service takes them (docker/speech/server.py). */
export const RATE = 16_000;
const FRAME = RATE / 50;

const frames = (ms: number) => Math.round(ms / 20);
/** What goes with a phrase from before it was noticed, for the soft beginning of a word. */
const BEFORE = frames(300);
/** Speech is noticed when so many of the last frames are loud. */
const NOTICED = { of: 6, loud: 4 };
/** So long a pause ends a phrase: longer than one between words, shorter than one between thoughts. */
const PAUSE = frames(500);
/** Of the pause, so much stays with the phrase. */
const AFTER = frames(240);
/** Whatever is shorter is a click or a cough. */
const SHORTEST = frames(180);
/** A phrase that goes on is cut, at the quietest place of its last seconds; the service takes 30 seconds. */
const LONGEST = frames(24_000);
const CUT_WITHIN = frames(6000);

/** How much louder than the room speech is, in dB, to be noticed and to go on. */
const LOUDER = 10;
const STILL_LOUD = 6;
/** Nothing softer is speech, and before the room is known nothing louder is the room. In dB of full scale. */
const SOFTEST = -62;
const ROOM_UNKNOWN = -52;
/** Two filters of the simplest kind let through what lies above 180 Hz, and one what lies below 2,500 Hz. */
const HIGH_PASS = 1 / (1 + (2 * Math.PI * 180) / RATE);
const LOW_PASS = 1 - Math.exp((-2 * Math.PI * 2500) / RATE);
/** The room is as loud as the softest moment of these last seconds: everybody who speaks pauses that often. */
const ROOM = { parts: 8, frames: frames(500) };

export interface Heard {
  /** Somebody said this. */
  phrase(sound: Int16Array<ArrayBuffer>): void;
  /** For how long nobody has spoken, in ms; 0 while somebody does. */
  quiet(ms: number): void;
  /** How loud it is, from 0 for the room to 1. */
  level(level: number): void;
}

export class Phrases {
  readonly #heard: Heard;
  /** What came and makes no whole frame yet. */
  #rest = new Float32Array(0);
  readonly #passed = [
    { in: 0, out: 0 },
    { in: 0, out: 0 },
  ];
  #softened = 0;
  /** The frames that may belong to a phrase, and how loud each is. */
  #kept: { samples: Float32Array; db: number }[] = [];
  #recent: boolean[] = [];
  #speaks = false;
  #loud = 0;
  #pause = 0;
  #quiet = 0;
  #smooth = ROOM_UNKNOWN;
  #room: number[] = [];
  #partOfRoom = { min: Infinity, frames: 0 };

  constructor(heard: Heard) {
    this.#heard = heard;
  }

  /** Takes the next samples, from -1 to 1. */
  take(samples: Float32Array): void {
    const all = new Float32Array(this.#rest.length + samples.length);
    all.set(this.#rest);
    all.set(samples, this.#rest.length);
    let at = 0;
    for (; at + FRAME <= all.length; at += FRAME) this.#frame(all.slice(at, at + FRAME));
    this.#rest = all.slice(at);
  }

  /** The microphone is off: what was being said is a phrase as it is. */
  end(): void {
    if (this.#speaks) this.#cut(this.#kept.length);
    this.#speaks = false;
    this.#kept = [];
  }

  #frame(samples: Float32Array): void {
    const db = this.#loudness(samples);
    const room = this.#roomWith(db);
    this.#kept.push({ samples, db });
    const isLoud = db > Math.max(room + (this.#speaks ? STILL_LOUD : LOUDER), SOFTEST);
    this.#heard.level(Math.min(1, Math.max(0, (db - room - STILL_LOUD) / 30)));
    if (!this.#speaks) {
      this.#recent = [...this.#recent.slice(1 - NOTICED.of), isLoud];
      if (this.#recent.filter(Boolean).length >= NOTICED.loud) {
        this.#speaks = true;
        this.#loud = NOTICED.loud;
        this.#pause = 0;
        this.#recent = [];
      } else if (this.#kept.length > BEFORE) this.#kept.shift();
    } else if (isLoud) {
      this.#loud++;
      this.#pause = 0;
    } else if (++this.#pause >= PAUSE) {
      this.#cut(this.#kept.length - PAUSE + AFTER);
      this.#speaks = false;
      this.#kept = this.#kept.slice(-BEFORE);
    }
    if (this.#speaks && this.#kept.length >= LONGEST) {
      const from = this.#kept.length - CUT_WITHIN;
      const quietest = this.#kept.slice(from).reduce((best, { db }, i, all) => (db < all[best]!.db ? i : best), 0);
      this.#cut(from + quietest);
      this.#kept = this.#kept.slice(from + quietest);
    }
    this.#quiet = this.#speaks ? this.#pause : this.#quiet + 1;
    this.#heard.quiet(this.#quiet * 20);
  }

  /** The first so many frames are a phrase, unless hardly any of it is loud. */
  #cut(count: number): void {
    if (this.#loud >= SHORTEST) {
      const sound = new Int16Array(count * FRAME);
      this.#kept.slice(0, count).forEach(({ samples }, i) => {
        for (let j = 0; j < FRAME; j++) sound[i * FRAME + j] = Math.round(Math.max(-1, Math.min(1, samples[j]!)) * 32_767);
      });
      this.#heard.phrase(sound);
    }
    this.#loud = 0;
  }

  /** In dB of full scale, of the tones that a voice has: a room is full of lower ones, and a fan of higher ones. */
  #loudness(samples: Float32Array): number {
    let sum = 0;
    for (const sample of samples) {
      const once = this.#highPass(0, sample);
      this.#softened += (this.#highPass(1, once) - this.#softened) * LOW_PASS;
      sum += this.#softened * this.#softened;
    }
    return 10 * Math.log10(sum / samples.length + 1e-10);
  }

  #highPass(stage: 0 | 1, sample: number): number {
    const was = this.#passed[stage]!;
    was.out = HIGH_PASS * (was.out + sample - was.in);
    was.in = sample;
    return was.out;
  }

  /** How loud the room is, this frame included. */
  #roomWith(db: number): number {
    this.#smooth += (db - this.#smooth) * 0.3;
    const part = this.#partOfRoom;
    part.min = Math.min(part.min, this.#smooth);
    if (++part.frames >= ROOM.frames) {
      this.#room = [...this.#room.slice(1 - ROOM.parts), part.min];
      this.#partOfRoom = { min: Infinity, frames: 0 };
    }
    const min = Math.min(part.min, ...this.#room);
    return this.#room.length < ROOM.parts ? Math.min(min, ROOM_UNKNOWN) : min;
  }
}
