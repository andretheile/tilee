// What the gallery decides by itself, without a DOM, so that it can be
// tested on its own (hub/test/gallery-page.test.ts): which previews are live, which ideas fit the
// search, what a card says about an entry's script and secrets, and what of an entry the step of a
// take shows.

import { ENTRY_SCRIPT_PATTERN, PRODUCT_GALLERY, type EntryProjectView, type GalleryCardEntry, type GalleryIdea, type LibraryEntry, type LibraryFile, type ProposalState, type ProposalView } from './shared/index.ts';
import { t } from './i18n/index.ts';

/** The gallery's address: for signed-in accounts of the server, and for visitors where anyone may register. */
export const GALLERY_ROUTE = /^\/gallery\/?$/;

/** At most this many previews are live at once; the others show their title on a plain tile. */
const LIVE_PREVIEWS = 12;

/**
 * Which cards show their preview live: of those near the visible part (`near`), in the page's
 * order, at most `max`; those live already stay so first, so that scrolling a little does not load
 * a frame again (which would also lose what was changed in it).
 */
export function chooseLive(order: readonly string[], near: ReadonlySet<string>, current: readonly string[], max = LIVE_PREVIEWS): string[] {
  const kept = current.filter((id) => near.has(id) && order.includes(id)).slice(0, max);
  const chosen = new Set(kept);
  for (const id of order) {
    if (chosen.size >= max) break;
    if (near.has(id)) chosen.add(id);
  }
  // In the page's order, so that the answer does not depend on how it came about.
  return order.filter((id) => chosen.has(id));
}

/**
 * Words that say nothing about a widget, as the hub counts a search by words (hub/src/embed-api.ts,
 * FILLER; a test keeps the two the same).
 */
export const FILLER_WORDS: ReadonlySet<string> = new Set(
  (
    'a an and the for of to in on my me i you please can could would build make create want need show widget tile board some something new ' +
    'ein eine einen einem einer der die das den dem des und für fur mit mein meine meinen mir mich ich du bitte bau baue bauen mach mache machen ' +
    'zeig zeige brauche möchte will hätte gern etwas was neues neu kannst'
  ).split(' '),
);

/** The counted words of a search: as the hub's search by words takes them. */
export function searchWords(q: string): string[] {
  return [...new Set((q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !FILLER_WORDS.has(w)))];
}

/**
 * Whether an idea fits a search, which filters the ideas by their words in the page:
 * every counted word is in its title, its sentence, its request or what it needs. A search of
 * filler words alone fits every idea, as it finds no entry either.
 */
export function ideaMatches(idea: GalleryIdea, q: string): boolean {
  const words = searchWords(q);
  if (words.length === 0) return true;
  const text = [idea.title, idea.text, idea.ask, idea.needs ?? ''].join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}

/**
 * Whether a card fits a search filtered in the page (the gallery for visitors, which asks no search of
 * the hub): every counted word is in its title, its description or its tags.
 */
export function entryMatches(entry: Pick<GalleryCardEntry, 'title' | 'description' | 'tags'>, q: string): boolean {
  const words = searchWords(q);
  if (words.length === 0) return true;
  const text = [entry.title, entry.description, ...entry.tags].join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}

/**
 * Whether a card says "Needs your workspace": a tile with a script or a project, not the person's own,
 * for a board that lives on the hub. A visitor's new account starts on one (open registration never
 * makes a workspace by itself).
 */
export function needsWorkspace(entry: Pick<GalleryCardEntry, 'hasScript' | 'project'> & { mine?: boolean }, hubBoard: boolean): boolean {
  return hubBoard && !entry.mine && (entry.hasScript || entry.project !== undefined);
}

export type GalleryFilter = 'all' | 'starters' | 'people' | 'galleries' | 'ideas';

/** The entries a filter shows, in the hub's order (people's newest first, then the starters, then the galleries' ideas; or best first). */
export function entriesFor<T extends Pick<LibraryEntry, 'starter' | 'gallery'>>(filter: GalleryFilter, entries: readonly T[]): T[] {
  if (filter === 'ideas') return [];
  if (filter === 'starters') return entries.filter((e) => e.starter);
  if (filter === 'people') return entries.filter((e) => !e.starter && !e.gallery);
  if (filter === 'galleries') return entries.filter((e) => e.gallery);
  return [...entries];
}

/**
 * Where an idea of a gallery comes from, as its card says it: the
 * product's own gallery by the product's name, another by its host. Text only.
 */
