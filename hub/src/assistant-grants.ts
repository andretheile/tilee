// Tables an assistant's run may write, as the hub keeps them.
//
// The builder asks (`bin/board db assistant-may <table> <rights>`): the hub asks the workspace what
// that table is (its identity, its columns, what reaches further from it) and keeps the question with
// what it was told. Only the person answers, on the page, and their yes names what they were shown:
// the rights and the table's identity; when the question changed meanwhile, the yes is refused. What
// the person allowed is bound to that identity, never to the name alone.
//
// The hub is the only keeper of what is allowed, in the account's records. Its list has a version that goes up with every change
// (an answer of the person's, a right taken back, a table that is no longer the one allowed), and it is
// sent to the runner at every connection, the empty list too, and after every change. The runner
// applies it and reports what holds, table by table, with the version it applied: until the reported
// version is the current one, the page says that the workspace has not confirmed the change yet. A
// table the workspace reports as another one now (dropped and made again, or another renamed into its
// place) becomes the person's question again, with what the workspace says it is now.

import { createHash } from 'node:crypto';
import type { Kind, Records } from './account-records.ts';
import { ASSISTANT_DB_PRIVILEGES, type AssistantDbGrant, type AssistantDbPrivilege, type AssistantGrantsResponse, type AssistantTableFacts } from './shared/types.ts';

export const ASSISTANT_TABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const MAX_ASSISTANT_GRANTS_PER_USER = 200;

/** A table as the workspace described it: its identity, and the digest of its columns (AssistantTableFacts). */
type Described = AssistantTableFacts & { oid: number };
type Known = Described & { shape: string };

/** A table that the person was asked about: what of it they allowed, the question that waits for them, or both. */
export interface TableRecord {
  table: string;
  /** What they allowed, and what the table was then. */
  allowed: { privileges: AssistantDbPrivilege[]; facts: Known } | null;
  question: { privileges: AssistantDbPrivilege[]; facts: Described; at: string } | null;
  /** Where the question is about another table under the name of one they had allowed: what that was. */
  before: AssistantTableFacts | null;
  decidedAt: string | null;
  /** Whether what they allowed holds, as reported for the list as it is; null before that. */
  held: { held: boolean; reason: string | null; detail: string | null } | null;
}

export const TABLE: Kind<TableRecord> = { name: 'assistant-table', id: (table) => table.table };
/** The list's version, and the last one the workspace confirmed; no record before anything was allowed. */
export const TABLES_LIST: Kind<{ version: number; confirmed: number; confirmedAt: string | null }> = { name: 'assistant-tables', id: () => '' };

/** One table as the runner reports it after applying the list. */
export interface HeldReport {
  table: string;
  oid: number;
  held: boolean;
  reason?: string;
  detail?: string;
  now?: AssistantTableFacts;
}

/** What goes to the runner: the tables the person allowed, by name, identity and columns. */
interface AllowedTable {
  table: string;
  oid: number;
  privileges: AssistantDbPrivilege[];
  shape: string;
}

/**
 * The digest of a question as the page shows it: the rights asked for and everything the workspace said
 * of the table (identity, kind, columns with their types, rules, tables below it, other tables' keys). A
 * yes carries it back; another digest is another question.
 */
function questionDigest(wants: readonly AssistantDbPrivilege[], f: AssistantTableFacts): string {
  const shown = {
    rights: [...wants],
    table: f.table,
    oid: f.oid ?? null,
    kind: f.kind ?? null,
    columns: (f.columns ?? []).map((c) => [c.name, c.type]),
    rules: f.rules ?? 0,
    children: f.children ?? [],
    cascades: (f.cascades ?? []).map((k) => [k.from, k.on, k.action]),
    shape: f.shape ?? null,
  };
  return createHash('sha256').update(JSON.stringify(shown)).digest('hex');
}

const inOrder = (privileges: readonly AssistantDbPrivilege[]) => ASSISTANT_DB_PRIVILEGES.filter((p) => privileges.includes(p));

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

const isKnown = (facts: Described): facts is Known => typeof facts.shape === 'string';

function toGrant({ table, allowed, question, before, decidedAt, held }: TableRecord): AssistantDbGrant {
  return {
    table,
    privileges: allowed?.privileges ?? [],
    oid: allowed?.facts.oid ?? null,
    wants: question?.privileges ?? null,
    wantsOid: question?.facts.oid ?? null,
    facts: question?.facts ?? null,
    wantsDigest: question && questionDigest(question.privileges, question.facts),
    previousFacts: before,
    requestedAt: question?.at ?? null,
    decidedAt,
    held: held?.held ?? null,
    reason: held?.reason ?? null,
    detail: held?.detail ?? null,
  };
}

const tables = (own: Records) => own.all(TABLE).toSorted((a, b) => (a.table < b.table ? -1 : 1));

export function tableGrant(own: Records, table: string): AssistantDbGrant | null {
  const kept = own.get(TABLE, table);
  return kept ? toGrant(kept) : null;
}

export function listVersions(own: Records): { version: number; confirmed: number; confirmedAt: string | null } {
  return own.get(TABLES_LIST, '') ?? { version: 0, confirmed: -1, confirmedAt: null };
}

/** Whether the account ever had a list (something allowed, or taken back): until then nothing can hold anywhere. */
export const hasList = (own: Records): boolean => own.get(TABLES_LIST, '') !== undefined;

export const tableGrants = (own: Records): AssistantGrantsResponse => ({ grants: tables(own).map(toGrant), ...listVersions(own) });

