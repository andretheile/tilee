// How the runner treats each kind of request the hub sends over the trigger stream
// (shell/src/shared/triggers.ts has them as the hub sends them). Everything the runner has to decide about
// a kind stands in its one entry, in the table of the part that carries it out (runner.ts, `kinds`; notes.ts and
// tables-and-kept.ts have their own), so that a new kind cannot be answered twice, or keep a workspace
// awake, because one of several lists did not name it.

import type { TileFacts } from '@tilee/rules/taken';
import type { ShownScript } from '@tilee/rules/tile-script';
import type { Said } from './said.ts';

/** A trigger as the hub sends it. */
export type Trigger = { id: string; type: string } & Record<string, unknown>;

/** `messageSaid`: the code of the runner's sentence; none for text no code covers. */
export interface TriggerResult {
  ok: boolean;
  message: string;
  messageSaid?: Said;
  /** `library-take`, `library-update` and `script-write` only: the name the new widget got, or the one changed. */
  widget?: string;
  /** `library-update-check` only: the tile's facts as it is now. */
  tile?: TileFacts;
  /** `script-read` only: the tile's script as the page shows it. */
  script?: ShownScript;
}

export interface TriggerKind {
  /**
   * `result`: what `run` gives is posted as the trigger's result. `own`: carrying it out answers the hub on
   * a path of its own (or the hub waits for no answer), and what `run` gives goes to the log only.
   */
  answered: 'result' | 'own';
  /**
   * What it is to a workspace that said yes to `sleep`, or is about to.
   * `work`: the hub sends it only to a workspace it keeps awake, so that one that said yes takes up its
   * schedules again; and while it is carried out, the answer to `sleep` is no.
   * `setting`: sets something for later. The hub sends it to a connected runner whatever its state,
   * without waking it, so it ends no yes; but it is finished before the workspace sleeps.
   * `look`: only reads. It does neither, whoever asks.
   */
  counts: 'work' | 'setting' | 'look';
  /** `received` is when the trigger arrived. What it throws is a result that says no. */
  run(trigger: Trigger, received: number): TriggerResult | Promise<TriggerResult>;
}

export type TriggerKinds = Readonly<Record<string, TriggerKind>>;

const UNKNOWN: TriggerKind = { answered: 'result', counts: 'work', run: (trigger) => ({ ok: false, message: `unknown trigger type "${String(trigger.type)}"` }) };

/** What `kinds` has for the type a trigger names; one that it does not have (a newer hub's) is work that is refused. */
export function kindOf(kinds: TriggerKinds, type: unknown): TriggerKind {
  return typeof type === 'string' && Object.hasOwn(kinds, type) ? kinds[type]! : UNKNOWN;
}