export function gallerySource(gallery: { id: string; host: string | null }, appName: string): string {
  return gallery.id === 'product' ? t('From the {app} gallery', { app: appName }) : t('From the gallery at {host}', { host: gallery.host ?? '?' });
}

/**
 * The consent before one's own entry is proposed through this server's App at the gallery's host,
 * in the page's language. Its English is GALLERY_PROPOSAL_CONSENT_TEXT of its version (a test keeps
 * the two the same).
 */
export function galleryProposalConsentText(): string {
  return t(
    "I give this tile's code, its example data, the texts I wrote for its card and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. Anyone may copy, change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a maintainer decides, and my handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.",
  );
}

/**
 * The sentence the consent adds for a tile that runs a project of packages of the person's workspace,
 * in the page's language: which project, its main package and version, how many packages and the
 * hosts. Its English is GALLERY_PROJECT_CONSENT_TEXT (a test keeps the two the same).
 */
export function galleryProjectConsentText(project: Pick<EntryProjectView, 'name' | 'package' | 'version' | 'packages' | 'hosts'>): string {
  return t(
    'With it I give the project {name} to everyone under the same licence: its lock, which names the package {package} at version {version} and every package from PyPI it installs (in all: {n}), each with its hashes, the hosts it may reach: {hosts}, and, when its folder goes with the tile, its purpose as I wrote it here.',
    { name: project.name, package: project.package, version: project.version, n: project.packages.length, hosts: project.hosts.join(', ') },
  );
}

/** Where a proposal for everyone stands, in one sentence for its person and the administrators; `deciding`: the reader is an administrator, who decides a waiting one. */
export function proposalStateText(state: ProposalState, deciding: boolean): string {
  switch (state) {
    case 'waiting':
      return deciding ? t('Proposed for everyone: it waits for you to send it or decline it.') : t('Proposed for everyone: it waits for this server’s administrator.');
    case 'sending':
      return t('Being sent to the gallery.');
    case 'sent':
      return t('Proposed at the gallery: a maintainer there decides.');
    case 'merged':
      return t('In the gallery for everyone.');
    case 'closed':
      return t('Not taken: the gallery closed the proposal.');
    case 'declined':
      return t('Not taken: this server’s administrator did not send it.');
    case 'refused':
      return t('Not taken: it does not pass the gallery’s check as it is now.');
  }
}

/** Whether the person may propose the entry (again): no proposal of it is open. */
export function proposalOpen(proposal: ProposalView | null | undefined): boolean {
  return !!proposal && (proposal.state === 'waiting' || proposal.state === 'sending' || proposal.state === 'sent');
}

/**
 * What the builder is asked when a contribution's page loads scripts without an exact version or
 * their hash: to change the copy, by the widget's name alone. manual/library.md says how.
 */
export function pinRequest(name: string): string {
  return t('Change the gallery copy offers/{name}/ so that it can be shared with everyone: give every script it loads from a CDN an exact version, and integrity with crossorigin="anonymous" (manual/library.md says how).', { name });
}

/** Whether a fault of a contribution is one the builder can fix by pinning and hashing what the page loads. */
export function isPinFault(problem: { messageSaid?: { code: string } | null }): boolean {
  const code = problem.messageSaid?.code ?? '';
  return code === 'gallery.problem.page.unpinned' || code === 'gallery.problem.page.unhashed' || code === 'gallery.problem.page.imports';
}

export function ideasFor(filter: GalleryFilter, ideas: readonly GalleryIdea[], q: string): GalleryIdea[] {
  if (filter !== 'all' && filter !== 'ideas') return [];
  return ideas.filter((idea) => ideaMatches(idea, q));
}

/**
 * Whether a take of this entry needs the step first: another person's entry, with a script
 * or without, whose page was written by them and can pass on what is put into it. A starter and
 * the asker's own entry need none.
 */
export function needsTakeStep(entry: Pick<LibraryEntry, 'starter' | 'mine' | 'project'>): boolean {
  // An entry that goes with a project of packages shows what will be installed, to its owner too.
  return !entry.starter && (!entry.mine || entry.project !== undefined);
}

/** Whether one's own entry can be shared with everyone: one's own offer, not an idea of a gallery. */
export function canShareWithEveryone(entry: Pick<LibraryEntry, 'mine' | 'starter' | 'gallery'>): boolean {
  return entry.mine && !entry.starter && !entry.gallery;
}

/** Whether the step shows a script too and the take says `"script": "seen"`: another person's entry with a script. */
export function needsScriptStep(entry: Pick<LibraryEntry, 'hasScript' | 'starter' | 'mine' | 'project'>): boolean {
  return entry.hasScript && needsTakeStep(entry);
}

