// The microphone's samples at the rate that the speech service takes.

import { RATE } from './phrases.ts';

/** How many samples of the result a filter reaches to each side. */
const REACH = 8;

/** Turns samples of another rate into those of 16,000 a second, piece by piece as they come. */
export class Resampler {
  readonly #step: number;
  readonly #cut: number;
  readonly #side: number;
  #held: Float32Array;
  /** Where the next sample of the result lies in what is held. */
  #at: number;

  constructor(rate: number) {
    this.#step = rate / RATE;
    // What is higher than the new rate can hold would come back as other tones.
    this.#cut = Math.min(1, 1 / this.#step) * 0.9;
    this.#side = Math.ceil(REACH * Math.max(1, this.#step));
    this.#held = new Float32Array(this.#side);
    this.#at = this.#side;
  }

  take(samples: Float32Array): Float32Array {
    const held = new Float32Array(this.#held.length + samples.length);
    held.set(this.#held);
    held.set(samples, this.#held.length);
    const out: number[] = [];
    for (; Math.floor(this.#at) + this.#side < held.length; this.#at += this.#step) {
      const middle = Math.floor(this.#at);
      let sum = 0;
      let weights = 0;
      for (let i = middle - this.#side + 1; i <= middle + this.#side; i++) {
        const from = i - this.#at;
        const x = Math.PI * from * this.#cut;
        const weight = (x === 0 ? 1 : Math.sin(x) / x) * (0.5 + 0.5 * Math.cos((Math.PI * from) / (this.#side + 1)));
        sum += held[i]! * weight;
        weights += weight;
      }
      out.push(sum / weights);
    }
    const passed = Math.floor(this.#at) - this.#side;
    this.#held = held.slice(passed);
    this.#at -= passed;
    return Float32Array.from(out);
  }
}
