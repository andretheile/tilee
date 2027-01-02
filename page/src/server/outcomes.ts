// How something ended that a workspace was asked to do. The hub takes such a request with the id of a trigger, and the
// stream brings its outcome, at times before the answer with that id is here.

import type { AgentName, Said } from '../shared/index.ts';
import { hear } from './stream.ts';

/** What a workspace can be asked for; crates/runner/src/triggers.rs says what goes along with each. */
type TriggerType =
  | 'restore' | 'refresh' | 'sync' | 'sleep' | 'logout' | 'program-install' | 'program-remove' | 'login-start' | 'login-code' | 'login-cancel' | 'agent-run'
  | 'run-cancel' | 'board-edit' | 'access-set' | 'pause' | 'resume' | 'agent-check' | 'secret-set' | 'secret-delete'
  | 'mail-set' | 'mail-test' | 'mail-delete' | 'connect-start' | 'connect-code' | 'connect-cancel' | 'library-take'
  | 'memory-tile' | 'script-write' | 'script-read' | 'library-update-check' | 'library-update-page'
  | 'library-update-merge' | 'library-update' | 'playbook-set' | 'kept-verify' | 'tiles';

/**
 * How a trigger ended: answered by the runner, or failed after 60 seconds without an answer. It
 * names what the trigger was about by id only; nothing a trigger carried (a code, a prompt) is
 * ever part of it.
 */
export interface TriggerOutcome {
  id: string;
  type: TriggerType;
  ok: boolean;
  message: string;
  /** The code of `message`, when it has one. */
  messageSaid?: Said;
  widget?: string;
  sha?: string;
  agent?: AgentName;
  login?: string;
  /** board-edit: the layout, the theme, the page's arrangement, a tile that was removed, or a look of the person's own, by its name in `look`. */
  edit?: 'layout' | 'theme' | 'page' | 'remove' | 'look';
  look?: string;
  /** secret-set and secret-delete: the secret's name, never its value. */
  name?: string;
  /** connect-code: the connection it was for. */
  connect?: string;
  /**
   * library-take: the entry or starter taken; `widget` is then the
   * name the runner chose for the copy, once it answered.
   */
  entry?: string;
  /** A trigger a connector answered: the connector's id. */
  connector?: string;
}

/** The hub gives up a trigger by itself a while before this. */
const WAIT_MS = 75_000;
/** So many outcomes that nobody asked for are kept, the newest. */
const KEPT = 100;

const waiting = new Map<string, (outcome: TriggerOutcome) => void>();
const early = new Map<string, TriggerOutcome>();

hear<TriggerOutcome>('trigger', (outcome) => {
  const waits = waiting.get(outcome.id);
  if (waits) return waits(outcome);
  early.set(outcome.id, outcome);
  if (early.size > KEPT) early.delete(early.keys().next().value!);
});

/** The outcome that is here already, given once; null while there is none. */
export function outcomeThere(trigger: string): TriggerOutcome | null {
  const outcome = early.get(trigger) ?? null;
  early.delete(trigger);
  return outcome;
}

/** The outcome once it is here; null when none came in `ms`. */
export function outcomeOf(trigger: string, ms = WAIT_MS): Promise<TriggerOutcome | null> {
  return new Promise((resolve) => {
    const there = outcomeThere(trigger);
    if (there) return resolve(there);
    const end = (outcome: TriggerOutcome | null) => {
      window.clearTimeout(timer);
      waiting.delete(trigger);
      resolve(outcome);
    };
    const timer = window.setTimeout(end, ms, null);
    waiting.set(trigger, end);
  });
}
