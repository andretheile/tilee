// The clock of the trial: every reading of the time in this process, whatever part of the hub asks. Its
// timers go by the real time. Loaded before the hub is.

const RealDate = Date;
/** Where it stands, or null while it goes. */
let at: number | null = null;
/** How far it is from the real time while it goes. */
let by = 0;

const now = (): number => at ?? RealDate.now() + by;

globalThis.Date = class extends RealDate {
  constructor(...given: unknown[]) {
    super(...((given.length === 0 ? [now()] : given) as [number]));
  }
  static override now(): number {
    return now();
  }
} as DateConstructor;

/** Sets the clock, or moves it on. The time it has then. */
export function moveClock(change: { at: number | null } | { by: number }): number {
  if ('at' in change) {
    at = change.at;
    by = 0;
  } else if (at !== null) at += change.by;
  else by += change.by;
  return now();
}

export const asleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
