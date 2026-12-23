// A workspace as one archive: the hub's part of it, `hub.json`, the
// account's rows that belong to its workspace's content. Written by `hub admin export-account`,
// checked and taken by `hub admin import-account`; scripts/export-workspace and
// scripts/import-workspace call them.
//
// What is in it: the account's time zone and language; its stored widget data and the Now zone;
// its routines; the rules it watches (what must fit, without what their checks found); the chat and its tile chats (with the agents' sessions only when the logins travel
// too, and never a tile chat's Telegram topic, which belongs to a pairing); the person's words on how
// each assistant should be (what an assistant noted is in the workspace's own files); the names of
// its secrets (never a value: the hub has none); its lists, shares, page and the hosts it allows
// embeds from; its agents' settings and time limits; its push addresses and public links, with their
// tokens only in an archive that is encrypted.
//
// What is never in it: a workspace token, a session, a password or its hash, a passkey, a sign-in
// through an identity provider (account_identities), a reset, an invitation, a run token, the
// mailbox (the workspace's export leaves its sign-in out, so the server's name alone would be
// untrue), a mail address, a channel's pairing, a provisioner's job, a question to the people of a
// tile and its answers (asks.ts), anything of another account (members of a list are handles, as the
// account's own list holds them).
//
// An import treats hub.json as hostile: every field is held to what the hub itself accepts (the
// routines' own API schemas, the chat's own readers, the data limit), and it is written only for the
// target account, in one transaction, with fresh ids where an id is global. What the archive brings
// depends on where it comes from: from this very server and
// the same account (a restore), everything comes back as it was; from another server, or into
// another account, nothing that names other people or opens the account to others comes along:
// list members, shares with one person or with everyone on the server, the page being on, public links, push
// addresses, hosts for embeds, rules that read a tile of somebody else, routines' approvals and the
// internet levels are left out or come back switched off, and the import names each of them.

import { TILE_ADDRESS_MAX } from '@tilee/rules/addresses';
import { fitRuleOf, fitTiles, type FitRule } from '@tilee/rules/fits';
import { ASCII_CONTROL, codePoints } from '@tilee/rules/text';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ANSWER_MAX, attachmentsOf, MESSAGES_KEPT, saidsOf, suggestionOf, suggestionsOf, withoutContents } from './chat.ts';
import { cleanTileChatTitle, removedTopicName } from './tile-chats.ts';
import { USER_ID_PATTERN } from './config.ts';
import { ModelSettings } from './models.ts';
import { EMBED_HOST_PATTERN, EMBED_HOSTS_MAX, PAGE_ABOUT_MAX } from './pages.ts';
import { routineSchemas } from './routines-api.ts';
import { normalizeSchedule, ROUTINES_MAX } from './routines.ts';
import { WISHES_MAX, wishText } from './notes-api.ts';
import { hashSecret, randomSecret } from './secrets.ts';
import { LIST_MAX_MEMBERS, LIST_NAME_MAX, LISTS_PER_USER, PERSONS_PER_TILE, PUBLIC_TOKEN_PATTERN, SHARE_LOG_MAX } from './sharing.ts';
import {
  AGENT_CHOSEN_BY,
  AGENT_NAMES,
  CHANNEL_NAMES,
  GIVEN_FILE_ID_PATTERN,
  GONE_AGENT_LABELS,
  CONVERSATIONS,
  FIT_RULES_MAX,
  TILE_CHAT_TITLE_MAX,
  TILE_CHATS_MAX,
  tileOfConversation,
  INTERNET_LEVELS,
  isAgentName,
  isChannelName,
  isConversation,
  isInternetLevel,
  isLanguage,
  STAY_SIGNED_IN,
  WIDGET_NAME_PATTERN,
  WISH_MAX,
  type AgentChosenBy,
  type RoutineSchedule,
} from './shared/types.ts';
import { MAX_DATA_BYTES } from './http.ts';
import { rowBytes, type DataStore } from './store.ts';
import { UPLOADS_PER_MESSAGE, validPreview } from './uploads.ts';
import { archiveMacValid, serverId, SERVER_ID_PATTERN } from './workspace-hold.ts';

const HUB_ARCHIVE_VERSION = 1;

/** The Now zone's entries, at most (the hub writes far less). */
const NOW_ZONE_MAX_BYTES = 1024 * 1024;
/** A stored JSON column the product writes itself and bounds by its shape (a routine's last run, its recent runs). */
const JSON_COLUMN_MAX = 64 * 1024;
/** A message's files as stored: at most UPLOADS_PER_MESSAGE, each with its preview of 64 KB. */
const ATTACHMENTS_MAX = UPLOADS_PER_MESSAGE * (64 * 1024 + 4096);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

function isValidTimeZone(tz: string): boolean {
  if (tz.length === 0 || tz.length > 100 || ASCII_CONTROL.test(tz)) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const iso = z.string().regex(ISO_TIME, 'not a time as the hub writes one');
const widgetName = z.string().regex(WIDGET_NAME_PATTERN, 'not a widget name');
const handle = z.string().regex(USER_ID_PATTERN, 'not a handle');
const bytesAtMost = (max: number) => z.string().refine((s) => Buffer.byteLength(s, 'utf8') <= max, `longer than ${max} bytes`);
const jsonText = (max: number) =>
  bytesAtMost(max).refine((s) => {
    try {
      JSON.parse(s);
      return true;
    } catch {
      return false;
    }
  }, 'not JSON');
/** A JSON column that must be what `schema` accepts; the parsed value comes out. */
const jsonOf = <T extends z.ZodType>(schema: T, max: number) =>
  bytesAtMost(max)
    .transform((s, ctx) => {
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'not JSON' });
        return z.NEVER;
      }
    })
    .pipe(schema);

const widgetDataSchema = z.strictObject({
  widget: widgetName,
  json: jsonText(MAX_DATA_BYTES),
  updatedAt: iso,
  bySelf: z.boolean(),
  goneSince: iso.nullable(),
});

const routineSchema = z.strictObject({
  id: z.string().min(1).max(64),
  title: routineSchemas.title,
  prompt: routineSchemas.prompt,
  schedule: jsonOf(routineSchemas.schedule, 1024),
  enabled: z.boolean(),
  quiet: z.boolean(),
  nextRun: iso.nullable(),
  lastRun: jsonText(JSON_COLUMN_MAX).nullable(),
  createdAt: iso,
  widget: widgetName.nullable(),
  writes: jsonOf(routineSchemas.widgetNames, 8192),
  wantsWrites: jsonOf(routineSchemas.widgetNames, 8192),
  orphaned: z.boolean(),
  approved: z.boolean(),
  allowed: jsonText(JSON_COLUMN_MAX).nullable(),
  internet: z.enum(INTERNET_LEVELS).nullable(),
  onEvent: z.boolean(),
  wantsOnEvent: z.boolean(),
  maxEventRuns: routineSchemas.maxEventRuns,
  recentRuns: jsonOf(z.array(z.unknown()).max(100), JSON_COLUMN_MAX),
  tell: jsonOf(routineSchemas.channels, 1024),
  wantsTell: jsonOf(routineSchemas.channels, 1024),
  // Only the one that goes through the notes has it: without it, that routine's runs could change them.
  tidies: z.literal(true).optional(),
});

// A rule the account watches (fits.ts), held to the form the API takes; `tiles` names each tile it reads, once.
const fitRuleSchema = z
  .strictObject({
    rule: z.unknown().transform((value, issue): FitRule => {
      const checked = fitRuleOf(value);
      if ('rule' in checked) return checked.rule;
      issue.addIssue({ code: 'custom', message: checked.error });
      return z.NEVER;
    }),
    tiles: z.array(
      z.strictObject({
        tile: z.string().max(TILE_ADDRESS_MAX),
        title: z.string().max(400).refine((s) => !ASCII_CONTROL.test(s), 'not a title'),
        owner: z.string().max(400).refine((s) => !ASCII_CONTROL.test(s), 'not a name').optional(),
        version: z.number().int().min(1).max(1_000_000),
      }),
    ),
    enabled: z.boolean(),
    createdAt: iso,
  })
  .refine((r) => r.rule !== undefined && JSON.stringify(fitTiles(r.rule)) === JSON.stringify(r.tiles.map((t) => t.tile)), 'names other tiles than its rule reads');

// A message as stored: its text is any text the chat took (control characters included: an escape
// code pasted from a terminal is text); its other columns are read on import by the chat's own
// readers, which keep only what is well-formed, as they do when the hub shows a message.
const conversationSchema = z.string().refine(isConversation, 'not a conversation');

const chatMessageSchema = z.strictObject({
  role: z.enum(['user', 'agent', 'notice']),
  text: z.string().refine((s) => codePoints(s) <= ANSWER_MAX, `longer than ${ANSWER_MAX} characters`),
  at: iso,
  notice: z.string().max(120).nullable(),
  conversation: conversationSchema,
  routineId: z.string().max(64).nullable(),
  routineTitle: z.string().max(400).nullable(),
  suggestion: bytesAtMost(16 * 1024).nullable(),
  model: z.string().max(200).nullable(),
  attachments: bytesAtMost(ATTACHMENTS_MAX).nullable(),
  suggestions: bytesAtMost(16 * 1024).nullable(),
  said: bytesAtMost(JSON_COLUMN_MAX).nullable(),
  offers: bytesAtMost(JSON_COLUMN_MAX).nullable(),
  channel: z.enum(CHANNEL_NAMES).nullable(),
});

const listSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z
    .string()
    .min(1)
    .refine((s) => codePoints(s) <= LIST_NAME_MAX && !ASCII_CONTROL.test(s), 'not a list name'),
  createdAt: iso,
  members: z.array(z.strictObject({ userId: handle, addedAt: iso })).max(LIST_MAX_MEMBERS),
});

const tokenOrNone = z.string().regex(PUBLIC_TOKEN_PATTERN, 'not a token').nullable();
const accessLevel = z.enum(['view', 'edit']);

/** Agent ids an older archive may name that this hub does not have: those of the agents that left. */
const RETIRED_AGENTS: readonly string[] = Object.keys(GONE_AGENT_LABELS);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * An archive that names such an id comes back without it: no agent chosen and no access row for it,
 * as step 49 left the hub's own rows. Everything else is the schema's to judge.
 */
function withoutRetiredAgents(raw: unknown): unknown {
  if (!isRecord(raw) || !isRecord(raw.agents)) return raw;
  const { state, access } = raw.agents;
  const retired = (v: unknown) => typeof v === 'string' && RETIRED_AGENTS.includes(v);
  return {
    ...raw,
    agents: {
      ...raw.agents,
      ...(isRecord(state) && retired(state.active) ? { state: { ...state, active: null, chosenBy: null } } : {}),
      ...(Array.isArray(access) ? { access: access.filter((x) => !(isRecord(x) && retired(x.agent))) } : {}),
    },
  };
}

/** A daily schedule with the one `time` an older archive has, as the list of times it is now. */
function withTimes(schedule: unknown): unknown {
  if (!isRecord(schedule) || schedule.kind !== 'daily' || typeof schedule.time !== 'string') return schedule;
  const { time, ...rest } = schedule;
  return { ...rest, times: [time] };
}

/**
 * An archive from before a daily routine had a list of times comes back with one: in each routine's
 * schedule and in what it was allowed, as step 57 left the hub's own rows. Everything else is the
 * schema's to judge.
 */
function withTimeLists(raw: unknown): unknown {
  if (!isRecord(raw) || !Array.isArray(raw.routines)) return raw;
  const text = (json: unknown, change: (value: unknown) => unknown): unknown => {
    if (typeof json !== 'string') return json;
    try {
      const value = JSON.parse(json) as unknown;
      const changed = change(value);
      return changed === value ? json : JSON.stringify(changed);
    } catch {
      return json;
    }
  };
  const allowed = (value: unknown) => {
    if (!isRecord(value)) return value;
    const schedule = withTimes(value.schedule);
    return schedule === value.schedule ? value : { ...value, schedule };
  };
  return {
    ...raw,
    routines: raw.routines.map((r) => (isRecord(r) ? { ...r, schedule: text(r.schedule, withTimes), allowed: text(r.allowed, allowed) } : r)),
  };
}

const hubArchiveSchema = z.strictObject({
  version: z.literal(HUB_ARCHIVE_VERSION),
  exportedAt: iso,
  server: z.string().regex(SERVER_ID_PATTERN, 'not a server id'),
  withTokens: z.boolean(),
  withLogins: z.boolean(),
  account: z.strictObject({
    handle,
    // The account, not only its handle: a handle given up and registered again is another account.
    createdAt: iso,
    timezone: z.string().refine(isValidTimeZone, 'not a time zone').nullable(),
    language: z.string().refine((v) => isLanguage(v), 'not a language').nullable(),
  }),
  widgetData: z.array(widgetDataSchema),
  nowZone: z.strictObject({ entries: jsonText(NOW_ZONE_MAX_BYTES), updatedAt: iso }).nullable(),
  routines: z.array(routineSchema).max(ROUTINES_MAX),
  // An archive made before there were rules has none.
  rules: z.array(fitRuleSchema).max(FIT_RULES_MAX).default([]),
  chat: z.strictObject({
    messages: z.array(chatMessageSchema).max(MESSAGES_KEPT),
    // An agent's session id goes to its CLI as an argument: never one that could be taken for an option.
    sessions: z
      .array(z.strictObject({ conversation: conversationSchema, session: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'not a session id'), fresh: z.boolean() }))
      .max(CONVERSATIONS.length + TILE_CHATS_MAX),
    // The tile chats the account had open; an archive made before there were tile chats has none.
    tileChats: z
      .array(
        z.strictObject({
          widget: widgetName,
          title: z.string().refine((s) => codePoints(s) <= TILE_CHAT_TITLE_MAX && !ASCII_CONTROL.test(s) && s.trim() !== '', 'not the title of a tile chat'),
          createdAt: iso,
        }),
      )
      .max(TILE_CHATS_MAX)
      .default([]),
    // How each assistant should be; an archive made before there were such words has none.
    wishes: z
      .array(z.strictObject({ set: widgetName.nullable(), text: z.string().refine((s) => codePoints(s) <= WISH_MAX && wishText(s) === s && s !== '', 'not words on how an assistant should be'), at: iso }))
      .max(WISHES_MAX)
      .default([]),
  }),
  secrets: z.strictObject({ names: z.array(z.strictObject({ name: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/), updatedAt: iso })).max(50) }),
  shares: z.strictObject({
    lists: z.array(listSchema).max(LISTS_PER_USER),
    audienceLists: z.array(z.strictObject({ widget: widgetName, listId: z.string().min(1).max(64), access: accessLevel })).max(10_000),
    // The people a tile is shared with one by one; an archive made before there were such shares has none.
    personShares: z.array(z.strictObject({ widget: widgetName, userId: handle, access: accessLevel, sharedAt: iso })).max(10_000).default([]),
    instanceShares: z.array(z.strictObject({ widget: widgetName, access: accessLevel })).max(10_000),
    pageShares: z.array(z.strictObject({ widget: widgetName })).max(10_000),
    publicLinks: z.array(z.strictObject({ widget: widgetName, token: tokenOrNone, createdAt: iso })).max(10_000),
    shareLog: z.array(z.strictObject({ at: iso, widget: widgetName, change: z.string().max(2000), said: jsonText(8192).nullable() })).max(SHARE_LOG_MAX),
  }),
  page: z
    .strictObject({
      enabled: z.boolean(),
      about: z.string().refine((s) => codePoints(s) <= PAGE_ABOUT_MAX, `longer than ${PAGE_ABOUT_MAX} characters`),
      indexing: z.boolean(),
      background: z.boolean(),
      listed: z.boolean(),
      updatedAt: iso,
    })
    .nullable(),
  embedHosts: z.array(z.strictObject({ host: z.string().regex(EMBED_HOST_PATTERN, 'not a host'), addedAt: iso })).max(EMBED_HOSTS_MAX),
  agents: z.strictObject({
    state: z
      .strictObject({
        active: z.enum(AGENT_NAMES).nullable(),
        models: jsonText(32 * 1024).nullable(),
        internet: jsonText(32 * 1024).nullable(),
        chosenBy: z.enum(AGENT_CHOSEN_BY).nullable(),
      })
      .refine((s) => s.active === null || s.chosenBy !== null, 'names the agent that answers the chat (active) without how it was chosen (chosenBy)')
      .nullable(),
    access: z
      .array(
        z.strictObject({
          agent: z.enum(AGENT_NAMES),
          stay: z.enum(STAY_SIGNED_IN.map(String) as [string, ...string[]]),
          paused: z.boolean(),
          pausedUntil: iso.nullable(),
          signedInUntil: iso.nullable(),
          counting: z.boolean(),
        }),
      )
      .max(AGENT_NAMES.length),
  }),
  pushAddresses: z.array(z.strictObject({ widget: widgetName, token: tokenOrNone, createdAt: iso })).max(10_000),
});

type HubAccountArchive = z.output<typeof hubArchiveSchema>;
export type HubAccountArchiveInput = z.input<typeof hubArchiveSchema>;

/** The archive's contents in numbers, for the manifest and for what the scripts show. */
interface ArchiveCounts {
  widgetData: number;
  dataBytes: number;
  routines: number;
  chatMessages: number;
  lists: number;
  listMembers: number;
  shares: number;
  publicLinks: number;
  pushAddresses: number;
  secrets: number;
  page: 'none' | 'off' | 'on';
  embedHosts: number;
}

export function archiveCounts(a: HubAccountArchive): ArchiveCounts {
  return {
    widgetData: a.widgetData.length,
    dataBytes: a.widgetData.reduce((n, row) => n + rowBytes(row.json), 0),
    routines: a.routines.length,
    chatMessages: a.chat.messages.length,
    lists: a.shares.lists.length,
    listMembers: a.shares.lists.reduce((n, l) => n + l.members.length, 0),
    shares: a.shares.audienceLists.length + a.shares.personShares.length + a.shares.instanceShares.length + a.shares.pageShares.length,
    publicLinks: a.shares.publicLinks.length,
    pushAddresses: a.pushAddresses.length,
    secrets: a.secrets.names.length,
    page: a.page === null ? 'none' : a.page.enabled ? 'on' : 'off',
    embedHosts: a.embedHosts.length,
  };
}

