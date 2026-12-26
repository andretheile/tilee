// The rule behind useAction (action.ts), without React and the page's sentences, so that a test can ask it.

/** What the presses on a part of the page do now, for its buttons and the line under them. */
export interface Action {
  /** The key of what runs, of the one pressed last where several do; null when nothing does. */
  busy: string | null;
  /** Why the last one did not work, in the page's language as it is now; null when it did, and after `clear`. */
  error: string | null;
  /** Takes the error away, for a part that goes on to something else. */
  clear: () => void;
  /**
   * Does `action`, and resolves to whether it worked; it never rejects. `error` goes at once and `busy` is
   * `key` until the action is over. While it runs the same key does nothing (false): one press is one press.
   */
  run: (action: () => unknown, key?: string) => Promise<boolean>;
}

/** What useAction keeps: `error` as it came, which may be anything that was thrown. */
export interface Pressed {
  busy: string | null;
  failed: { error: unknown } | null;
}

/** `run` of an Action; `show` takes each next state. */
export function presses(show: (next: (now: Pressed) => Pressed) => void): Action['run'] {
  let running: string[] = [];
  return async (action, key = 'run') => {
    if (running.includes(key)) return false;
    running = [...running, key];
    show(() => ({ busy: key, failed: null }));
    let failed: Pressed['failed'] = null;
    try {
      await action();
    } catch (error) {
      failed = { error };
    }
    running = running.filter((other) => other !== key);
    const busy = running.at(-1) ?? null;
    show((now) => ({ busy, failed: failed ?? now.failed }));
    return failed === null;
  };
}
