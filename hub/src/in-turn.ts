// Work of one kind for one account (or whatever the key names) that must not overlap: each piece begins
// when the one asked for before it has ended, whether that went well or not. For what reads something,
// waits, and writes what follows from it.

export class InTurn {
  readonly #last = new Map<string, Promise<unknown>>();

  /** Runs `fn` after every earlier piece of work of `key`, and answers as it does. */
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.#last.get(key) ?? Promise.resolve()).then(fn);
    const ended = next.then(
      () => {},
      () => {},
    );
    this.#last.set(key, ended);
    void ended.then(() => {
      if (this.#last.get(key) === ended) this.#last.delete(key);
    });
    return next;
  }
}