/** Validates hub.json as hostile input; throws with the first thing that is wrong. */
export function validateAccountArchive(raw: unknown): HubAccountArchive {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('hub.json must be a JSON object');
  const version = (raw as { version?: unknown }).version;
  if (version !== HUB_ARCHIVE_VERSION) throw new Error(`hub.json has the version ${JSON.stringify(version)}; this hub knows ${HUB_ARCHIVE_VERSION}`);
  const parsed = hubArchiveSchema.safeParse(withTimeLists(withoutRetiredAgents(raw)));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    throw new Error(`hub.json: ${where}${issue?.message ?? 'not what an export writes'}`);
  }
  const a = parsed.data;
  const unique = <T>(items: readonly T[], key: (item: T) => string, what: string) => {
    const seen = new Set<string>();
    for (const item of items) {
      const k = key(item);
      if (seen.has(k)) throw new Error(`hub.json: ${what} "${k}" twice`);
      seen.add(k);
    }
    return seen;
  };
  unique(a.widgetData, (r) => r.widget, 'the data of the widget');
  unique(a.routines, (r) => r.id, 'the routine');
  unique(a.routines.filter((r) => r.widget), (r) => r.widget!, 'a routine of the widget');
  const lists = unique(a.shares.lists, (l) => l.id, 'the list');
  unique(a.shares.lists, (l) => l.name.toLowerCase(), 'the list name');
  for (const l of a.shares.lists) unique(l.members, (m) => m.userId, `a member of the list "${l.name}"`);
  for (const al of a.shares.audienceLists) if (!lists.has(al.listId)) throw new Error(`hub.json: a share names the list "${al.listId}", which is not in it`);
  unique(a.shares.audienceLists, (r) => `${r.widget} ${r.listId}`, 'the share with a list of');
  unique(a.shares.personShares, (r) => `${r.widget} ${r.userId}`, 'the share with a person of');
  const personsOf = new Map<string, number>();
  for (const { widget } of a.shares.personShares) {
    const n = (personsOf.get(widget) ?? 0) + 1;
    if (n > PERSONS_PER_TILE) throw new Error(`hub.json: "${widget}" is shared with more than ${PERSONS_PER_TILE} people one by one`);
    personsOf.set(widget, n);
  }
  unique(a.shares.instanceShares, (r) => r.widget, 'the share with everyone of');
  unique(a.shares.pageShares, (r) => r.widget, 'the page share of');
  unique(a.shares.publicLinks, (r) => r.widget, 'the public link of');
  unique(a.pushAddresses, (r) => r.widget, 'the push address of');
  unique(a.chat.sessions, (s) => s.conversation, 'the chat session');
  const tileChats = unique(a.chat.tileChats, (t) => t.widget, 'the tile chat of');
  unique(a.chat.wishes, (w) => w.set ?? '', 'the words for the assistant of');
  // A message or a session of a tile chat comes only with its tile chat.
  for (const conversation of [...a.chat.messages, ...a.chat.sessions].map((m) => m.conversation)) {
    const tile = tileOfConversation(conversation);
    if (tile !== null && !tileChats.has(tile)) throw new Error(`hub.json: the chat names the tile chat of "${tile}", which is not in it`);
  }
  unique(a.agents.access, (r) => r.agent, 'the access of the agent');
  unique(a.embedHosts, (r) => r.host, 'the embed host');
  const tokens = [...a.shares.publicLinks, ...a.pushAddresses].map((r) => r.token);
  if (!a.withTokens && tokens.some((t) => t !== null)) throw new Error('hub.json says it holds no tokens, and holds some');
  if (a.withTokens && tokens.some((t) => t === null)) throw new Error('hub.json says it holds the tokens, and some are missing');
  return a;
}

/**
 * The account's hub rows as hub.json. Tokens of push addresses and public links only
 * with `withTokens` (an archive that is encrypted); the agents' chat sessions and the end of a
 * sign-in that counts only with `withLogins`. What it writes, an import of it takes: it is held to the
 * same schema before it is given out.
 */
