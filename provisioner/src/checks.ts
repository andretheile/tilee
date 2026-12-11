// What the provisioner accepts from the hub: a job and nothing else. Everything here is pure, so
// that every check can be tried alone.

/** A handle. JavaScript's `$` without the m flag is the end of the text, never a newline before it. */
export const HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** A workspace token. */
export const WORKSPACE_TOKEN_PATTERN = /^bw_[A-Za-z0-9_-]{43}$/;
/** The provisioner's own token. */
export const PROVISIONER_TOKEN_PATTERN = /^bp_[A-Za-z0-9_-]{43}$/;
/** A job's id. */
export const JOB_ID_PATTERN = /^pj_[A-Za-z0-9_-]{22}$/;
/** A machine's name (PROVISION_MACHINE): the form of a handle, so that it is safe in a label. */
export const MACHINE_PATTERN = HANDLE_PATTERN;

/**
 * The handles refused at sign-up, as hub/src/shared/types.ts has them (a test compares the two).
 * `local` is among them, and so is every handle shorter than 3 characters.
 */
export const RESERVED_HANDLES: readonly string[] = [
  'api', 'p', 's', 'w', 'a', 'assets', 'invite', 'reset', 'shared', 'lists', 'widget', 'settings', 'library', 'explore',
  'admin', 'login', 'logout', 'about', 'help', 'static', 'favicon.ico', 'robots.txt', 'local',
  'welcome', 'forgot', 'privacy',
  'hub', 'embed', 'provisioner', 'workspace', 'board', 'traefik',
  // The gallery's page.
  'gallery',
  // The page of open registration.
  'signup',
  // The help's German address (`help` is above).
  'hilfe',
  // The imprint's two addresses.
  'imprint', 'impressum',
  // The terms' two addresses.
  'terms', 'nutzungsbedingungen',
];

export function isReservedHandle(handle: string): boolean {
  return handle.length < 3 || RESERVED_HANDLES.includes(handle);
}

/** Why a handle is not one a job may name, or null when it may. */
function handleProblem(handle: unknown): string | null {
  if (typeof handle !== 'string') return 'the handle is not text';
  if (!HANDLE_PATTERN.test(handle)) return 'the handle is not 1 to 40 characters of a-z, 0-9, _ and -, beginning with a letter or digit';
  if (isReservedHandle(handle)) return 'the handle is reserved';
  return null;
}

/** `start` and `stop` are for workspaces that sleep. */
export type JobType = 'create' | 'remove' | 'start' | 'stop';
/** The jobs the day's limits count: starts and stops do not. */
export type DayJobType = 'create' | 'remove';
export type SleepJobType = 'start' | 'stop';
export const isSleepJob = (type: JobType): type is SleepJobType => type === 'start' || type === 'stop';

export interface Job {
  id: string;
  type: JobType;
  handle: string;
  /** For `create` only: the workspace token, which never leaves the provisioner's memory but to the script's standard input. */
  token?: string;
}

type JobCheck =
  | { ok: true; job: Job }
  /** `id` is the job's id when it has the right form, so that the refusal can be reported; null when it cannot be. */
  | { ok: false; id: string | null; reason: string };

const CREATE_FIELDS = ['handle', 'id', 'token', 'type'];
/** A remove, a start and a stop have exactly these. */
const REMOVE_FIELDS = ['handle', 'id', 'type'];

/**
 * A job, `{ "id", "type": "create" | "remove", "handle" }` and for `create` also `"token"`;
 * `start` and `stop`, with the fields of a remove, are taken only while `sleep` (PROVISION_SLEEP)
 * is on. Refused with `invalid_job`: any other field, a handle that does not match HANDLE_PATTERN
 * or is reserved, a token that is not `bw_` and 43 url-safe characters, an id that is not `pj_`
 * and 22, and every other type. The reason never repeats a value
 * of the job, so that it can be logged and sent back.
 */
export function checkJob(value: unknown, sleep = false): JobCheck {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, id: null, reason: 'the job is not an object' };
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' && JOB_ID_PATTERN.test(record.id) ? record.id : null;
  if (!id) return { ok: false, id: null, reason: 'the job\'s id is not pj_ and 22 url-safe characters' };
  const fail = (reason: string): JobCheck => ({ ok: false, id, reason });
  const type = record.type;
  // Start and stop are jobs only while sleeping is on (PROVISION_SLEEP).
  if ((type === 'start' || type === 'stop') && !sleep) return fail('start and stop jobs are taken only with PROVISION_SLEEP=on, for workspaces that sleep');
  if (type !== 'create' && type !== 'remove' && type !== 'start' && type !== 'stop') return fail('the job\'s type is not create or remove');
  // Own keys only; JSON.parse makes "__proto__" an own key, which then counts as another field.
  const keys = Object.keys(record).sort();
  const expected = type === 'create' ? CREATE_FIELDS : REMOVE_FIELDS;
  if (keys.length !== expected.length || keys.some((key, i) => key !== expected[i])) {
    return fail(type === 'create' ? 'a create job has exactly the fields id, type, handle and token' : `a ${type} job has exactly the fields id, type and handle`);
  }
  const problem = handleProblem(record.handle);
  if (problem) return fail(problem);
  const handle = record.handle as string;
  if (type === 'create') {
    const token = record.token;
    if (typeof token !== 'string' || !WORKSPACE_TOKEN_PATTERN.test(token)) return fail('the token is not bw_ and 43 url-safe characters');
    return { ok: true, job: { id, type, handle, token } };
  }
  return { ok: true, job: { id, type, handle } };
}

/** Text that looks like one of the system's tokens, replaced wherever text leaves the provisioner (its log, a message to the hub). */
const TOKEN_LIKE = /b[a-z]_[A-Za-z0-9_-]{16,}/g;

export function redact(text: string): string {
  return text.replace(TOKEN_LIKE, '[token]');
}
