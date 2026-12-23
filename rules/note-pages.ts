// An assistant's notes as linked pages: how a page is written in its file, how it is read, and how one
// fact of it is changed. The runner reads and changes pages by these rules when their owner looks at
// them (runner/src/notes.ts), and bin/board has them repeated for the assistant (`bin/board notes`);
// runner/test/board-notes.test.ts holds the two equal.
//
// A page is one Markdown file, in the folder of the notes it belongs to:
//
//   ---
//   id: p-7k2m9xq4
//   title: Emil
//   kind: person
//   ---
//   Your son, five years old.
//
//   - 2026-12-10: Swims on Thursdays at 15:30. [[swimming-course|his course]] <!-- f-3c8q1dzt you Ab3dEf90 -->
//
// - The file's name never changes, the title may. Links name the file's name, or an id.
// - A line that starts with `- ` is a fact. The mark at its end holds the fact's lasting id, where it
//   comes from, the first characters of the run that wrote it, and `other` when somebody else wrote it:
//   or `ok:` and the hash of its words, once the person said that those are right.
// - `[[page|why]]` links a fact with a page, and `needs [[page|why]]` says that it depends on it. The
//   link belongs to the fact and goes with it. `[[@handle/p-…|why]]` names somebody else's page, and
//   `[[tile:shifts|why]]` a tile (note-tiles.ts), as a fact's source may.
//
// The reader takes whatever it finds: a file without a head, a line without a mark and a link to
// nowhere are shown, never lost. `repaired` puts a page right, at its next change. An id is random,
// never made of a title or a place, and never used twice.
//
// What an assistant suggests about the notes (two facts that disagree, one that is over, two pages for
// the same thing) stands beside the pages in `.check.json`: a suggestion changes no page. It names a fact
// by its id and the hash of its line, and is gone when that is another line now. What the person did not
// follow stays there, so that nobody suggests it again.

import { createHash, randomBytes } from 'node:crypto';
import {
  NOTE_LIMITS, NOTE_PATH_MAX, PAGE_KINDS,
  type CheckedNote, type FactRef, type NoteCheck, type NoteFact, type NoteLink, type NotePage, type NotePart, type PageKind,
} from './note-types.ts';
import { tileIn } from './note-tiles.ts';
import { CONTROL_OR_BIDI } from './text.ts';

export * from './note-types.ts';

/** The name of a page the command makes, without `.md`; one that is there already may have another. */
export const PAGE_NAME = /^[a-z0-9][a-z0-9-]{0,59}$/;

/** Where a fact comes from: an address, or null when the line does not say. */
const SOURCE = /^(?:you|corrected|mail|calendar|web|table:[A-Za-z_][A-Za-z0-9_.]{0,127}|file:[^\s<>]{1,300}|service:[a-z0-9][a-z0-9-]{0,39}|@[a-z0-9][a-z0-9_-]{0,39}\/[pf]-[a-z0-9]{4,32})$/;

export function isSource(value: string): boolean {
  return SOURCE.test(value) || tileIn(value) !== null;
}

/**
 * Whether what comes from there was written by somebody else, whoever may change the person's own
 * tiles apart: a mail, an entry of a calendar, a web page, a connected service, a tile of another person.
 */
export function fromOthers(source: string | null): boolean {
  return source !== null && /^(?:mail|calendar|web|service:.*|(?:tile:)?@.*)$/.test(source);
}

// A file may hold anything, a long line of blanks or of brackets too: each of these reads it once. None
// begins with blanks, or lets the same blanks be taken in two ways, which would try each of them anew.
const HEAD_LINE = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/;
export const PAGE_ID = /^p-[a-z0-9]{4,32}$/;
export const FACT_ID = /^f-[a-z0-9]{4,32}$/;
const RUN = /^[A-Za-z0-9_-]{4,64}$/;
/** The person confirmed these words, which somebody else wrote. */
const OK = /^ok:[0-9a-f]{8}$/;
const okOf = (text: string): string => `ok:${noteHash(text).slice(0, 8)}`;
/** A fact's mark, at the end of one of its lines: the last one counts, any before it is text. */
const MARK = /<!--[ \t]*(f-[a-z0-9]{4,32})((?:[ \t]+[^\s<>]+){0,3})[ \t]*-->[ \t]*$/gm;
const DATE = /^(\d{4}-\d{2}-\d{2})(?::[ \t]*|[ \t]+|$)/;
/** One link, with the word that says a dependency before it. */
const LINK = /(?:\b(needs)[ \t]+)?\[\[([^[\]|\n]{1,160})(?:\|([^[\]\n]{0,400}))?\]\]/g;