export async function exportAccountArchive(
  db: DatabaseSync,
  store: DataStore,
  dataDir: string,
  account: string,
  options: { withTokens: boolean; withLogins: boolean; now?: () => number },
): Promise<{ archive: HubAccountArchiveInput; checked: HubAccountArchive }> {
  const user = db.prepare('SELECT id, timezone, language, kind, workspace_mode, board_handover, created_at FROM users WHERE id = ?').get(account) as
    | { id: string; timezone: string | null; language: string | null; kind: string; workspace_mode: string; board_handover: string | null; created_at: string }
    | undefined;
  if (!user) throw new Error(`there is no account "${account}"`);
  refuseOtherKinds(user.workspace_mode, HANDOVER_WAITS.test(user.board_handover ?? ''), account);
  const now = options.now ?? Date.now;

  const widgets = await store.exportUserData(account);
  const routines = db
    .prepare(
      `SELECT id, title, prompt, schedule, enabled, quiet, next_run, last_run, created_at, widget, writes, wants_writes, orphaned,
              approved, allowed, internet, on_event, wants_on_event, max_event_runs, recent_runs, tell, wants_tell, tidies
         FROM routines WHERE user_id = ? ORDER BY rowid`,
    )
    .all(account) as Record<string, string | number | null>[];
  const wishes = db.prepare('SELECT notes_set, text, updated_at FROM assistant_wishes WHERE user_id = ? ORDER BY notes_set').all(account) as { notes_set: string; text: string; updated_at: string }[];
  const rules = db.prepare('SELECT rule, tiles, enabled, created_at FROM fit_rules WHERE user_id = ? AND watched = 1 ORDER BY rowid').all(account) as { rule: string; tiles: string; enabled: number; created_at: string }[];
  const messages = db
    .prepare(
      `SELECT role, text, at, notice, conversation, routine_id, routine_title, suggestion, model, attachments, suggestions, said, offers, channel
         FROM (SELECT * FROM chat_messages WHERE user_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`,
    )
    .all(account, MESSAGES_KEPT) as {
    role: string;
    text: string;
    at: string;
    notice: string | null;
    conversation: string;
    routine_id: string | null;
    routine_title: string | null;
    suggestion: string | null;
    model: string | null;
    attachments: string | null;
    suggestions: string | null;
    said: string | null;
    offers: string | null;
    channel: string | null;
  }[];
  const sessions = options.withLogins
    ? (db.prepare('SELECT conversation, session, fresh FROM chat_sessions WHERE user_id = ? ORDER BY conversation').all(account) as { conversation: string; session: string; fresh: number }[])
    : [];
  const tileChats = db.prepare('SELECT widget, title, created_at FROM tile_chats WHERE user_id = ? ORDER BY created_at, rowid').all(account) as {
    widget: string;
    title: string;
    created_at: string;
  }[];
  // Only what belongs to a conversation the account has (a tile chat's goes with it when it is removed).
  const openConversation = (conversation: string) => {
    const tile = tileOfConversation(conversation);
    return tile === null || tileChats.some((t) => t.widget === tile);
  };
  const secretRow = db.prepare('SELECT names FROM secret_reports WHERE user_id = ?').get(account) as { names: string } | undefined;
  let secretNames: { name: string; updatedAt: string }[] = [];
  try {
    const parsed = secretRow ? (JSON.parse(secretRow.names) as unknown) : [];
    if (Array.isArray(parsed)) {
      secretNames = parsed
        .filter((e): e is { name: string; updatedAt: string } => typeof e?.name === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(e.name) && typeof e?.updatedAt === 'string' && ISO_TIME.test(e.updatedAt))
        .map((e) => ({ name: e.name, updatedAt: e.updatedAt }))
        .slice(0, 50);
    }
  } catch {
    secretNames = [];
  }
  const lists = (db.prepare('SELECT id, name, created_at FROM lists WHERE owner_id = ? ORDER BY created_at, id').all(account) as { id: string; name: string; created_at: string }[]).map((l) => ({
    id: l.id,
    name: l.name,
    createdAt: l.created_at,
    members: (db.prepare('SELECT user_id, added_at FROM list_members WHERE list_id = ? ORDER BY user_id').all(l.id) as { user_id: string; added_at: string }[])
      .filter((m) => m.user_id !== account)
      .map((m) => ({ userId: m.user_id, addedAt: m.added_at })),
  }));
  const rows = <T>(sql: string): T[] => db.prepare(sql).all(account) as T[];
  const page = db.prepare('SELECT enabled, about, indexing, background, listed, updated_at FROM pages WHERE user_id = ?').get(account) as
    | { enabled: number; about: string; indexing: number; background: number; listed: number; updated_at: string }
    | undefined;
  const agentState = db.prepare('SELECT active, models, internet, chosen_by FROM agent_state WHERE user_id = ?').get(account) as
    | { active: string | null; models: string | null; internet: string | null; chosen_by: string | null }
    | undefined;
  const access = rows<{ agent: string; stay: string; paused: number; paused_until: string | null; signed_in_until: string | null; counting: number }>(
    'SELECT agent, stay, paused, paused_until, signed_in_until, counting FROM agent_access WHERE user_id = ? ORDER BY agent',
  );
  const token = (t: string) => (options.withTokens ? t : null);

  const archive: HubAccountArchiveInput = {
    version: HUB_ARCHIVE_VERSION,
    exportedAt: new Date(now()).toISOString(),
    server: serverId(dataDir),
    withTokens: options.withTokens,
    withLogins: options.withLogins,
    account: {
      handle: user.id,
      createdAt: user.created_at,
      timezone: user.timezone && isValidTimeZone(user.timezone) ? user.timezone : null,
      language: user.language && isLanguage(user.language) ? user.language : null,
    },
    widgetData: widgets.widgets,
    nowZone: widgets.nowZone,
    routines: routines.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      prompt: String(r.prompt),
      schedule: String(r.schedule),
      enabled: r.enabled === 1,
      quiet: r.quiet === 1,
      nextRun: r.next_run as string | null,
      lastRun: r.last_run as string | null,
      createdAt: String(r.created_at),
      widget: r.widget as string | null,
      writes: String(r.writes),
      wantsWrites: String(r.wants_writes),
      orphaned: r.orphaned === 1,
      approved: r.approved === 1,
      allowed: r.allowed as string | null,
      internet: isInternetLevel(r.internet) ? r.internet : null,
      onEvent: r.on_event === 1,
      wantsOnEvent: r.wants_on_event === 1,
      maxEventRuns: Number(r.max_event_runs),
      recentRuns: String(r.recent_runs ?? '[]'),
      tell: String(r.tell ?? '[]'),
      wantsTell: String(r.wants_tell ?? '[]'),
      ...(r.tidies === 1 ? { tidies: true as const } : {}),
    })),
    rules: rules.map((r) => ({ rule: JSON.parse(r.rule) as unknown, tiles: JSON.parse(r.tiles) as { tile: string; title: string; owner?: string; version: number }[], enabled: r.enabled === 1, createdAt: r.created_at })),
    chat: {
      messages: messages.filter((m) => openConversation(m.conversation)).map((m) => ({
        role: (m.role === 'user' || m.role === 'agent' ? m.role : 'notice') as never,
        text: String(m.text),
        at: String(m.at),
        notice: m.notice,
        conversation: isConversation(m.conversation) ? m.conversation : 'builder',
        routineId: m.routine_id,
        routineTitle: m.routine_title,
        suggestion: m.suggestion,
        model: m.model,
        attachments: m.attachments,
        suggestions: m.suggestions,
        said: m.said,
        // Without what a run changed in tiles: names of things somebody removed.
        offers: m.role === 'agent' ? withoutContents(m.offers) : null,
        channel: isChannelName(m.channel) ? m.channel : null,
      })),
      sessions: sessions.filter((s) => isConversation(s.conversation) && openConversation(s.conversation)).map((s) => ({ conversation: s.conversation, session: s.session, fresh: s.fresh === 1 })),
      tileChats: tileChats.map((t) => ({ widget: t.widget, title: t.title, createdAt: t.created_at })),
      wishes: wishes.map((w) => ({ set: w.notes_set || null, text: w.text, at: w.updated_at })),
    },
    secrets: { names: secretNames },
    shares: {
      lists,
      audienceLists: rows<{ widget: string; list_id: string; access: string }>('SELECT widget, list_id, access FROM audience_lists WHERE owner_id = ? ORDER BY widget, list_id').map((r) => ({
        widget: r.widget,
        listId: r.list_id,
        access: r.access === 'edit' ? 'edit' : 'view',
      })),
      personShares: rows<{ widget: string; person_id: string; access: string; shared_at: string }>(
        'SELECT widget, person_id, access, shared_at FROM person_shares WHERE owner_id = ? ORDER BY widget, person_id',
      ).map((r) => ({ widget: r.widget, userId: r.person_id, access: r.access === 'edit' ? 'edit' : 'view', sharedAt: r.shared_at })),
      instanceShares: rows<{ widget: string; access: string }>('SELECT widget, access FROM instance_shares WHERE owner_id = ? ORDER BY widget').map((r) => ({
        widget: r.widget,
        access: r.access === 'edit' ? 'edit' : 'view',
      })),
      pageShares: rows<{ widget: string }>('SELECT widget FROM page_shares WHERE owner_id = ? ORDER BY widget').map((r) => ({ widget: r.widget })),
      publicLinks: rows<{ widget: string; token: string; created_at: string }>('SELECT widget, token, created_at FROM public_links WHERE owner_id = ? ORDER BY widget').map((r) => ({
        widget: r.widget,
        token: token(r.token),
        createdAt: r.created_at,
      })),
      shareLog: (
        db.prepare('SELECT at, widget, change, said FROM (SELECT * FROM share_log WHERE owner_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC').all(account, SHARE_LOG_MAX) as {
          at: string;
          widget: string;
          change: string;
          said: string | null;
        }[]
      ).map((r) => ({ at: r.at, widget: r.widget, change: r.change, said: r.said })),
    },
    page: page
      ? { enabled: page.enabled === 1, about: page.about, indexing: page.indexing === 1, background: page.background === 1, listed: page.listed === 1, updatedAt: page.updated_at }
      : null,
    embedHosts: rows<{ host: string; added_at: string }>('SELECT host, added_at FROM embed_hosts WHERE user_id = ? ORDER BY added_at, host').map((r) => ({ host: r.host, addedAt: r.added_at })),
    agents: {
      state: agentState
        ? {
            active: isAgentName(agentState.active) ? agentState.active : null,
            models: agentState.models,
            internet: agentState.internet,
            chosenBy: (AGENT_CHOSEN_BY as readonly string[]).includes(agentState.chosen_by ?? '') ? (agentState.chosen_by as AgentChosenBy) : null,
          }
        : null,
      access: access.filter((a) => isAgentName(a.agent)).map((a) => ({
        agent: a.agent as never,
        stay: (STAY_SIGNED_IN.map(String) as string[]).includes(a.stay) ? a.stay : 'always',
        paused: a.paused === 1,
        pausedUntil: a.paused_until,
        // A sign-in's end travels with its login and never without it.
        signedInUntil: options.withLogins ? a.signed_in_until : null,
        counting: options.withLogins && a.counting === 1,
      })),
    },
    pushAddresses: rows<{ widget: string; token: string; created_at: string }>('SELECT widget, token, created_at FROM push_addresses WHERE owner_id = ? ORDER BY widget').map((r) => ({
      widget: r.widget,
      token: token(r.token),
      createdAt: r.created_at,
    })),
  };
  // What the export writes, the import takes: the same schema, before it is given out.
  try {
    // The rows as stored go out; the import reads them through the same schema.
    return { archive, checked: validateAccountArchive(archive) };
  } catch (error) {
    const routine = /^hub\.json: routines\.(\d+)\./.exec((error as Error).message);
    const named = routine ? ` (the routine "${archive.routines[Number(routine[1])]?.title ?? '?'}": change it on the page first)` : '';
    throw new Error(`the export of "${account}" would not be taken by an import, so none was written: ${(error as Error).message}${named}`);
  }
}

/** The value of `users.board_handover` while a hand-over waits for the account's workspace. */
const HANDOVER_WAITS = /^[0-9a-f]{40}$/;

/**
 * Boards the hub edits itself and workspaces on a person's own machine are not built here: an
 * account whose board lives on the hub has no workspace at all; and while the hub's board waits to
 * be handed over to the account's workspace, an export would leave that board out, and an import
 * would have it put over the archive's by the new workspace's runner at its start, so neither is
 * made until the hand-over has ended.
 */
function refuseOtherKinds(mode: string, handover: boolean, account: string): void {
  if (mode === 'hub') throw new Error(`"${account}" has no workspace to archive: its board lives on the hub, and an archive is of a workspace; an archive of such an account, or an import into it, is not built`);
  if (mode === 'byo') throw new Error(`"${account}" has its workspace on the person's own machine; an archive of such an account is not built, and nothing was changed`);
  if (handover) {
    throw new Error(`the board of "${account}" waits to be handed over from the hub to its workspace: an archive now would leave that board out, or have it put over the archive's; try again once the workspace has taken it, or end the wait with hub admin end-handover ${account}, which keeps the hub's board for the person`);
  }
}

/** What an account here is, for the scripts to show and to judge (the target of an import, the source of an export). */
interface ArchiveTarget {
  handle: string;
  exists: boolean;
  kind: 'person' | 'page' | null;
  workspaceMode: 'provisioned' | 'hub' | 'byo' | null;
  /** What of the account stays on this server and is in no archive (keptOnServer). */
  kept: { givenFiles: number; tilePeople: number; projects: number; projectSettings: number };
  /** Whether the hub's board waits to be handed over to the account's workspace. */
  handover: boolean;
  /** Whether the account has rows an import would replace. */
  hubContent: boolean;
  server: string;
  dataLimitBytes: number;
}