/** The tables with a question that waits for the person, and when it was asked. */
export const askedTables = (own: Records): { table: string; at: string }[] => tables(own).flatMap(({ table, question }) => (question ? [{ table, at: question.at }] : []));

/** What is sent to the runner: the tables the person allowed, by name and identity, with the list's version. */
export function allowedTables(own: Records): { version: number; grants: AllowedTable[] } {
  const grants = tables(own).flatMap(({ table, allowed }) => (allowed ? [{ table, oid: allowed.facts.oid, privileges: allowed.privileges, shape: allowed.facts.shape }] : []));
  return { version: listVersions(own).version, grants };
}

/** The list changed: a new version, which the workspace has not confirmed yet; what held is not known for it. */
function listChanged(own: Records): void {
  const { version, ...confirmed } = listVersions(own);
  own.put(TABLES_LIST, { version: version + 1, ...confirmed });
  for (const table of own.all(TABLE)) if (table.held) own.put(TABLE, { ...table, held: null });
}

/**
 * The builder asks for `privileges` on `table`, which the workspace says is `facts` (it exists, with
 * that identity). Nothing is allowed by it; the person is asked. Already allowed as asked: nothing
 * changes, and the answer says so.
 */
export function askForTable(
  own: Records,
  table: string,
  privileges: readonly AssistantDbPrivilege[],
  facts: Described,
  now: number,
): { ok: true; grant: AssistantDbGrant; alreadyAllowed: boolean } | { ok: false; code: 'unavailable' | 'too_many_grants'; message: string } {
  if (!isKnown(facts)) return { ok: false, code: 'unavailable', message: 'the workspace did not say what the table\'s columns are; its runner needs an update' };
  const existing = own.get(TABLE, table);
  if (!existing && own.all(TABLE).length >= MAX_ASSISTANT_GRANTS_PER_USER) return { ok: false, code: 'too_many_grants', message: `at most ${MAX_ASSISTANT_GRANTS_PER_USER} tables per account` };
  const asked = inOrder(privileges);
  const { allowed = null, before = null, decidedAt = null, held = null } = existing ?? {};
  const alreadyAllowed = allowed !== null && allowed.facts.oid === facts.oid && allowed.facts.shape === facts.shape && same(allowed.privileges, asked);
  const kept: TableRecord = { table, allowed, before, decidedAt, held, question: alreadyAllowed ? null : { privileges: asked, facts, at: new Date(now).toISOString() } };
  own.put(TABLE, kept);
  return { ok: true, grant: toGrant(kept), alreadyAllowed };
}

/**
 * The person's yes, to exactly what they were shown: the rights and the table's identity.
 * When the question changed meanwhile, nothing is allowed and the answer is the question as it is now.
 */
export function allowTable(
  own: Records,
  table: string,
  shown: { privileges: readonly AssistantDbPrivilege[]; oid: number; digest: string },
  now: number,
): { ok: true } | { ok: false; code: 'no_question' | 'question_changed'; grant: AssistantDbGrant | null } {
  const existing = own.get(TABLE, table);
  if (!existing?.question || !isKnown(existing.question.facts)) return { ok: false, code: 'no_question', grant: existing ? toGrant(existing) : null };
  const { privileges, facts } = existing.question;
  if (!same(inOrder(shown.privileges), privileges) || shown.oid !== facts.oid || shown.digest !== questionDigest(privileges, facts)) {
    return { ok: false, code: 'question_changed', grant: toGrant(existing) };
  }
  own.put(TABLE, { table, allowed: { privileges, facts }, question: null, before: null, decidedAt: new Date(now).toISOString(), held: null });
  listChanged(own);
  return { ok: true };
}

/** The person's no to a question; what was allowed before stays. */
export function declineTable(own: Records, table: string): { changed: boolean; remaining: AssistantDbGrant | null } {
  const existing = own.get(TABLE, table);
  if (!existing?.question) return { changed: false, remaining: existing ? toGrant(existing) : null };
  if (existing.allowed) own.put(TABLE, { ...existing, question: null });
  else own.delete(TABLE, table);
  return { changed: true, remaining: tableGrant(own, table) };
}

/** The person takes back every right on `table` (and the question with it). */
export function takeTableBack(own: Records, table: string): boolean {
  if (!own.delete(TABLE, table)) return false;
  listChanged(own);
  return true;
}

/**
 * The runner's report of what holds for `version` of the list. A report for another version is
 * old (or early) and changes nothing. A table the workspace says is another one now becomes the
 * person's question again, with what it is now: the list changes, and `resend` says so.
 */
export function keepHeld(own: Records, version: number, results: readonly HeldReport[], now: number): { taken: boolean; resend: boolean } {
  const list = listVersions(own);
  if (version !== list.version) return { taken: false, resend: false };
  const at = new Date(now).toISOString();
  let resend = false;
  for (const { table, oid, held, reason, detail, now: is } of results) {
    const kept = own.get(TABLE, table);
    if (!kept?.allowed || kept.allowed.facts.oid !== oid) continue;
    if (!held && reason === 'changed' && is?.exists && is.oid !== undefined) {
      own.put(TABLE, { ...kept, allowed: null, before: kept.allowed.facts, question: { privileges: kept.allowed.privileges, facts: { ...is, oid: is.oid }, at } });
      resend = true;
    } else {
      own.put(TABLE, { ...kept, held: { held, reason: held ? null : (reason ?? 'failed'), detail: held ? null : (detail ?? null) } });
    }
  }
  if (hasList(own)) own.put(TABLES_LIST, { version, confirmed: version, confirmedAt: at });
  if (resend) listChanged(own);
  return { taken: true, resend };
}
