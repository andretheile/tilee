// Runtime errors reported by browsers through the shell, kept in memory for `GET /api/check`.
// Errors are kept for 10 minutes, and dropped as soon as the widget's revision changes, so a
// widget that was just fixed reports clean at once.

import type { RuntimeError } from './shared/types.ts';

const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WIDGET = 20;
const MAX_PER_USER = 200;

interface Entry extends RuntimeError {
  /** Revision of index.html when the error was reported; null when unknown. */
  revision: string | null;
}

export class RuntimeErrorLog {
  readonly #byUser = new Map<string, Entry[]>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  add(
    user: string,
    report: { widget: string; message: string; stack?: string },
    revision: string | null = null,
  ): RuntimeError {
    const entry: Entry = {
      widget: report.widget,
      message: report.message,
      stack: report.stack ?? '',
      at: new Date(this.#now()).toISOString(),
      revision,
    };
    // A widget that throws in a loop would flood the log: repeats replace the older copy.
    let list = this.#prune(user).filter(
      (e) => !(e.widget === entry.widget && e.message === entry.message && e.stack === entry.stack),
    );
    list.push(entry);
    const forWidget = list.filter((e) => e.widget === entry.widget);
    if (forWidget.length > MAX_PER_WIDGET) {
      const drop = new Set(forWidget.slice(0, forWidget.length - MAX_PER_WIDGET));
      list = list.filter((e) => !drop.has(e));
    }
    if (list.length > MAX_PER_USER) list = list.slice(list.length - MAX_PER_USER);
    this.#byUser.set(user, list);
    return publicEntry(entry);
  }

  /** Forgets a widget's errors whose message starts with `prefix` (a query that works again). */
  dropPrefixed(user: string, widget: string, prefix: string): void {
    const list = (this.#byUser.get(user) ?? []).filter((e) => !(e.widget === widget && e.message.startsWith(prefix)));
    if (list.length) this.#byUser.set(user, list);
    else this.#byUser.delete(user);
  }

  /** Everything of a deleted account, in both its scopes (`user` and `user@published`). */
  forgetUser(user: string): void {
    for (const key of [...this.#byUser.keys()]) if (key === user || key.startsWith(`${user}@`)) this.#byUser.delete(key);
  }

  /** Forgets a widget's errors, for example because its index.html changed. */
  dropWidget(user: string, widget: string): void {
    const list = (this.#byUser.get(user) ?? []).filter((e) => e.widget !== widget);
    if (list.length) this.#byUser.set(user, list);
    else this.#byUser.delete(user);
  }

  /**
   * Errors from the last 10 minutes, oldest first. With `revisions` (the current revision of each
   * widget), errors reported against an older revision are dropped as well.
   */
  list(user: string, revisions?: Readonly<Record<string, string>>): RuntimeError[] {
    let list = this.#prune(user);
    if (revisions) {
      const current = list.filter((e) => e.revision === null || revisions[e.widget] === undefined || revisions[e.widget] === e.revision);
      if (current.length !== list.length) {
        list = current;
        if (list.length) this.#byUser.set(user, list);
        else this.#byUser.delete(user);
      }
    }
    return list.map(publicEntry);
  }

  #prune(user: string): Entry[] {
    const cutoff = this.#now() - WINDOW_MS;
    const list = (this.#byUser.get(user) ?? []).filter((e) => Date.parse(e.at) >= cutoff);
    if (list.length) this.#byUser.set(user, list);
    else this.#byUser.delete(user);
    return list;
  }
}

function publicEntry({ widget, message, stack, at }: Entry): RuntimeError {
  return { widget, message, stack, at };
}