export async function archiveTarget(db: DatabaseSync, store: DataStore, dataDir: string, account: string): Promise<ArchiveTarget> {
  const row = db.prepare('SELECT kind, workspace_mode, board_handover FROM users WHERE id = ?').get(account) as { kind: string; workspace_mode: string; board_handover: string | null } | undefined;
  const mode = row ? (row.workspace_mode === 'hub' || row.workspace_mode === 'byo' ? row.workspace_mode : 'provisioned') : null;
  return {
    handle: account,
    exists: row !== undefined,
    kind: row ? (row.kind === 'page' ? 'page' : 'person') : null,
    workspaceMode: mode,
    handover: row !== undefined && HANDOVER_WAITS.test(row.board_handover ?? ''),
    kept: row ? keptOnServer(db, account) : { givenFiles: 0, tilePeople: 0, projects: 0, projectSettings: 0 },
    hubContent: row !== undefined && (await accountHasHubContent(db, store, account)),
    server: serverId(dataDir),
    dataLimitBytes: store.limitBytes,
  };
}

/**
 * What of an account stays on this server and is in no archive: the
 * files and pictures its workspace gave its person, whose bytes are the hub's and whose
 * pictures the hub drew itself, and the people of its tiles with their answers and marks,
 * which name other accounts as shares do. Neither is a passkey or a sign-in through
 * an identity provider, which no archive holds either. A restore on this server finds both where they were; a move brings neither. Nor does
 * a move bring the projects the person agreed to: their record is the person's yes to a
 * stranger's code at a commit, for this workspace; a restore here keeps it, and the workspace fetches
 * each again at its commit (a project's folder is in no volume, so no archive holds its code); a move
 * removes it with the workspace it replaces, and the person adds them again. The values the person set
 * for the projects' settings (projectSettings) stay with their projects in the same way: a restore here
 * keeps them, a move removes them with their projects.
 */
export function keptOnServer(db: DatabaseSync, account: string): { givenFiles: number; tilePeople: number; projects: number; projectSettings: number } {
  const count = (sql: string) => (db.prepare(sql).get(account) as { n: number }).n;
  return {
    givenFiles: count('SELECT COUNT(*) AS n FROM given_files WHERE user_id = ? AND expired = 0'),
    tilePeople: count('SELECT COUNT(*) AS n FROM people_switches WHERE owner_id = ?'),
    projects: count('SELECT COUNT(*) AS n FROM workspace_projects WHERE user_id = ?'),
    projectSettings: count('SELECT COUNT(*) AS n FROM project_settings WHERE user_id = ? AND value IS NOT NULL'),
  };
}

