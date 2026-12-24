// What was used last, kept in memory within a bound.

/**
 * Values by their key, of which the least recently used go once all together cost more than `most`.
 * The newest stays also when it alone costs more.
 */
export class Recent<V> {
  readonly #most: number;
  readonly #costOf: (value: V) => number;
  readonly #held = new Map<string, { value: V; cost: number }>();
  #cost = 0;

  constructor(most: number, costOf: (value: V) => number) {
    this.#most = most;
    this.#costOf = costOf;
  }

  get(key: string): V | undefined {
    const held = this.#held.get(key);
    if (!held) return undefined;
    // The map keeps the order in which its keys came: the last is the one used last.
    this.#held.delete(key);
    this.#held.set(key, held);
    return held.value;
  }

  /** Also for a value that was changed in place: what it costs is counted anew. */
  set(key: string, value: V): void {
    this.delete(key);
    const cost = this.#costOf(value);
    this.#held.set(key, { value, cost });
    this.#cost += cost;
    for (const oldest of this.#held.keys()) {
      if (this.#cost <= this.#most || oldest === key) return;
      this.delete(oldest);
    }
  }

  delete(key: string): void {
    this.#cost -= this.#held.get(key)?.cost ?? 0;
    this.#held.delete(key);
  }
}
