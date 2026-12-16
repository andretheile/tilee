// The runner's events of a run, read and checked: `POST
// /api/workspace/runs/:run/events` carries up to 1,000 of them in 2 MB. Reading and checking that
// many takes the main loop tens of milliseconds, so a large body is checked in a worker
// (worker.ts), a small one on the main loop, by the same function and with the
// same answers. What it gives is what ChatHub.events takes: every event as the hub keeps it, an
// activity's line already cleaned and cut.

import { z } from 'zod';
import { ACTIVITY_MAX, REVERTED_MAX, REVERTED_PATH_MAX, RUN_FOLDERS_MAX, RUN_INTERNET_NOTE_MAX, type RunEvent } from './chat.ts';
import { MODEL_NAME_MAX } from '@tilee/rules/model-names';
import { INTERNET_LEVELS, saidOf, WIDGET_NAME_PATTERN } from './shared/types.ts';

const SHA = /^[0-9a-f]{4,64}$/;
// `unavailable`: the runner did not start a run of an agent that is paused or whose time is up.
const ERROR_KINDS = ['auth', 'rate_limit', 'timeout', 'cancelled', 'crash', 'unavailable'] as const;
/** Run events of one delivery; the runner sends at most every 300 ms. */
const EVENTS_MAX = 1000;
/** The largest body of events the path takes. */
export const EVENTS_BODY_MAX = 2 * 1024 * 1024;
/**
 * A body up to this size is checked on the main loop: at most a millisecond or two there, as measured,
 * and a run's few events of every 300 ms
 * do not wait behind the workers' other work. A larger one is checked in a worker.
 */
export const EVENTS_INLINE_BYTES = 16 * 1024;

/** A code of a sentence, checked; anything else is left out. */
const saidField = z
  .unknown()
  .optional()
  .transform((v) => saidOf(v));

/** A list of folder names a builder run changed, of `widgets/` or `offers/`, or the tiles whose playbook it changed; at most RUN_FOLDERS_MAX. */
const folderNames = (top: string) =>
  z
    .array(z.string().regex(WIDGET_NAME_PATTERN, { error: `${top} holds widget names` }), { error: `${top} must be a list of widget names` })
    .max(RUN_FOLDERS_MAX, { error: `${top} has at most ${RUN_FOLDERS_MAX} names` })
    .optional();

const runEventsSchema = z.object({
  events: z
    .array(
      z.discriminatedUnion(
        'type',
        [
          // The run has started, with what it was given of the internet.
          z.object({
            type: z.literal('start'),
            internet: z
              .strictObject(
                {
                  asked: z.enum(INTERNET_LEVELS, { error: 'internet.asked is a level: off, search, sites or open' }),
                  given: z.enum(INTERNET_LEVELS, { error: 'internet.given is a level: off, search, sites or open' }),
                  note: z.string({ error: 'internet.note is a short text' }).max(RUN_INTERNET_NOTE_MAX * 4, { error: `internet.note has at most ${RUN_INTERNET_NOTE_MAX} characters` }).optional(),
                },
                { error: 'internet is { "asked", "given", "note" }' },
              )
              .optional(),
            // The codes of the runner's sentences; one that is not a code is left out.
            noteSaid: saidField,
          }),
          z.object({ type: z.literal('text'), text: z.string({ error: 'text must be a string' }) }),
          z.object({ type: z.literal('activity'), label: z.string({ error: 'label must be a string' }), labelSaid: saidField }),
          z.object({
            type: z.literal('end'),
            ok: z.boolean({ error: 'ok must be true or false' }),
            text: z.string().optional().default(''),
            error: z
              .object({
                kind: z.enum(ERROR_KINDS, { error: `error.kind is one of ${ERROR_KINDS.join(', ')}` }),
                message: z.string().optional().default(''),
                messageSaid: saidField,
              })
              .nullable()
              .optional()
              .default(null),
            commit: z.string().regex(SHA, { error: 'commit must be a commit sha' }).nullable().optional().default(null),
            // Assistant runs: what the runner put back.
            reverted: z
              .array(z.string().min(1).max(REVERTED_PATH_MAX, { error: `a reverted path has at most ${REVERTED_PATH_MAX} characters` }), {
                error: 'reverted must be a list of paths',
              })
              .max(REVERTED_MAX, { error: `reverted has at most ${REVERTED_MAX} paths` })
              .optional()
              .transform((paths) => (paths ?? []).map((p) => p.replace(/[\u0000-\u001f\u007f]+/g, ' '))),
            // Where the new files of an assistant run went, `.board/stray-<run>[-n]`.
            stray: z
              .string({ error: 'stray is the folder the new files went to' })
              .regex(/^(?:\.board\/)?stray-[A-Za-z0-9_-]{1,100}\/?$/, { error: 'stray is a folder .board/stray-<run id>' })
              .optional()
              .transform((folder) => (folder ? `.board/${folder.replace(/^\.board\//, '').replace(/\/$/, '')}` : undefined)),
            // Builder runs: the widgets and the prepared copies whose folders the run's commits changed, and the tiles whose playbook they changed.
            widgets: folderNames('widgets'),
            offers: folderNames('offers'),
            playbooks: folderNames('playbooks'),
            // The model that answered, and a thinking level the CLI refused.
            model: z
              .string({ error: 'model must be a string' })
              .max(100, { error: 'model has at most 100 characters' })
              .optional()
              .transform((m) => {
                const text = m?.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
                return text ? text : undefined;
              }),
            effortIgnored: z.literal(true, { error: 'effortIgnored is true or left out' }).optional(),
            // The name the run was started with in place of the setting's model (checked against the setting by the chat).
            modelAs: z.string({ error: 'modelAs must be a string' }).max(MODEL_NAME_MAX, { error: `modelAs has at most ${MODEL_NAME_MAX} characters` }).optional(),
          }),
        ],
        { error: 'an event has the type "start", "text", "activity" or "end"' },
      ),
    )
    .max(EVENTS_MAX, { error: `at most ${EVENTS_MAX} events at once` }),
});

/** What the check gives: the events, or the route's refusal. */
export type RunEventsCheck = { ok: true; events: RunEvent[] } | { ok: false; status: 400; code: string; message: string };

/**
 * An activity's line as the page shows it: whitespace folded, cut to its first ACTIVITY_MAX
 * characters. Twice as many code units hold them, so a long line is not taken apart whole
 * (1,000 lines of 2 KB would hold the main loop for 90 ms). Its code only
 * with the whole line: one that was cut is shown as it came.
 */
function activityOf(label: string, labelSaid: ReturnType<typeof saidOf>): RunEvent {
  const clean = label.replace(/\s+/g, ' ').trim();
  const line = [...clean.slice(0, 2 * ACTIVITY_MAX)].slice(0, ACTIVITY_MAX).join('');
  return { type: 'activity', label: line, ...(line === label && labelSaid ? { labelSaid } : {}) };
}

/** Reads a body of run events (UTF-8 JSON, as Request.json() reads it) and checks it. */
export function checkRunEvents(body: Uint8Array): RunEventsCheck {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { ok: false, status: 400, code: 'invalid_json', message: 'the body must be JSON' };
  }
  const parsed = runEventsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.map(String).join('.')}: ` : '';
    return { ok: false, status: 400, code: 'invalid_body', message: `${where}${issue?.message ?? 'invalid body'}` };
  }
  const events = parsed.data.events.map((event): RunEvent => (event.type === 'activity' ? activityOf(event.label, event.labelSaid) : (event as RunEvent)));
  return { ok: true, events };
}