/**
 * What an entry or an idea with instructions for the assistant (its playbook.md) says of them: an idea
 * of the gallery shared with everyone brings them with the person's yes at the take, unless the board
 * lives on the hub; any other take leaves them out, and an entry of this server's gallery passes them
 * on only through the gallery shared with everyone. Null for one without.
 */
export function playbookSentence(entry: Pick<LibraryEntry, 'playbook' | 'gallery'>, onHub: boolean): string | null {
  if (!entry.playbook) return null;
  if (entry.gallery?.id === PRODUCT_GALLERY) {
    return onHub
      ? t('It comes without the instructions for the assistant its maker wrote for it: a board without a workspace has no assistant to follow them.')
      : t('It comes with instructions for your assistant, reviewed in the gallery shared with everyone. You read them when you take it and decide whether your assistant follows them.');
  }
  return entry.gallery
    ? t('It comes without the instructions for the assistant its maker wrote for it.')
    : t('It comes without the instructions for the assistant its maker wrote for it: those come only through the gallery shared with everyone.');
}

/** The page of an entry, as the step offers to read it. */
export function pageFile(files: readonly LibraryFile[]): LibraryFile | undefined {
  return files.find((f) => f.path === 'index.html');
}

/** The scripts of an entry, as the script step shows them: `refresh.*`, `connect.*` and `job.*`, in the hub's order. */
export function scriptFiles(files: readonly LibraryFile[]): LibraryFile[] {
  return files.filter((f) => ENTRY_SCRIPT_PATTERN.test(f.path));
}

/** Of the secrets an entry's script declares, those the taker has set already: the script gets them from its first run. */
export function secretsItGets(wanted: readonly string[], set: readonly string[]): string[] {
  const have = new Set(set);
  return wanted.filter((name) => have.has(name));
}

/** Text as lines, for showing a file with its line numbers. A last empty line after a final newline is no line. */
export function linesOf(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * The consent to offering a widget, in the page's language, shown in the tile's Share dialog. Its English is
 * LIBRARY_CONSENT_TEXT of its version (a test keeps the two the same): a new text is a new version.
 */
export function consentText(): string {
  return t(
    "I offer this tile's code, its description, the example data shown here and my display name to the other users of this server. My own data and my secrets are not included. Others may copy and change it. I can withdraw the offer later; copies others already took stay with them.",
  );
}

/**
 * What the Share dialog asks the builder for, as a message of the person's: to prepare the copy. It
 * names the widget by its name alone, as everything the page writes for a builder does.
 */
export function prepareRequest(name: string): string {
  return t('Prepare my tile widgets/{name}/ for the gallery.', { name });
}

/** And to change a copy that cannot be offered as it is. */
export function fixRequest(name: string): string {
  return t('Change the gallery copy offers/{name}/ so that it can be offered: its check lists what is wrong with it.', { name });
}

/** "Start from this" in the gallery, into the builder's input: the copy by its name. */
export function changeRequest(widget: string): string {
  return t('Change {name}: ', { name: widget });
}

/**
 * Characters that hide text or change its direction, which a view of a file shows as their code
 * points: controls but the tab and line ends, the soft hyphen, the bidi marks,
 * embeddings, overrides and isolates, the zero-width ones, the separators of lines and paragraphs,
 * invisible operators, fillers that look like nothing, the byte order mark and the tag characters.
 */
const HIDING = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F]/g;

/** Text as it is, cut where such a character stands; each of those as `U+XXXX`. */
export function visibleSegments(text: string): (string | { code: string })[] {
  const out: (string | { code: string })[] = [];
  let last = 0;
  for (const match of text.matchAll(HIDING)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    out.push({ code: `U+${match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` });
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Whose tile it is, said wherever another person's widget comes onto the person's board: a take of their
 * entry, an update of it, and putting their shared widget on one's board. "Comes from", not "made by":
 * they may have taken it from somebody else. "May see": a tile's page can pass on what is typed into it,
 * and what an editor writes into a shared tile is its owner's data.
 */
export function othersPageSentence(name: string): string {
  return t('This tile comes from {name}, who may see what you type into it. Only add it if you trust them.', { name });
}

/**
 * The same for an idea of a gallery: its page was written by someone outside
 * this server, by the name they gave or by none.
 */
export function outsidePageSentence(credit: string): string {
  return credit
    ? t('This tile comes from {name}, outside this server, who may see what you type into it. Only add it if you trust them.', { name: credit })
    : t('This tile comes from someone outside this server, who may see what you type into it. Only add it if you trust them.');
}
