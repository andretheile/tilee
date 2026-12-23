// Questions to a workspace's runner that it answers on a path of its own, not with a trigger's result:
// the hub sends one with an id, waits a while for the answer with that id, and keeps neither.

import { randomUUID } from 'node:crypto';

/** Questions to the runner that it answers on a path of its own; what it answered, or why there is nothing. */
export class RunnerAnswers {
  readonly #pending = new Map<string, { user: string; resolve: (answer: unknown) => void }>();

  ask(user: string, send: (id: string) => boolean, ms: number): Promise<unknown | 'offline' | 'timeout'> {
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve('timeout');
      }, ms);
      timer.unref?.();
      this.#pending.set(id, {
        user,
        resolve: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
      });
      if (!send(id)) {
        clearTimeout(timer);
        this.#pending.delete(id);
        resolve('offline');
      }
    });
  }

  answer(user: string, id: string, body: unknown): boolean {
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user) return false;
    this.#pending.delete(id);
    pending.resolve(body);
    return true;
  }
}