const IDS = '0123456789abcdefghjkmnpqrstvwxyz';

/** A new id: `p-` for a page, `f-` for a fact, and eight random characters. */
export function newNoteId(of: 'p' | 'f'): string {
  return `${of}-${[...randomBytes(8)].map((byte) => IDS[byte % 32]).join('')}`;
}

/** The hash a change names the line, or the file, by that it was made from. */
export function noteHash(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex');
}

const HIDDEN = new RegExp(`${CONTROL_OR_BIDI.source}+`, 'g');

/** `text` as one line, at most `max` characters: what a title, a fact and the words of a link are. */
export function noteLine(text: string, max: number): string {
  return [...text.replace(HIDDEN, ' ').replace(/ {2,}/g, ' ').trim()].slice(0, max).join('').trimEnd();
}

function realDate(date: string): boolean {
  const at = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(date);
}

const kindOf = (value: string): PageKind => PAGE_KINDS.find((kind) => kind === value.trim().toLowerCase()) ?? 'topic';
const unquoted = (value: string): string => /^(["'])(.*)\1$/.exec(value.trim())?.[2] ?? value.trim();

function linksOf(text: string): NoteLink[] {
  const links: NoteLink[] = [];
  for (const [, needs, to, why] of text.matchAll(LINK)) {
    const link = { to: to!.trim().replace(/\.md$/, ''), why: noteLine(why ?? '', NOTE_LIMITS.why), needs: needs !== undefined };
    if (link.to && links.length < NOTE_LIMITS.links && !links.some((l) => l.to === link.to && l.needs === link.needs)) links.push(link);
  }
  return links;
}

/** Where `text` up to `end` ends without the blanks before it. */
function beforeBlanks(text: string, end: number): number {
  while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end -= 1;
  return end;
}

/** `text` without the links at its end, and without what stands before, between and after them: blanks and one `,` or `;`. */
function withoutLastLinks(text: string): string {
  const before = (end: number): number => {
    const at = beforeBlanks(text, end);
    return at > 0 && (text[at - 1] === ',' || text[at - 1] === ';') ? beforeBlanks(text, at - 1) : at;
  };
  let left = text.length;
  let end = before(left);
  for (const link of [...text.matchAll(LINK)].reverse()) {
    if (link.index + link[0].length !== end) break;
    left = end = before(link.index);
  }
  return text.slice(0, left);
}

function factOf(raw: string): NoteFact {
  let text = raw.replace(/^[-*][ \t]+/, '');
  let ok: string | null = null;
  const fact: NoteFact = { id: null, date: null, text: '', links: [], source: null, run: null, other: false, raw };
  const mark = [...text.matchAll(MARK)].at(-1);
  if (mark) {
    text = text.slice(0, beforeBlanks(text, mark.index)) + text.slice(mark.index + mark[0].length);
    const words = mark[2]!.trim().split(/[ \t]+/).filter(Boolean);
    fact.id = mark[1]!;
    if (words.at(-1) === 'other') fact.other = words.pop() !== undefined;
    else if (OK.test(words.at(-1) ?? '')) {
      ok = words.pop()!;
      fact.other = true;
    }
    const [source, run] = words;
    if (source !== undefined && isSource(source)) fact.source = source;
    if (run !== undefined && RUN.test(run)) fact.run = run;
  }
  const date = DATE.exec(text);
  if (date && realDate(date[1]!)) {
    fact.date = date[1]!;
    text = text.slice(date[0].length);
  }
  fact.links = linksOf(text);
  fact.text = withoutLastLinks(text)
    .replace(LINK, (_, needs: string | undefined, to: string, why: string | undefined) => `${needs ? 'needs ' : ''}${why?.trim() || to.trim()}`)
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
  // Said of these words: with others in their place it says nothing.
  if (ok !== null && ok === okOf(fact.text)) fact.confirmed = true;
  return fact;
}

/** Reads a file of notes, whatever is in it. */
export function parsePage(file: string): NotePage {
  const lines = file.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split('\n');
  const page: NotePage = { isPage: false, id: null, title: null, kind: 'topic', more: [], parts: [] };
  let at = 0;
  const end = lines[0]?.trimEnd() === '---' ? lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---') : -1;
  const head = end > 0 ? lines.slice(1, end) : [];
  // Between two rules there may be text as well: a head is lines of `key: value` only.
  if (end > 0 && head.every((line) => line.trim() === '' || HEAD_LINE.test(line))) {
    at = end + 1;
    page.isPage = true;
    for (const line of head) {
      const [, key, value] = HEAD_LINE.exec(line) ?? [];
      if (key === 'id' && page.id === null && PAGE_ID.test(unquoted(value!))) page.id = unquoted(value!);
      else if (key === 'title' && page.title === null) page.title = noteLine(unquoted(value!), NOTE_LIMITS.title) || null;
      else if (key === 'kind') page.kind = kindOf(unquoted(value!));
      else if (key !== undefined && key !== 'id' && key !== 'title') page.more.push(line.trimEnd());
    }
  }
  const seen = new Set<string>();
  let text: string[] = [];
  const flush = () => {
    // The empty lines around it are no part of it.
    let last = text.length;
    while (last > 0 && text[last - 1] === '') last -= 1;
    const first = text.findIndex((line) => line !== '');
    if (text.some((line) => line.trim() !== '')) page.parts.push({ text: text.slice(first, last).join('\n') });
    text = [];
  };
  while (at < lines.length) {
    const line = lines[at]!;
    if (!/^[-*][ \t]+\S/.test(line)) {
      text.push(line);
      at += 1;
      continue;
    }
    flush();
    // What is indented below a fact belongs to it.
    let last = at + 1;
    while (last < lines.length && /^[ \t]+\S/.test(lines[last]!)) last += 1;
    const fact = factOf(lines.slice(at, last).join('\n').trimEnd());
    if (fact.id !== null) {
      page.isPage = true;
      if (seen.has(fact.id)) fact.id = null;
      else seen.add(fact.id);
    }
    page.parts.push({ fact });
    at = last;
  }
  flush();
  return page;
}

export const factsOf = (page: NotePage): NoteFact[] => page.parts.flatMap((part) => ('fact' in part ? [part.fact] : []));

/** The words above the first fact, as one line; empty when there are none. */
export function aboutOf(page: NotePage): string {
  const first = page.parts[0];
  if (!first || !('text' in first)) return '';
  const lines = first.text.split('\n').map((line) => line.trim());
  // A heading is a title, not a sentence.
  const start = lines.findIndex((line) => line !== '' && !/^#{1,6} /.test(line));
  if (start < 0) return '';
  const end = lines.indexOf('', start);
  return noteLine(lines.slice(start, end < 0 ? undefined : end).join(' '), NOTE_LIMITS.about);
}

/** What a page is called: its title, or its first heading, or its file's name. */
export function titleOf(page: NotePage, name: string): string {
  if (page.title) return page.title;
  const first = page.parts[0];
  const heading = first && 'text' in first ? /^#{1,6} +(.+)$/m.exec(first.text)?.[1] : undefined;
  return noteLine(heading ?? '', NOTE_LIMITS.title) || noteLine(name.split('/').at(-1)!.replace(/\.txt$/, '').replace(/[-_]+/g, ' ').replace(/^./u, (c) => c.toUpperCase()), NOTE_LIMITS.title);
}

/** A fact as the line that is written for it. */
export function factLine(fact: Omit<NoteFact, 'raw'> & { id: string }): string {
  const links = fact.links.map(({ to, why, needs }) => `${needs ? 'needs ' : ''}[[${to}${why ? `|${why}` : ''}]]`);
  const text = noteLine(fact.text, NOTE_LIMITS.fact);
  const mark = [fact.id, fact.source ?? (fact.run || fact.other ? '-' : null), fact.run ?? (fact.other && fact.source ? '-' : null), fact.confirmed ? okOf(text) : fact.other ? 'other' : null].filter(Boolean);
  return ['-', fact.date ? `${fact.date}:` : null, text, ...links, `<!-- ${mark.join(' ')} -->`].filter(Boolean).join(' ');
}

/** The page as its file, each fact's line and each text as they are in it. */
export function pageText(page: NotePage): string {
  const head = page.isPage ? ['---', ...(page.id ? [`id: ${page.id}`] : []), ...(page.title ? [`title: ${page.title}`] : []), `kind: ${page.kind}`, ...page.more, '---'] : [];
  const body: string[] = [];
  page.parts.forEach((part, i) => {
    const before = page.parts[i - 1];
    // Facts stand line under line; an empty line sets text apart.
    if (before && !('fact' in part && 'fact' in before)) body.push('');
    body.push('fact' in part ? part.fact.raw : part.text);
  });
  return `${[...head, ...body].join('\n')}\n`;
}

/** The page with everything a page has: id, title and a mark at every fact. Lines that have theirs stay as they are. */
export function repaired(page: NotePage, name: string): NotePage {
  return {
    ...page,
    isPage: true,
    id: page.id ?? newNoteId('p'),
    title: titleOf(page, name),
    parts: page.parts.map((part) => {
      if (!('fact' in part) || part.fact.id !== null) return part;
      const fact = { ...part.fact, id: newNoteId('f') };
      return { fact: { ...fact, raw: factLine(fact) } };
    }),
  };
}

/** The ids that were written at more than one fact of the page: the first of them has it, and the others would get it when that one goes. */
export function repeatedIds(page: NotePage): Set<string> {
  return new Set(factsOf(page).flatMap((fact) => (fact.id === null ? ([...fact.raw.matchAll(MARK)].at(-1)?.[1] ?? []) : [])));
}

/** The page with a new fact at its end. */
export function withFact(page: NotePage, fact: Omit<NoteFact, 'raw' | 'id'>): { page: NotePage; id: string } {
  const added = { ...fact, id: newNoteId('f') };
  let last = page.parts.length;
  while (last > 0 && !('fact' in page.parts[last - 1]!)) last -= 1;
  // Below the last fact; on a page without one, below its text.
  if (last === 0) last = page.parts.length;
  const parts: NotePart[] = [...page.parts.slice(0, last), { fact: { ...added, raw: factLine(added) } }, ...page.parts.slice(last)];
  return { page: { ...page, parts }, id: added.id };
}

/** Where the fact stands on the page; `changed` when its line is another one now, `gone` when it is not there. */
export function findFact(page: NotePage, ref: FactRef): { at: number } | 'changed' | 'gone' {
  const at = page.parts.findIndex((part) => 'fact' in part && part.fact.id === ref.id && noteHash(part.fact.raw) === ref.sha);
  if (at >= 0) return { at };
  return ref.id !== null && page.parts.some((part) => 'fact' in part && part.fact.id === ref.id) ? 'changed' : 'gone';
}

/** The page with the fact at `at` changed; its links stay, and an older note keeps its form. Other words, or another source, are not confirmed. */
export function withChange(page: NotePage, at: number, change: Partial<Pick<NoteFact, 'text' | 'date' | 'source' | 'run' | 'other' | 'confirmed' | 'links'>>): NotePage {
  const part = page.parts[at];
  if (!part || !('fact' in part)) return page;
  const { confirmed, ...before } = part.fact;
  const fact = { ...before, ...(confirmed && change.text === undefined && change.source === undefined ? { confirmed } : {}), ...change };
  const raw = page.isPage
    ? factLine({ ...fact, id: fact.id ?? newNoteId('f') })
    : factLine({ ...fact, id: 'f-none' }).replace(/ <!-- [^<>]* -->$/, '');
  return { ...page, parts: page.parts.map((other, i) => (i === at ? { fact: { ...fact, raw } } : other)) };
}

/** The page without the fact at `at`. */
export function withoutFact(page: NotePage, at: number): NotePage {
  return { ...page, parts: page.parts.filter((_, i) => i !== at) };
}

/** Whether a link leads to somebody else's notes. */
export const isFar = (to: string): boolean => to.startsWith('@');

/** Finds the page of this set that a link leads to: by its file's name, by its id, or by the id of one of its facts. */
export function pageFinder<T extends { name: string; id: string | null; facts: readonly { id: string | null }[] }>(pages: readonly T[]): (to: string) => T | null {
  // Each name and id once, the first page's: a set may hold a hundred thousand links and facts.
  const found = new Map<string, T>();
  const add = (key: string | null, page: T) => {
    if (key !== null && !found.has(key)) found.set(key, page);
  };
  for (const page of pages) {
    if (!isFar(page.name) && !PAGE_ID.test(page.name) && !FACT_ID.test(page.name)) add(page.name, page);
    add(page.id, page);
    for (const fact of page.facts) add(fact.id, page);
  }
  return (to) => found.get(to) ?? null;
}

/** A file of the notes as a question or a change may name it: plain names, at most two folders deep. */
export function isNotePath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > NOTE_PATH_MAX || HIDDEN_IN_PATH.test(path)) return false;
  const parts = path.split('/');
  return parts.length <= NOTE_LIMITS.depth + 2 && parts.every((part) => part !== '' && part !== '.' && part !== '..' && part.length <= 255);
}
const HIDDEN_IN_PATH = /[\u0000-\u001f\u007f\ud800-\udfff]/u;

// --- what is to be checked ----------------------------------------------------------------------

/** The file beside the pages that holds what an assistant suggests about them. */
export const MARKS_FILE = '.check.json';
export const MARK_REASONS = ['clash', 'over', 'same'] as const;

/** A fact as it was when it was marked, or a page by its file's name; `sha` of a page that is over: it is another one once something was added. */
export type NoteRef = { fact: string; sha: string } | { page: string; sha: string | null };

export interface NoteMark {
  id: string;
  why: (typeof MARK_REASONS)[number];
  of: NoteRef[];
  says: string;
  /** The person did not follow it. */
  kept: boolean;
}

export interface NoteMarks {
  marks: NoteMark[];
  noOffer: boolean;
}

const MARK_ID = /^c-[a-z0-9]{4,32}$/;
const SHA = /^[0-9a-f]{64}$/;

export const newMarkId = (): string => newNoteId('f').replace('f-', 'c-');

function refOf(value: unknown): NoteRef | null {
  const { fact, page, sha } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  if (typeof fact === 'string' && FACT_ID.test(fact) && typeof sha === 'string' && SHA.test(sha)) return { fact, sha };
  if (typeof page === 'string' && page.length <= NOTE_PATH_MAX && (sha === null || (typeof sha === 'string' && SHA.test(sha)))) return { page, sha };
  return null;
}

/** Reads the suggestions, whatever is in the file: what is none is left out. */
export function parseMarks(file: string): NoteMarks {
  let value: unknown = null;
  try {
    value = JSON.parse(file);
  } catch {
    // No suggestions, then.
  }
  const { marks, noOffer } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const read: NoteMark[] = [];
  for (const each of Array.isArray(marks) ? marks.slice(0, 2 * NOTE_LIMITS.marks) : []) {
    const { id, why, of, says, kept } = (each && typeof each === 'object' ? each : {}) as Record<string, unknown>;
    const reason = MARK_REASONS.find((known) => known === why);
    const refs = Array.isArray(of) ? of.map(refOf) : [];
    if (typeof id !== 'string' || !MARK_ID.test(id) || !reason || refs.length !== (reason === 'over' ? 1 : 2) || refs.includes(null) || read.some((mark) => mark.id === id)) continue;
    read.push({ id, why: reason, of: refs as NoteRef[], says: typeof says === 'string' ? noteLine(says, NOTE_LIMITS.says) : '', kept: kept === true });
  }
  return { marks: read, noOffer: noOffer === true };
}

/** The suggestions as their file; past the limit the oldest go, first those that the person did not follow. */
export function marksText({ marks, noOffer }: NoteMarks): string {
  let over = marks.length - NOTE_LIMITS.marks;
  const some = marks.filter((mark) => !mark.kept || over-- <= 0);
  return `${JSON.stringify({ marks: some.slice(-NOTE_LIMITS.marks), ...(noOffer ? { noOffer } : {}) }, null, 1)}\n`;
}

const refKey = (ref: NoteRef): string => ('fact' in ref ? `${ref.fact} ${ref.sha}` : `${ref.page} ${ref.sha ?? ''}`);
/** Whether two suggestions say the same of the same notes, in whatever order. */
export const sameMark = (a: Pick<NoteMark, 'why' | 'of'>, b: Pick<NoteMark, 'why' | 'of'>): boolean => a.why === b.why && a.of.map(refKey).sort().join('\n') === b.of.map(refKey).sort().join('\n');

/** What a file of the notes has to say of itself here. */
interface CheckedFile {
  path: string;
  name: string;
  title: string;
  text: string;
  page: NotePage;
  facts: readonly NoteFact[];
}

const checkedFact = (file: CheckedFile, fact: NoteFact): CheckedNote => ({
  path: file.path, title: file.title, kind: file.page.kind, sha: noteHash(fact.raw), fact: { id: fact.id, text: fact.text, date: fact.date, source: fact.source },
});

/** The note a suggestion names, while it is what it was. */
export function markedNote(files: readonly CheckedFile[], ref: NoteRef): CheckedNote | null {
  if ('page' in ref) {
    const file = files.find((one) => one.name === ref.page && one.page.isPage);
    if (!file) return null;
    const sha = noteHash(file.text);
    return ref.sha === null || ref.sha === sha ? { path: file.path, title: file.title, kind: file.page.kind, sha, fact: null } : null;
  }
  for (const file of files) for (const fact of file.facts) if (fact.id === ref.fact && noteHash(fact.raw) === ref.sha) return checkedFact(file, fact);
  return null;
}

/** Whether somebody else wrote it, and the person has not said that it is right. */
export const isUnconfirmed = (fact: NoteFact, theirs: ReadonlySet<string> = new Set()): boolean =>
  (fact.other || fromOthers(fact.source) || theirs.has(tileIn(fact.source)?.tile ?? '')) && fact.confirmed !== true;

/** All that the person has to decide about these notes: what disagrees first, then the other suggestions, then what somebody else wrote (`theirs`: the tiles that others may change too). */
export function checksOf(files: readonly CheckedFile[], marks: readonly NoteMark[], theirs?: ReadonlySet<string>): NoteCheck[] {
  const checks: NoteCheck[] = [];
  const asked = new Set<string>();
  for (const why of MARK_REASONS) {
    for (const mark of marks) {
      if (mark.why !== why || mark.kept) continue;
      const notes = mark.of.map((ref) => markedNote(files, ref));
      if (notes.includes(null)) continue;
      checks.push({ why, id: mark.id, notes: notes as CheckedNote[], says: mark.says });
      for (const note of notes) if (note!.fact) asked.add(`${note!.path}\n${note!.sha}`);
    }
  }
  // One question about a fact is enough.
  const others = files.flatMap((file) => (file.page.isPage ? file.facts.filter((fact) => isUnconfirmed(fact, theirs)).map((fact) => checkedFact(file, fact)) : [])).filter((note) => !asked.has(`${note.path}\n${note.sha}`));
  others.sort((a, b) => ((a.fact!.date ?? '') < (b.fact!.date ?? '') ? 1 : (a.fact!.date ?? '') > (b.fact!.date ?? '') ? -1 : 0));
  return [...checks, ...others.map((note): NoteCheck => ({ why: 'other', id: null, notes: [note], says: '' }))];
}
