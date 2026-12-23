// Work the hub does again and again by itself: its sweeps, its looks at what is due, its queues. Each
// is a `repeat`, so that what must hold for all of them is written here once:
//
// - A fault ends its round, not the hub. Nobody waits for what a timer started, so an error there would
//   end the whole process: the workers' queue is full for a moment, or `hub admin` holds the database.
//   It is a line in the log, and the next round comes at its time.
// - Never two rounds at once: when one takes longer than the time between two, the timer passes over it.
// - The timer alone keeps no process running, and after close() no round begins.
//
// A timer that lives as long as one stream or one request is not repeated work of this kind. A part whose
// next time follows from what the last round found sets that timer itself, and has its rounds from here.

export interface Repeated {
  /**
   * A round besides those of the timer, for whoever knows of something to do: one that begins after this
   * was asked, so that it finds what is there now. It begins at once (what `work` does before it first
   * waits is done when this returns), or follows the one that is going, once however many ask meanwhile.
   * Resolves when that round is over, also after a fault.
   */
  now(): Promise<void>;
  /** No round begins any more. One that is going goes on to its end by itself, and its faults are no longer said. */
  close(): void;
}

interface RepeatOptions {
  /** What the log calls the work: a fault is `<name>-failed: <its code or name>`. */
  name: string;
  /** The time from the start of one round to the next; the first comes after it. 0 starts no timer: only now() makes a round. */
  everyMs: number;
  work: () => unknown;
  log?: (line: string) => void;
}

export function repeat({ name, everyMs, work, log = (line) => console.error(line) }: RepeatOptions): Repeated {
  let going: Promise<void> | null = null;
  /** The round asked for while one is going. */
  let next: Promise<void> | null = null;
  let closed = false;
  const round = async (over: () => void): Promise<void> => {
    try {
      await work();
    } catch (error) {
      if (!closed) log(`${name}-failed: ${(error as NodeJS.ErrnoException | null)?.code ?? (error as Error | null)?.name ?? 'Error'}`);
    } finally {
      going = null;
      over();
    }
  };
  const now = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (going) {
      next ??= going.then(() => {
        next = null;
        return now();
      });
      return next;
    }
    // Known as going before it begins, so that work which asks for a round itself does not begin one inside this one.
    let over!: () => void;
    const begun = (going = new Promise<void>((resolve) => (over = resolve)));
    void round(over);
    return begun;
  };
  const timer = everyMs > 0 ? setInterval(() => going ?? void now(), everyMs) : null;
  timer?.unref();
  return {
    now,
    close() {
      closed = true;
      if (timer) clearInterval(timer);
    },
  };
}