/** Whether `account` has rows that an import would replace. */
async function accountHasHubContent(db: DatabaseSync, store: DataStore, account: string): Promise<boolean> {
  if (await store.hasUserData(account)) return true;
  const tables: [string, string][] = [
    // What a move with --replace removes (keptOnServer): given files and a tile's people and origins.
    ['given_files', 'user_id'],
    ['people_switches', 'owner_id'],
    ['widget_origins', 'owner_id'],
    ['workspace_projects', 'user_id'],
    ['routines', 'user_id'],
    ['fit_rules', 'user_id'],
    ['chat_messages', 'user_id'],
    ['tile_chats', 'user_id'],
    ['assistant_wishes', 'user_id'],
    ['lists', 'owner_id'],
    ['audience_lists', 'owner_id'],
    ['person_shares', 'owner_id'],
    ['entry_shares', 'owner_id'],
    ['instance_shares', 'owner_id'],
    ['page_shares', 'owner_id'],
    ['public_links', 'owner_id'],
    ['pages', 'user_id'],
    ['embed_hosts', 'user_id'],
    ['push_addresses', 'owner_id'],
  ];
  return tables.some(([table, column]) => db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`).get(account) !== undefined);
}

/** What an import of `raw` into `account` will do, judged before anything changes. */
interface ImportPlan {
  target: string;
  archiveHandle: string;
  archiveServer: string;
  thisServer: string;
  exportedAt: string;
  /** Whether this server's MAC of the archive's manifest holds (and the manifest names this hub.json). */
  signed: boolean;
  /** Whether the import opened an encrypted archive (the script says what it saw, never the archive). */
  encrypted: boolean;
  /**
   * Signed by this server, and of this very account (its handle and the time it was made): everything
   * comes back as it was. Anything else is a move or a copy, whatever the archive says of itself.
   */
  restore: boolean;
  /** Why it is no restore, in one sentence; null for a restore. */
  notRestore: string | null;
  sameServer: boolean;
  replaces: boolean;
  counts: ArchiveCounts;
  dataLimitBytes: number;
  /** What does not come along, or comes back switched off, one sentence each, for the person to set again. */
  leftOut: string[];
  /** In a restore, what it brings back that the account does not have now (taken away since the export). */
  broughtBack: string[];
  /** The homes of the CLIs whose sign-in has run out: their logins are not put down. */
  loginsEnded: string[];
}

/** The home in the workspace of each agent's CLI. */
const AGENT_HOMES: Record<(typeof AGENT_NAMES)[number], string> = {
  claude: 'claude',
  codex: 'codex',
  grok: 'grok',
  antigravity: 'agy',
  copilot: 'copilot',
  opencode: 'opencode',
};

/** The CLIs whose sign-in counted down and is over at `now`; their logins go nowhere. */
export function loginsEnded(a: HubAccountArchive, now: number): string[] {
  return a.agents.access.filter((x) => x.counting && x.signedInUntil !== null && Date.parse(x.signedInUntil) <= now).map((x) => AGENT_HOMES[x.agent]);
}

/** The largest hub.json an import reads: what the data limit and the chat may hold, within what Node can read as one text. */
export function hubJsonMaxBytes(dataLimitBytes: number): number {
  return Math.min(2 * dataLimitBytes + 256 * 1024 * 1024, 500 * 1024 * 1024);
}

/**
 * What came with hub.json from the archive: the manifest's exact bytes and this server's MAC of them,
 * when the archive had one, and whether the script opened an encrypted archive.
 */
interface ArchiveEvidence {
  manifest: Buffer | null;
  mac: string | null;
  hubJson: Buffer | null;
  openedEncrypted: boolean;
}

interface Item {
  widget: string;
  text: string;
}

/**
 * Every check an import makes, without a change (`--check-only` is exactly this): the archive, the
 * account (it exists, its kind is built, it has nothing that would be replaced unless `replace`),
 * the data limit, and whether it is a restore. Throws with what stops it.
 */
export async function planAccountImport(
  db: DatabaseSync,
  store: DataStore,
  dataDir: string,
  account: string,
  raw: unknown,
  options: { replace: boolean; evidence?: ArchiveEvidence },
): Promise<{ archive: HubAccountArchive; plan: ImportPlan; leftOut: Item[]; broughtBack: Item[] }> {
  const archive = validateAccountArchive(raw);
  const target = await archiveTarget(db, store, dataDir, account);
  if (!target.exists) throw new Error(`there is no account "${account}" on this server; it must exist before its workspace is imported`);
  refuseOtherKinds(target.workspaceMode ?? 'provisioned', target.handover, account);
  if (target.hubContent && !options.replace) throw new Error(`"${account}" has data on this hub that the import would replace; give --replace to replace it`);
  const counts = archiveCounts(archive);
  if (counts.dataBytes > target.dataLimitBytes) {
    throw new Error(`the archive's stored widget data (${counts.dataBytes} bytes) exceeds this server's data limit (${target.dataLimitBytes} bytes, DATA_LIMIT_MB)`);
  }
  const evidence = options.evidence ?? { manifest: null, mac: null, hubJson: null, openedEncrypted: false };
  const signed = signedBy(dataDir, archive, evidence);
  const createdAt = (db.prepare('SELECT created_at FROM users WHERE id = ?').get(account) as { created_at: string }).created_at;
  const sameServer = archive.server === target.server;
  let notRestore: string | null = null;
  if (!signed) notRestore = 'this server did not sign it (no MAC of this server, or its hub secret changed since)';
  else if (archive.account.handle !== account) notRestore = `it is of "${archive.account.handle}", not of "${account}"`;
  else if (archive.account.createdAt !== createdAt) notRestore = `it is of an account "${account}" made ${archive.account.createdAt}; the one here was made ${createdAt}`;
  const restore = notRestore === null;
  // Tokens, sessions and sign-ins come only out of an archive the import opened encrypted.
  const withTokens = archive.withTokens && evidence.openedEncrypted;
  const withLogins = archive.withLogins && evidence.openedEncrypted;
  const leftOut = restore ? restoreLeftOut(db, account, archive, withTokens) : moveLeftOut(archive);
  const broughtBack = restore ? broughtBackOf(db, account, archive, withTokens) : [];
  return {
    archive,
    leftOut,
    broughtBack,
    plan: {
      target: account,
      archiveHandle: archive.account.handle,
      archiveServer: archive.server,
      thisServer: target.server,
      exportedAt: archive.exportedAt,
      signed,
      encrypted: evidence.openedEncrypted,
      restore,
      notRestore,
      sameServer,
      replaces: target.hubContent,
      counts,
      dataLimitBytes: target.dataLimitBytes,
      leftOut: leftOut.map((i) => i.text),
      broughtBack: broughtBack.map((i) => i.text),
      loginsEnded: withLogins ? loginsEnded(archive, Date.now()) : [],
    },
  };
}

/**
 * Whether this server signed the archive that `archive` came in: its MAC of the manifest's exact
 * bytes holds, the manifest names this very hub.json (its SHA-256) and says of it what it says of
 * itself (account, its time, server). Anything that does not fit, without a MAC, is refused: the
 * parts of an archive belong together or the archive is not taken.
 */
function signedBy(dataDir: string, archive: HubAccountArchive, e: ArchiveEvidence): boolean {
  if (!e.manifest) return false;
  let m: { handle?: unknown; server?: unknown; accountCreatedAt?: unknown; parts?: Record<string, { sha256?: unknown }> };
  try {
    m = JSON.parse(e.manifest.toString('utf8')) as typeof m;
  } catch {
    throw new Error('the archive\'s manifest is not JSON');
  }
  if (m.handle !== archive.account.handle || m.server !== archive.server || m.accountCreatedAt !== archive.account.createdAt) {
    throw new Error('the archive\'s manifest and its rows for the hub name different accounts or servers: its parts do not belong together');
  }
  if (e.hubJson && m.parts?.['hub.json']?.sha256 !== createHash('sha256').update(e.hubJson).digest('hex')) {
    throw new Error('the archive\'s rows for the hub are not the ones its manifest names');
  }
  return e.mac !== null && archiveMacValid(dataDir, e.manifest, e.mac);
}

const unique = (names: readonly string[]): string[] => [...new Set(names)];

/**
 * In a restore, whether a list member of the archive is that person here: `same` for an account of
 * the handle made no later than it was added to the list; `other` for one made after, since a
 * deleted account's handle is free again after 12 months (accounts.ts, RETIRED_KEEP_MS) and is then
 * someone else's; `none` when the handle has no account here, or is the account restored itself.
 */
function memberHere(db: DatabaseSync, account: string, m: { userId: string; addedAt: string }): 'same' | 'other' | 'none' {
  if (m.userId === account) return 'none';
  const user = db.prepare('SELECT created_at FROM users WHERE id = ?').get(m.userId) as { created_at: string } | undefined;
  if (!user) return 'none';
  return Date.parse(user.created_at) > Date.parse(m.addedAt) ? 'other' : 'same';
}

/** The person of a share with one person, as memberHere asks after a list's member. */
const personAdded = (s: { userId: string; sharedAt: string }): { userId: string; addedAt: string } => ({ userId: s.userId, addedAt: s.sharedAt });

/**
 * A restore leaves out the tokens an archive could not carry (one that was not opened encrypted), and
 * a list's members, and the people a tile was shared with, who are not the same people here.
 */
function restoreLeftOut(db: DatabaseSync, account: string, a: HubAccountArchive, withTokens: boolean): Item[] {
  const out: Item[] = [];
  for (const l of a.shares.lists) {
    const other = l.members.filter((m) => memberHere(db, account, m) === 'other').map((m) => m.userId);
    if (other.length > 0) out.push({ widget: '', text: `the list "${l.name}" comes back without ${other.join(', ')}: ${other.length === 1 ? 'that handle is' : 'those handles are'} another account now, made after ${other.length === 1 ? 'it was' : 'they were'} added` });
  }
  for (const s of a.shares.personShares) {
    if (memberHere(db, account, personAdded(s)) === 'other') out.push({ widget: s.widget, text: `"${s.widget}" is not shared with ${s.userId} again: that handle is another account now, made after it was shared` });
  }
  if (!withTokens) {
    for (const l of a.shares.publicLinks) out.push({ widget: l.widget, text: `the public link of "${l.widget}" is made anew (the archive was not encrypted, so no token is taken from it): the old link no longer works` });
    for (const p of a.pushAddresses) out.push({ widget: p.widget, text: `the push address of "${p.widget}" is made anew (the archive was not encrypted, so no token is taken from it): whatever sends to the old one must get the new one` });
  }
  return out;
}

/** Whether a rule reads a tile of another account (`@owner/name`). */
const readsOthers = (rule: FitRule): boolean => fitTiles(rule).some((tile) => tile.startsWith('@'));

/** A move or a copy: nothing that names other people or opens the account to others. */
function moveLeftOut(a: HubAccountArchive): Item[] {
  const out: Item[] = [];
  for (const l of a.shares.lists) {
    if (l.members.length > 0) out.push({ widget: '', text: `the list "${l.name}" comes without its members (${l.members.map((m) => m.userId).join(', ')}): handles here may be other people` });
  }
  for (const s of a.shares.personShares) out.push({ widget: s.widget, text: `"${s.widget}" was shared with ${s.userId} (${s.access}): handles here may be other people` });
  for (const s of a.shares.instanceShares) out.push({ widget: s.widget, text: `"${s.widget}" was shared with everyone on its server (${s.access}): not here` });
  if (a.page?.enabled) out.push({ widget: '', text: `the page was on${a.page.listed ? ' and listed' : ''}: it comes back off` });
  for (const l of a.shares.publicLinks) out.push({ widget: l.widget, text: `the public link of "${l.widget}" is left out` });
  for (const p of a.pushAddresses) out.push({ widget: p.widget, text: `the push address of "${p.widget}" is left out` });
  for (const h of a.embedHosts) out.push({ widget: '', text: `embeds on ${h.host} are no longer allowed` });
  for (const r of a.routines) {
    if (r.approved || r.onEvent || r.writes.length > 0 || r.tell.length > 0 || r.internet !== null) out.push({ widget: r.widget ?? '', text: `the routine "${r.title}" comes back as a proposal: allow it again` });
  }
  for (const { rule } of a.rules) if (readsOthers(rule)) out.push({ widget: '', text: `the rule "${rule.say}" is left out: it reads a tile somebody shared` });
  if (a.agents.state?.internet) out.push({ widget: '', text: 'the internet levels of the agents come back to their defaults' });
  return out;
}

/** In a restore: what the archive brings back that the account does not have now, taken away since the export. */
function broughtBackOf(db: DatabaseSync, account: string, a: HubAccountArchive, withTokens: boolean): Item[] {
  const out: Item[] = [];
  const lists = new Map(
    (db.prepare('SELECT id, name FROM lists WHERE owner_id = ?').all(account) as { id: string; name: string }[]).map((l) => [l.name.toLowerCase(), l.id] as const),
  );
  const membersOf = db.prepare('SELECT user_id FROM list_members WHERE list_id = ?');
  const listName = new Map(a.shares.lists.map((l) => [l.id, l.name] as const));
  for (const l of a.shares.lists) {
    const id = lists.get(l.name.toLowerCase());
    const now = new Set(id ? (membersOf.all(id) as { user_id: string }[]).map((m) => m.user_id) : []);
    const back = l.members.filter((m) => memberHere(db, account, m) === 'same').map((m) => m.userId).filter((m) => !now.has(m));
    if (back.length > 0) out.push({ widget: '', text: `${back.join(', ')} ${back.length === 1 ? 'is' : 'are'} on the list "${l.name}" again` });
  }
  const audience = new Set(
    (db.prepare('SELECT a.widget, l.name, a.access FROM audience_lists a JOIN lists l ON l.id = a.list_id WHERE a.owner_id = ?').all(account) as { widget: string; name: string; access: string }[]).map(
      (r) => `${r.widget}\n${r.name.toLowerCase()}\n${r.access}`,
    ),
  );
  for (const al of a.shares.audienceLists) {
    const name = listName.get(al.listId) ?? '';
    if (!audience.has(`${al.widget}\n${name.toLowerCase()}\n${al.access}`)) out.push({ widget: al.widget, text: `"${al.widget}" is shared with the list "${name}" again (${al.access})` });
  }
  const persons = new Map(
    (db.prepare('SELECT widget, person_id, access FROM person_shares WHERE owner_id = ?').all(account) as { widget: string; person_id: string; access: string }[]).map((r) => [`${r.widget}\n${r.person_id}`, r.access] as const),
  );
  for (const s of a.shares.personShares) {
    if (memberHere(db, account, personAdded(s)) === 'same' && persons.get(`${s.widget}\n${s.userId}`) !== s.access) out.push({ widget: s.widget, text: `"${s.widget}" is shared with ${s.userId} again (${s.access})` });
  }
  const everyone = new Map((db.prepare('SELECT widget, access FROM instance_shares WHERE owner_id = ?').all(account) as { widget: string; access: string }[]).map((r) => [r.widget, r.access] as const));
  for (const s of a.shares.instanceShares) {
    if (everyone.get(s.widget) !== s.access) out.push({ widget: s.widget, text: `"${s.widget}" is shared with everyone on this server again (${s.access})` });
  }
  const onPage = new Set((db.prepare('SELECT widget FROM page_shares WHERE owner_id = ?').all(account) as { widget: string }[]).map((r) => r.widget));
  for (const s of a.shares.pageShares) if (!onPage.has(s.widget)) out.push({ widget: s.widget, text: `"${s.widget}" is on the page again` });
  const page = db.prepare('SELECT enabled, listed FROM pages WHERE user_id = ?').get(account) as { enabled: number; listed: number } | undefined;
  if (a.page?.enabled && !page?.enabled) out.push({ widget: '', text: `the page is on again${a.page.listed ? ', and listed' : ''}` });
  else if (a.page?.listed && page?.enabled && !page.listed) out.push({ widget: '', text: 'the page is listed again' });
  for (const [table, items, what] of [
    ['public_links', a.shares.publicLinks, 'public link'],
    ['push_addresses', a.pushAddresses, 'push address'],
  ] as const) {
    const now = new Map((db.prepare(`SELECT widget, token FROM ${table} WHERE owner_id = ?`).all(account) as { widget: string; token: string }[]).map((r) => [r.widget, r.token] as const));
    for (const item of items) {
      if (!withTokens) continue;
      if (now.get(item.widget) !== item.token) out.push({ widget: item.widget, text: `the ${what} of "${item.widget}" that the archive holds works again${now.has(item.widget) ? ', in place of the one it has now' : ''}` });
    }
  }
  const hosts = new Set((db.prepare('SELECT host FROM embed_hosts WHERE user_id = ?').all(account) as { host: string }[]).map((r) => r.host));
  for (const h of a.embedHosts) if (!hosts.has(h.host)) out.push({ widget: '', text: `embeds on ${h.host} are allowed again` });
  return out;
}

const newId = (prefix: string, bytes = 12): string => `${prefix}${randomBytes(bytes).toString('base64url')}`;

/** Re-serializes a chat column through the chat's own reader: only what the hub would show is kept. */
function storedChat(m: HubAccountArchive['chat']['messages'][number]) {
  const attachments = attachmentsOf(m.attachments)
    ?.slice(0, UPLOADS_PER_MESSAGE)
    .map((a) => {
      const { preview, ...rest } = a as typeof a & { preview?: string };
      return preview !== undefined && validPreview(preview) && a.type.startsWith('image/') ? { ...rest, preview } : rest;
    });
  const said = saidsOf(m.said);
  const suggestions = m.role === 'notice' ? suggestionsOf(m.suggestions) : undefined;
  const suggestion = suggestionOf(m.suggestion);
  return {
    attachments: attachments && attachments.length > 0 ? JSON.stringify(attachments) : null,
    said: said.text || said.suggestions ? JSON.stringify(said) : null,
    offers: m.role === 'agent' ? withoutContents(m.offers) : null,
    suggestions: suggestions ? JSON.stringify(suggestions) : null,
    suggestion: suggestion ? JSON.stringify(suggestion) : null,
  };
}

/**
 * A transaction that waits for another file inside it: only for a process that does nothing else with
 * this connection meanwhile, as the admin CLI's.
 */
async function wholeOrNothing<T>(db: DatabaseSync, fn: () => Promise<T>): Promise<T> {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = await fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

interface ImportAccountResult {
  plan: ImportPlan;
  /** Widgets whose data the imported workspace's runner wrote meanwhile, kept over the archive's. */
  keptNewer: string[];
}

/**
 * Imports hub.json into `account`: checked first as `planAccountImport` does, then
 * written in one transaction, only for `account`. `keepSince`: rows of stored data written since
 * then are kept over the archive's (the imported workspace's own runner started before this).
 */
export async function importAccountArchive(
  db: DatabaseSync,
  store: DataStore,
  dataDir: string,
  account: string,
  raw: unknown,
  options: { replace: boolean; keepSince?: string | null; now?: () => number; evidence?: ArchiveEvidence },
): Promise<ImportAccountResult> {
  const { archive: a, plan, leftOut, broughtBack } = await planAccountImport(db, store, dataDir, account, raw, options);
  const restore = plan.restore;
  // What the import saw, not what the archive says: tokens, sessions and sign-ins only from an encrypted one.
  const withTokens = a.withTokens && plan.encrypted;
  const withLogins = a.withLogins && plan.encrypted;
  const now = new Date((options.now ?? Date.now)()).toISOString();
  let givenGone: string[] = [];

  const keptNewer = await wholeOrNothing(db, async () => {
    // What stays on this server with the account and is in no archive (keptOnServer): a restore finds
    // it where it was. A move puts another workspace's board in place of the account's, so that the
    // files and pictures the replaced workspace gave and its tiles' people, answers, marks
    // and origins go with what the import replaces, never shown under the moved board;
    // what the imported workspace's own runner gave since the import began stays.
    if (!restore) {
      const since = options.keepSince ? Date.parse(options.keepSince) : Number.MAX_SAFE_INTEGER;
      givenGone = (db.prepare('SELECT id FROM given_files WHERE user_id = ? AND created_at < ?').all(account, since) as { id: string }[]).map((r) => r.id);
      db.prepare('DELETE FROM given_files WHERE user_id = ? AND created_at < ?').run(account, since);
      for (const table of ['people_marks', 'people_answers', 'people_switches', 'widget_origins']) db.prepare(`DELETE FROM ${table} WHERE owner_id = ?`).run(account);
      // The projects the person agreed to for the replaced workspace, and what waited for an answer;
      // their settings' values and proposals go with them (the tables refer to the record).
      for (const table of ['workspace_projects', 'project_requests']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(account);
    }
    db.prepare('UPDATE users SET timezone = ?, language = ? WHERE id = ?').run(a.account.timezone, a.account.language, account);
    // The tile chats it replaces: what waits to go out for them goes, and their Telegram topics are
    // marked as removed, as when a tile chat is removed (the hub that sends does it); the imported
    // ones get topics of their own.
    const link = db.prepare("SELECT chat_id FROM channel_links WHERE user_id = ? AND channel = 'telegram' AND chat_id IS NOT NULL").get(account) as { chat_id: string } | undefined;
    if (link) {
      const markRemoved = db.prepare('INSERT INTO telegram_topic_ends (user_id, chat_id, thread_id, name, queued_at, due_at) VALUES (?, ?, ?, ?, ?, ?)');
      const now = Date.now();
      for (const t of db.prepare('SELECT title, telegram_thread_id FROM tile_chats WHERE user_id = ? AND telegram_thread_id IS NOT NULL').all(account) as { title: string; telegram_thread_id: number }[]) {
        markRemoved.run(account, link.chat_id, t.telegram_thread_id, removedTopicName(t.title, a.account.language), now, now);
      }
    }
    db.prepare('DELETE FROM telegram_outbox WHERE user_id = ? AND (tile IS NOT NULL OR follows IN (SELECT id FROM telegram_outbox WHERE user_id = ? AND tile IS NOT NULL))').run(account, account);
    for (const [table, column] of [
      ['routine_events', 'user_id'],
      ['routines', 'user_id'],
      ['fit_rules', 'user_id'],
      ['chat_messages', 'user_id'],
      ['chat_sessions', 'user_id'],
      ['tile_chats', 'user_id'],
      ['assistant_wishes', 'user_id'],
      ['audience_lists', 'owner_id'],
      ['person_shares', 'owner_id'],
      ['lists', 'owner_id'],
      ['instance_shares', 'owner_id'],
      ['page_shares', 'owner_id'],
      ['public_links', 'owner_id'],
      ['share_log', 'owner_id'],
      // The notes it showed to others: an archive names nobody who saw any, and these are other notes.
      // What people answered to being shown some stays: a "never" is theirs.
      ['entry_shares', 'owner_id'],
      // Questions about the tiles it had, and what others stopped of them; an archive has neither.
      ['asks', 'owner_id'],
      ['ask_tile_stops', 'owner_id'],
      // When people last looked at them.
      ['tile_looks', 'owner_id'],
      ['pages', 'user_id'],
      ['embed_hosts', 'user_id'],
      ['push_addresses', 'owner_id'],
    ] as const) {
      db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(account);
    }

    // Routines: fresh ids; held to the API's schemas. Anything but a restore brings each
    // back as a proposal that waits for the person: what it was allowed becomes what it asks for.
    const routineIds = new Map<string, string>();
    const insertRoutine = db.prepare(
      `INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, next_run, last_run, created_at, widget, writes, wants_writes, orphaned,
         approved, proposed_run, allowed, internet, on_event, wants_on_event, max_event_runs, recent_runs, waiting_since, tell, wants_tell, tidies)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    );
    const tidying = a.routines.find((r) => r.tidies && r.widget === null);
    for (const r of a.routines) {
      const id = newId('r_', 9);
      routineIds.set(r.id, id);
      const schedule = JSON.stringify(normalizeSchedule(r.schedule as RoutineSchedule));
      const writes = unique(r.writes);
      const tell = unique(r.tell);
      if (restore) {
        insertRoutine.run(id, account, r.title, r.prompt, schedule, Number(r.enabled), Number(r.quiet), r.nextRun, r.lastRun, r.createdAt, r.widget,
          JSON.stringify(writes), JSON.stringify(unique(r.wantsWrites).filter((w) => !writes.includes(w))), Number(r.orphaned), Number(r.approved),
          r.allowed, r.internet, Number(r.onEvent && r.widget !== null), Number(r.wantsOnEvent && !r.onEvent && r.widget !== null), r.maxEventRuns,
          JSON.stringify(r.recentRuns), JSON.stringify(tell), JSON.stringify(unique(r.wantsTell).filter((c) => !tell.includes(c))), Number(r === tidying));
      } else {
        insertRoutine.run(id, account, r.title, r.prompt, schedule, Number(r.enabled), Number(r.quiet), r.nextRun, r.lastRun, r.createdAt, r.widget,
          '[]', JSON.stringify(unique([...r.writes, ...r.wantsWrites])), Number(r.orphaned), 0,
          null, null, 0, Number((r.onEvent || r.wantsOnEvent) && r.widget !== null), r.maxEventRuns,
          JSON.stringify(r.recentRuns), '[]', JSON.stringify(unique([...r.tell, ...r.wantsTell])), Number(r === tidying));
      }
    }

    // The rules it watched: fresh ids, and nothing of what was found; the hub checks them as it learns of them.
    const insertRule = db.prepare('INSERT INTO fit_rules (id, user_id, rule, tiles, watched, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)');
    for (const r of a.rules) if (restore || !readsOthers(r.rule)) insertRule.run(newId('f_', 9), account, JSON.stringify(r.rule), JSON.stringify(r.tiles), Number(r.enabled), r.createdAt);

    const insertMessage = db.prepare(
      `INSERT INTO chat_messages (id, user_id, role, text, at, run, notice, conversation, routine_id, routine_title, suggestion, model, client_key,
         attachments, suggestions, said, offers, channel)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
    );
    for (const m of a.chat.messages) {
      const columns = storedChat(m);
      insertMessage.run(newId('m_'), account, m.role, m.text, m.at, m.notice, m.conversation, m.routineId ? (routineIds.get(m.routineId) ?? null) : null, m.routineTitle,
        columns.suggestion, m.model, columns.attachments, columns.suggestions, columns.said, columns.offers, m.channel);
    }
    // The tile chats: fresh ids, and no Telegram topic (that belongs to the pairing, which stays where it was).
    const insertTileChat = db.prepare('INSERT INTO tile_chats (user_id, widget, id, title, created_at, telegram_thread_id, topic_after) VALUES (?, ?, ?, ?, ?, NULL, 0)');
    for (const t of a.chat.tileChats) insertTileChat.run(account, t.widget, newId('tc_', 9), cleanTileChatTitle(t.title, t.widget), t.createdAt);
    const insertWish = db.prepare('INSERT INTO assistant_wishes (user_id, notes_set, text, updated_at) VALUES (?, ?, ?, ?)');
    for (const w of a.chat.wishes) insertWish.run(account, w.set ?? '', w.text, w.at);
    // The agents' sessions only came along with their logins (export), and only make sense here then.
    const insertSession = db.prepare('INSERT INTO chat_sessions (user_id, conversation, session, fresh) VALUES (?, ?, ?, ?)');
    if (withLogins) for (const s of a.chat.sessions) insertSession.run(account, s.conversation, s.session, Number(s.fresh));

    // Lists: fresh ids; members only in a restore, and only accounts that are still the people who
    // were added (memberHere).
    const listIds = new Map<string, string>();
    for (const l of a.shares.lists) {
      const id = newId('', 12);
      listIds.set(l.id, id);
      db.prepare('INSERT INTO lists (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)').run(id, account, l.name, l.createdAt);
      if (!restore) continue;
      for (const m of l.members) {
        if (memberHere(db, account, m) !== 'same') continue;
        db.prepare('INSERT OR IGNORE INTO list_members (list_id, user_id, added_at) VALUES (?, ?, ?)').run(id, m.userId, m.addedAt);
      }
    }
    for (const al of a.shares.audienceLists) {
      const id = listIds.get(al.listId);
      if (id) db.prepare('INSERT OR IGNORE INTO audience_lists (owner_id, widget, list_id, access) VALUES (?, ?, ?, ?)').run(account, al.widget, id, al.access);
    }
    // A share with one person, as a list's member: only in a restore, and only with who it was.
    if (restore) {
      for (const s of a.shares.personShares) {
        if (memberHere(db, account, personAdded(s)) !== 'same') continue;
        db.prepare('INSERT OR IGNORE INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES (?, ?, ?, ?, ?)').run(account, s.widget, s.userId, s.access, s.sharedAt);
      }
    }
    if (restore) for (const s of a.shares.instanceShares) db.prepare('INSERT OR IGNORE INTO instance_shares (owner_id, widget, access) VALUES (?, ?, ?)').run(account, s.widget, s.access);
    for (const s of a.shares.pageShares) db.prepare('INSERT OR IGNORE INTO page_shares (owner_id, widget) VALUES (?, ?)').run(account, s.widget);

    // Public links and push addresses: only in a restore; a token only from an encrypted archive,
    // and only while nobody else's link has it; otherwise made anew.
    if (restore) {
      for (const [table, items] of [
        ['public_links', a.shares.publicLinks],
        ['push_addresses', a.pushAddresses],
      ] as const) {
        const taken = db.prepare(`SELECT 1 FROM ${table} WHERE hash = ?`);
        for (const item of items) {
          let token = withTokens ? item.token : null;
          if (token === null || taken.get(hashSecret(token))) token = randomSecret();
          db.prepare(`INSERT INTO ${table} (owner_id, widget, token, hash, created_at) VALUES (?, ?, ?, ?, ?)`).run(account, item.widget, token, hashSecret(token), item.createdAt);
        }
      }
    }

    const insertLog = db.prepare('INSERT INTO share_log (owner_id, at, widget, change, said) VALUES (?, ?, ?, ?, ?)');
    for (const e of a.shares.shareLog) insertLog.run(account, e.at, e.widget, e.change, e.said);
    // The person's own log says what did not come along, and what a restore brought back:
    // every item, by its widget where it has one.
    for (const item of leftOut) insertLog.run(account, now, item.widget, `From an archive, left out: ${item.text}`.slice(0, 500), null);
    for (const item of broughtBack) insertLog.run(account, now, item.widget, `From an archive, brought back: ${item.text}`.slice(0, 500), null);

    if (a.page) {
      const on = restore && a.page.enabled;
      db.prepare('INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        account, Number(on), a.page.about, Number(restore && a.page.indexing), Number(a.page.background), Number(restore && a.page.listed), a.page.updatedAt);
    }
    if (restore) for (const h of a.embedHosts) db.prepare('INSERT OR IGNORE INTO embed_hosts (user_id, host, added_at) VALUES (?, ?, ?)').run(account, h.host, h.addedAt);

    // The agents' settings: the runner's own report (which may have come already) is kept; models and
    // levels go through the hub's own reader. The levels only in a restore.
    if (a.agents.state) {
      db.prepare(
        `INSERT INTO agent_state (user_id, active, models, internet, chosen_by) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET active = excluded.active, models = excluded.models, internet = excluded.internet, chosen_by = excluded.chosen_by`,
      ).run(account, a.agents.state.active, a.agents.state.models, restore ? a.agents.state.internet : null, a.agents.state.chosenBy);
      const settings = new ModelSettings(db);
      db.prepare('UPDATE agent_state SET models = ?, internet = ? WHERE user_id = ?').run(
        JSON.stringify(settings.all(account)),
        restore && a.agents.state.internet ? JSON.stringify(settings.internet(account)) : null,
        account,
      );
    }
    // A sign-in's end comes along with its login, as it was; never a new period.
    const insertAccess = db.prepare(
      `INSERT INTO agent_access (user_id, agent, stay, signed_in_until, counting, paused, paused_until) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, agent) DO UPDATE SET stay = excluded.stay, signed_in_until = excluded.signed_in_until, counting = excluded.counting,
         paused = excluded.paused, paused_until = excluded.paused_until`,
    );
    for (const x of a.agents.access) {
      insertAccess.run(account, x.agent, x.stay, withLogins ? x.signedInUntil : null, Number(withLogins && x.counting), Number(x.paused), x.pausedUntil);
    }

    // The stored data last: its own file, its own transaction, within the data limit. Should it
    // fail, the transaction above is rolled back with it.
    const { kept } = await store.importUserData(account, { widgets: a.widgetData, nowZone: a.nowZone }, options.keepSince ?? null);
    return kept;
  });
  // Their bytes, once the rows are gone for good.
  for (const id of givenGone) {
    if (GIVEN_FILE_ID_PATTERN.test(id)) fs.rmSync(path.join(dataDir, 'users', account, 'given', id), { force: true });
  }

  return { plan, keptNewer };
}
