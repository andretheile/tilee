// A clock for tests of agents' time limits that only moves when the test moves it: the wall clock and the
// monotonic clock together (time passes), or the wall clock alone (someone set it, a suspended host
// woke up, NTP stepped it). Timers run on the monotonic clock, as Node's do.

import type { Clock } from '../src/access.ts';

interface Timer {
  id: number;
  at: number;
  fn: () => void;
}

export class ManualClock implements Clock {
  private wall: number;
  private mono = 1_000_000;
  private timers: Timer[] = [];
  private nextId = 1;

  constructor(start = Date.now()) {
    this.wall = start;
  }

  now(): number {
    return this.wall;
  }

  monotonic(): number {
    return this.mono;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const timer = { id: this.nextId++, at: this.mono + Math.max(0, ms), fn };
    this.timers.push(timer);
    return timer.id;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== handle);
  }

  /** Time passes: both clocks move, and every timer that falls due on the way runs, in order. */
  advance(ms: number): void {
    const target = this.mono + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.wall += due.at - this.mono;
      this.mono = due.at;
      this.timers = this.timers.filter((t) => t !== due);
      due.fn();
    }
    this.wall += target - this.mono;
    this.mono = target;
  }

  /** Only the wall clock moves (forward or back); no timer runs. */
  jumpWall(ms: number): void {
    this.wall += ms;
  }

  /** The timers that are waiting, for tests that check that nothing is left armed. */
  get pending(): number {
    return this.timers.length;
  }
}

export const HOUR = 3_600_000;
export const MINUTE = 60_000;
