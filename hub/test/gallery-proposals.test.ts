// Proposing one's own tile to the product's gallery on a hub with an account at the gallery's host:
// the person proposes, the administrator sends, declines or merges, and the hub talks to a stand-in
// of the host on this machine (github-stand-in.ts), which keeps every request. What lands at the host,
// in which requests, and what each side sees; the host's failures and the hub's bounds; the token in
// no line, answer, event or file of the hub; and a hub without the account, which shares nothing with everyone.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { loadConfig } from '../src/config.ts';
import { GALLERY_API } from '../src/gallery-host.ts';
import { PROPOSAL_LIMITS } from '../src/gallery-proposals.ts';
import type { HubOptions } from '../src/hub.ts';
import {
  GALLERY_PROPOSAL_CONSENT_VERSION,
  LIBRARY_CONSENT_VERSION,
  type AdminProposal,
  type AdminProposalFull,
  type ContributionResponse,
  type LibraryEntry,
  type LibraryEntryFull,
  type NoticesResponse,
  type PreparedOffer,
  type ProposalsResponse,
  type ProposalView,
} from '../src/shared/types.ts';
import { Database } from '../src/sqlite-db.ts';
import { GitHubStandIn, STAND_IN_APP_ID, STAND_IN_LOGIN, testAppKeys } from './github-stand-in.ts';
import { idFor, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
let standIn: GitHubStandIn | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await world?.hub.context.server?.proposals?.settled();
  await world?.close();
  world = null;
  await standIn?.close();
  standIn = null;
});
afterAll(removeTempDirs);

const PAGE = '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;color:var(--board-fg);background:var(--board-surface)}</style></head><body><p id="v">–</p><script>board.onData((d) => { document.getElementById("v").textContent = d && d.count !== undefined ? String(d.count) : "–"; });</script></body></html>\n';

function files(title = 'Tally') {
  return [
    { path: 'index.html', content: PAGE },
    { path: 'widget.json', content: `${JSON.stringify({ version: 1, title, description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1 }, null, 2)}\n` },
    { path: 'example.json', content: '{ "count": 3 }\n' },
  ];
}

/** What the person types, with words that must never reach the pull request. */
const TYPED = {
  consent: GALLERY_PROPOSAL_CONSENT_VERSION,
  name: 'tap-tally',
  credit: 'Alice Typedcredit',
  version: 1,
  entryVersion: 1,
  en: { title: 'Typedtitle tally', description: 'Typeddescription: counts what you tap, for everyone.' },
  de: { title: 'Getippte Liste', description: 'Getippte Beschreibung: zählt, was du antippst.' },
  tags: ['counter'],
};
const TYPED_WORDS = ['Typedcredit', 'Typedtitle', 'Typeddescription', 'Getippte'];

/** Every answer the tests read, to search for the token afterwards. */
const answers: string[] = [];

async function api<T = any>(w: World, method: string, url: string, init: Parameters<World['api']>[2] = {}) {
  const got = await w.api<T>(method, url, init);
  answers.push(got.text);
  return got;
}

/** A key pair made for the test, the private key in its file as the App's key file is. */
async function appKey(): Promise<{ file: string; pem: string; publicKey: ReturnType<typeof testAppKeys>['publicKey'] }> {
  const keys = testAppKeys();
  const file = path.join(await tempDir('gallery-app-key-'), 'gallery-app-key.pem');
  fs.writeFileSync(file, keys.privatePem, { mode: 0o600 });
  return { file, pem: keys.privatePem, publicKey: keys.publicKey };
}

/** The hub with the App at a stand-in, as the tests set it. */
async function withApp(): Promise<{ host: GitHubStandIn; pem: string; galleryAccount: { appId: string; keyFile: string; apiUrl: string; owner: string; repo: string } }> {
  const key = await appKey();
  standIn = await GitHubStandIn.start(key.publicKey);
  return { host: standIn, pem: key.pem, galleryAccount: { appId: STAND_IN_APP_ID, keyFile: key.file, apiUrl: standIn.url, owner: standIn.owner, repo: standIn.repo } };
}

/** The secrets of a test: the key's text, every JWT the hub signed and every installation token it got. */
function secretsOf(host: GitHubStandIn, pem: string): string[] {
  const keyBody = pem.split('\n').filter((l) => l && !l.startsWith('-----'));
  const bearers = host.seen.map((r) => /^Bearer (.+)$/.exec(r.headers.authorization ?? '')?.[1]).filter((b): b is string => !!b);
  return [...new Set([...keyBody.slice(1, -1), ...bearers, ...host.issued.keys()])];
}

interface Setup {
  w: World;
  host: GitHubStandIn;
  pem: string;
  hubHost: string;
  admin: EventStream;
  person: EventStream;
}

/** A hub with the account at the stand-in, alice and bob, and ruth its administrator. */
async function setUp(options: HubOptions = {}): Promise<Setup> {
  const { host, pem, galleryAccount } = await withApp();
  world = await createWorld({
    config: { admins: ['ruth'], galleryAccount },
    galleryHost: { limits: { requestMs: 1500, answerBytes: 64 * 1024 } },
    ...options,
  });
  const w = world;
  for (const handle of ['alice', 'bob', 'ruth']) w.addUser(handle);
  return { w, host, pem, hubHost: new URL(w.hub.config.publicOrigin).host, admin: await w.shell('ruth'), person: await w.shell('alice') };
}

/** alice offers a widget to her hub's library. */
async function offer(w: World, widget: string, copy = files()): Promise<LibraryEntryFull> {
  expect((await w.api('PUT', `/api/workspace/offers/${widget}`, { token: 'alice', body: { commit: 'abc1234', files: copy, hash: 'a'.repeat(64) } })).status).toBe(200);
  const shown = await w.api<PreparedOffer>('GET', `/api/library/prepared/${widget}`, { as: 'alice' });
  expect(shown.body.problems).toEqual([]);
  const made = await w.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget, consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

/** The folder made and looked at, then proposed, as the page does it. */
async function propose(w: World, entry: string, typed: Partial<typeof TYPED> = {}): Promise<{ status: number; body: any }> {
  const made = await api<ContributionResponse>(w, 'POST', `/api/library/${entry}/contribution`, { as: 'alice', body: { ...TYPED, ...typed } });
  expect(made.status, made.text).toBe(201);
  return api(w, 'POST', `/api/library/${entry}/proposal`, { as: 'alice', body: { ...TYPED, ...typed, hash: made.body.hash } });
}

async function proposed(w: World, entry: string, typed: Partial<typeof TYPED> = {}): Promise<ProposalView> {
  const got = await propose(w, entry, typed);
  expect(got.status, JSON.stringify(got.body)).toBe(201);
  return got.body.proposal as ProposalView;
}

async function adminList(w: World): Promise<ProposalsResponse> {
  const got = await api<ProposalsResponse>(w, 'GET', '/api/admin/proposals', { as: 'ruth' });
  expect(got.status, got.text).toBe(200);
  return got.body;
}

async function adminOne(w: World, id: string): Promise<AdminProposal> {
  return (await adminList(w)).proposals.find((p) => p.id === id)!;
}

async function send(w: World, id: string) {
  return api(w, 'POST', `/api/admin/proposals/${id}/send`, { as: 'ruth' });
}

/** alice's own entry as her library shows it, with its proposal. */
async function mine(w: World, entry: string): Promise<LibraryEntry> {
  const got = await api<{ entries: LibraryEntry[] }>(w, 'GET', '/api/library', { as: 'alice' });
  return got.body.entries.find((e) => e.id === entry)!;
}

const rowsOf = (w: World, sql: string, ...args: (string | number | null)[]): Record<string, unknown>[] => {
  const db = new Database(path.join(w.dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    return db.prepare(sql).all(...args) as Record<string, unknown>[];
  } finally {
    db.close();
  }
};

const write = (w: World, sql: string, ...args: (string | number | null)[]): void => {
  const db = new Database(path.join(w.dataDir, 'hub.sqlite'));
  try {
    db.prepare(sql).run(...args);
  } finally {
    db.close();
  }
};

const proposals = (w: World) => w.hub.context.server!.proposals!;

describe('a person proposes, the administrator sends', () => {
  it('nothing leaves the hub until the send; the send puts exactly the files at tiles/<name>/ in one branch, commit and pull request by the account, naming the person by handle and nothing they typed', async () => {
    const { w, host, hubHost, admin, person } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    expect(view).toMatchObject({ state: 'waiting', name: 'tap-tally', version: 1, link: null });
    // Both pages hear of it, by the library event.
    await admin.waitFor((e) => e.event === 'library');
    await person.waitFor((e) => e.event === 'library');
    expect(host.writes()).toEqual([]);
    expect((await mine(w, entry.id)).proposal).toMatchObject({ id: view.id, state: 'waiting' });
    // The administrator's list and the opened proposal with its files and preview.
    const listed = await adminOne(w, view.id);
    expect(listed).toMatchObject({ handle: 'alice', title: 'Typedtitle tally', state: 'waiting', entry: entry.id, consent: GALLERY_PROPOSAL_CONSENT_VERSION });
    const opened = await api<AdminProposalFull>(w, 'GET', `/api/admin/proposals/${view.id}`, { as: 'ruth' });
    expect(opened.body.files.map((f) => f.path)).toEqual(['idea.json', 'index.html', 'widget.json', 'example.json']);
    expect(opened.body.preview).toMatch(/^http:\/\/localhost:4401\//);
    expect(opened.body.example).toEqual({ count: 3 });
    const frozen = opened.body.files;

    const fetches = vi.spyOn(globalThis, 'fetch');
    const sent = await send(w, view.id);
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.proposal).toMatchObject({ state: 'sent', link: `https://github.com/${host.owner}/${host.repo}/pull/1`, replaces: null });
    // Every request with the token went to the host's API and nowhere else.
    for (const [url, init] of fetches.mock.calls) {
      if (new Headers((init as RequestInit | undefined)?.headers).has('authorization')) expect(String(url).startsWith(`${host.url}/`)).toBe(true);
    }
    // The requests of a send, in their order: no git, one tree, one commit, one branch, one pull request.
    const repo = `/repos/${host.owner}/${host.repo}`;
    const branch = `tile-tap-tally-v1-${listed.hash.slice(0, 12)}`;
    expect(host.seen.map((r) => `${r.method} ${r.path}`)).toEqual(
      expect.arrayContaining([
        'GET /app',
        `GET ${repo}/installation`,
        'POST /app/installations/77/access_tokens',
        `GET ${repo}/git/ref/heads/main`,
        `GET ${repo}/contents/tiles/tap-tally/idea.json?ref=${host.refs.get('main')}`,
        `GET ${repo}/contents/games/tap-tally/idea.json?ref=${host.refs.get('main')}`,
        `GET ${repo}/git/ref/heads/${branch}`,
        `POST ${repo}/git/trees`,
        `POST ${repo}/git/commits`,
        `POST ${repo}/git/refs`,
        `GET ${repo}/pulls?state=open&head=${encodeURIComponent(`${host.owner}:${branch}`)}`,
        `POST ${repo}/pulls`,
      ]),
    );
    expect(host.writes().map((r) => `${r.method} ${r.path}`)).toEqual([`POST ${repo}/git/trees`, `POST ${repo}/git/commits`, `POST ${repo}/git/refs`, `POST ${repo}/pulls`]);
    // The App speaks with a JWT for its own calls, with an installation token for the repository's.
    for (const r of host.seen) {
      const app = r.path === '/app' || r.path === `${repo}/installation` || r.path.startsWith('/app/installations/');
      if (app) expect(r.headers.authorization).toMatch(/^Bearer eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/);
      else expect(host.issued.has(r.headers.authorization!.slice('Bearer '.length))).toBe(true);
    }
    expect(host.jwts.length).toBeGreaterThan(0);
    for (const jwt of host.jwts) {
      expect(jwt.valid).toBe(true);
      expect(jwt.header).toEqual({ alg: 'RS256', typ: 'JWT' });
      expect(Object.keys(jwt.claims).sort()).toEqual(['exp', 'iat', 'iss']);
      expect(jwt.claims.iss).toBe(STAND_IN_APP_ID);
      expect((jwt.claims.exp as number) - (jwt.claims.iat as number)).toBeLessThanOrEqual(600);
      expect(jwt.claims.iat as number).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) - 55);
    }
    // The installation token is asked for once, for the one repository and the two permissions alone.
    expect(host.tokenRequests().map((r) => r.body)).toEqual([{ repositories: ['tilee-gallery'], permissions: { contents: 'write', pull_requests: 'write' } }]);
    // Exactly the frozen files at tiles/tap-tally/, and no other path changed.
    const main = host.files('main');
    const theirs = host.files(branch);
    expect(Object.keys(theirs).filter((p) => !(p in main) || main[p] !== theirs[p])).toEqual(frozen.map((f) => `tiles/tap-tally/${f.path}`).sort());
    expect(Object.keys(main).filter((p) => !(p in theirs))).toEqual([]);
    for (const f of frozen) expect(theirs[`tiles/tap-tally/${f.path}`]).toBe(f.content);
    // The account is author and committer: no other is named in the commit.
    const commitBody = host.writes().find((r) => r.path.endsWith('/git/commits'))!.body as Record<string, unknown>;
    expect(Object.keys(commitBody).sort()).toEqual(['message', 'parents', 'tree']);
    const commit = host.commits.get(host.refs.get(branch)!)!;
    expect(commit.author).toBe(STAND_IN_LOGIN);
    expect(commit.parents).toEqual([host.refs.get('main')]);
    // The texts: the handle as plain text, the hub's host, safe parts only.
    const pull = host.pulls[0]!;
    expect(host.pulls).toHaveLength(1);
    expect(pull).toMatchObject({ head: branch, base: 'main', title: 'tiles/tap-tally: version 1' });
    expect(pull.body).toContain(`Proposed by \`alice\` on \`${hubHost}\``);
    expect(commit.message).toContain(`Proposed by alice on ${hubHost}.`);
    for (const text of [pull.title, pull.body, commit.message, branch]) {
      expect(text).not.toContain('@');
      for (const word of TYPED_WORDS) expect(text).not.toContain(word);
      expect(text).not.toContain('Alice Example');
    }
    // Both see the link.
    expect((await mine(w, entry.id)).proposal).toMatchObject({ state: 'sent', link: 'https://github.com/andretheile/tilee-gallery/pull/1' });
    expect(await adminOne(w, view.id)).toMatchObject({ state: 'sent', link: 'https://github.com/andretheile/tilee-gallery/pull/1' });
    expect(w.log).toContain(`gallery.proposal-sent ${view.id} pull 1`);
  });

  it('a tile with instructions for the assistant brings them at tiles/<name>/playbook.md, and the pull request says so with their size', async () => {
    const { w, host } = await setUp();
    const playbook = '# Tally\n\nThe tile counts taps. Answer with the count.\n';
    const entry = await offer(w, 'tally', [...files(), { path: 'playbook.md', content: playbook }]);
    const view = await proposed(w, entry.id);
    expect((await send(w, view.id)).status).toBe(200);
    const theirs = host.files(host.pulls[0]!.head);
    expect(theirs['tiles/tap-tally/playbook.md']).toBe(playbook);
    expect(host.pulls[0]!.body).toContain(`- It brings instructions for the assistant: \`tiles/tap-tally/playbook.md\`, ${Buffer.byteLength(playbook)} bytes. The assistant of everyone who takes the tile follows them: read them as instructions.`);
    // Without them, the pull request says nothing of them.
    const other = await offer(w, 'plain', files('Plain'));
    const plain = await proposed(w, other.id, { name: 'plain-tally' });
    expect((await send(w, plain.id)).status).toBe(200);
    expect(host.pulls[1]!.body).not.toContain('instructions for the assistant');
  });

  it('replacing a lower version leaves nothing of it; the same or a higher version at the gallery is not sent and the administrator is told it', async () => {
    const { w, host } = await setUp();
    host.seed({ 'README.md': '# Ideas\n', 'tiles/tap-tally/idea.json': '{ "version": 1 }\n', 'tiles/tap-tally/index.html': 'old', 'tiles/tap-tally/old.css': 'old', 'tiles/tap-tally/parts/a.js': 'old', 'tiles/other/idea.json': '{ "version": 4 }\n' });
    const entry = await offer(w, 'tally');
    // A first proposal is version 1, which the gallery has: its send fails, and the person is told the version it has.
    const first = await proposed(w, entry.id);
    expect(first.version).toBe(1);
    expect((await send(w, first.id)).body.failure).toMatchObject({ code: 'version', detail: '1' });
    expect((await mine(w, entry.id)).proposal).toMatchObject({ id: first.id, state: 'waiting', galleryHas: 1 });
    expect((await mine(w, entry.id)).proposalCard).toMatchObject({ name: 'tap-tally', nameFixed: false, version: 2 });
    // Proposed again, as version 2 by itself: it replaces the one that waits.
    expect((await propose(w, entry.id, { version: 1 })).body.error.code).toBe('version');
    const view = await proposed(w, entry.id, { version: 2 });
    expect((await adminList(w)).proposals.map((p) => p.id)).toEqual([view.id]);
    const sent = await send(w, view.id);
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.proposal.replaces).toBe(1);
    const theirs = host.files(host.pulls[0]!.head);
    expect(Object.keys(theirs).filter((p) => p.startsWith('tiles/tap-tally/'))).toEqual(['tiles/tap-tally/example.json', 'tiles/tap-tally/idea.json', 'tiles/tap-tally/index.html', 'tiles/tap-tally/widget.json']);
    expect(theirs['tiles/other/idea.json']).toBe('{ "version": 4 }\n');
    expect(theirs['README.md']).toBe('# Ideas\n');
    expect(host.pulls[0]!.body).toContain('version 2, replacing version 1');
    expect(host.pulls[0]!.title).toBe('tiles/tap-tally: version 2');

    // The gallery has version 2 now (merged); another entry proposed under the same name, as version 1, is not sent.
    host.mergePull(1);
    const entry2 = await offer(w, 'tally2');
    const again = await proposed(w, entry2.id);
    const before = host.writes().length;
    const refused = await send(w, again.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('send_failed');
    expect(refused.body.failure).toMatchObject({ code: 'version', detail: '2' });
    expect(refused.body.proposal.state).toBe('waiting');
    expect(host.writes().length).toBe(before);
    expect((await adminOne(w, again.id)).failure).toMatchObject({ code: 'version', detail: '2' });
    expect((await mine(w, entry2.id)).proposalCard?.version).toBe(3);
  });

  it('a new version of a game goes where the gallery has it, in games/, and leaves nothing of the old one there and nothing in tiles/', async () => {
    const { w, host } = await setUp();
    host.seed({ 'README.md': '# Ideas\n', 'games/tap-tally/idea.json': '{ "version": 1 }\n', 'games/tap-tally/index.html': 'old', 'games/tap-tally/old.css': 'old', 'tiles/other/idea.json': '{ "version": 4 }\n' });
    const entry = await offer(w, 'tally');
    expect((await send(w, (await proposed(w, entry.id)).id)).body.failure).toMatchObject({ code: 'version', detail: '1' });
    const sent = await send(w, (await proposed(w, entry.id, { version: 2 })).id);
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.proposal.replaces).toBe(1);
    const theirs = host.files(host.pulls[0]!.head);
    expect(Object.keys(theirs).filter((p) => p.includes('tap-tally')).sort()).toEqual(['example.json', 'idea.json', 'index.html', 'widget.json'].map((f) => `games/tap-tally/${f}`));
    expect(host.pulls[0]!.title).toBe('games/tap-tally: version 2');
    expect(host.pulls[0]!.body).toContain('- Tile: `games/tap-tally/`, version 2, replacing version 1');
    expect(host.pulls[0]!.body).not.toContain('tiles/tap-tally');
  });

  it('a new version of an idea the gallery took: the card from last time, its name kept, its version one up; one proposed while the last is sent replaces it, which is closed at the gallery at the send, without a notice; a send that fails for its version is the person\'s problem', async () => {
    const { w, host } = await setUp();
    host.seed({ 'README.md': '# Ideas\n' });
    let n = 0;
    /** alice offers the next version of her tile, as the page does after the builder made a new copy. */
    const offerAgain = async (title: string): Promise<LibraryEntryFull> => {
      n += 1;
      expect((await w.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1234', files: files(title), hash: String(n).repeat(64).slice(0, 64) } })).status).toBe(200);
      const shown = await w.api<PreparedOffer>('GET', '/api/library/prepared/tally', { as: 'alice' });
      const made = await w.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
      expect(made.status, made.text).toBe(201);
      return made.body;
    };
    const first = await offerAgain('Tally');
    expect((await mine(w, first.id)).proposalCard).toBeNull();
    const v1 = await proposed(w, first.id);
    expect((await send(w, v1.id)).status).toBe(200);
    expect((await api(w, 'POST', `/api/admin/proposals/${v1.id}/merge`, { as: 'ruth' })).status).toBe(200);
    // Last time's card, the name the gallery took it by, and the next version.
    const second = await offerAgain('Tally two');
    expect((await mine(w, second.id)).proposalCard).toEqual({ name: 'tap-tally', nameFixed: true, version: 2, credit: TYPED.credit, en: TYPED.en, de: TYPED.de });
    const renamed = await propose(w, second.id, { name: 'tap-tally-two', version: 2, entryVersion: 2 });
    expect(renamed.status).toBe(409);
    expect(renamed.body).toMatchObject({ error: { code: 'name_fixed' }, card: { name: 'tap-tally', version: 2 } });
    expect((await propose(w, second.id, { version: 3, entryVersion: 2 })).body.error.code).toBe('version');
    const v2 = await proposed(w, second.id, { version: 2, entryVersion: 2 });
    expect((await send(w, v2.id)).status).toBe(200);
    expect(host.pulls.map((p) => [p.number, p.state])).toEqual([[1, 'closed'], [2, 'open']]);
    // Offered again while version 2 is open at the gallery: the new one is version 2 too, and replaces it once sent.
    const third = await offerAgain('Tally three');
    expect((await mine(w, third.id)).proposalCard?.version).toBe(2);
    const v2again = await proposed(w, third.id, { version: 2, entryVersion: 3 });
    expect((await mine(w, third.id)).proposal).toMatchObject({ id: v2again.id, state: 'waiting', entryVersion: 3 });
    expect((await adminOne(w, v2.id)).state).toBe('sent');
    expect((await send(w, v2again.id)).status).toBe(200);
    expect(host.pulls.map((p) => [p.number, p.state])).toEqual([[1, 'closed'], [2, 'closed'], [3, 'open']]);
    expect(host.refs.has(host.pulls[1]!.head)).toBe(false);
    expect(rowsOf(w, 'SELECT id, state, replaced_by FROM gallery_proposals WHERE id = ?', v2.id)).toEqual([{ id: v2.id, state: 'closed', replaced_by: v2again.id }]);
    const notices = async () => (await api<NoticesResponse>(w, 'GET', '/api/notices', { as: 'alice' })).body.notices;
    expect((await notices()).filter((x) => x.kind === 'proposal').map((x) => x.key)).toEqual([`proposal:${v1.id}:merged`]);
    // The gallery took version 2 meanwhile, at the host: the next send of a version 2 fails, and the person is told.
    host.mergePull(3);
    const fourth = await offerAgain('Tally four');
    const late = await proposed(w, fourth.id, { version: 2, entryVersion: 4 });
    expect((await send(w, late.id)).body.failure).toMatchObject({ code: 'version', detail: '2' });
    const failed = (await notices()).filter((x) => x.kind === 'proposal-failed');
    expect(failed).toMatchObject([{ group: 'problems', proposal: late.id, title: TYPED.en.title, has: 2, tile: null, dismissable: true }]);
    expect((await mine(w, fourth.id)).proposalCard?.version).toBe(3);
  });

  it('judges the folder again at sending: one that fails the check now is refused, nothing is sent, and the person sees why', async () => {
    const { w, host } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    const galleries = w.hub.context.server!.galleries;
    const judged = vi.spyOn(galleries, 'judgeFolder').mockImplementationOnce(async (input) => ({
      name: input.name,
      version: 1,
      ok: false,
      problems: [{ file: 'index.html', line: 1, reason: 'external_script', message: 'the page loads a script from elsewhere' }],
      card: null,
      files: [],
      ideaJson: '',
      example: null,
      hasScript: true,
      contacts: [],
      wantsSecrets: [],
      size: 0,
    }) as never);
    const sent = await send(w, view.id);
    expect(judged).toHaveBeenCalledTimes(1);
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.proposal).toMatchObject({ state: 'refused', problems: [{ reason: 'external_script' }] });
    expect(host.writes()).toEqual([]);
    expect(host.seen).toEqual([]);
    expect((await mine(w, entry.id)).proposal).toMatchObject({ state: 'refused', problems: [{ file: 'index.html', reason: 'external_script' }] });
    // It can be proposed again; the refused one goes then.
    const again = await proposed(w, entry.id);
    expect(rowsOf(w, 'SELECT id, state FROM gallery_proposals')).toEqual([{ id: again.id, state: 'waiting' }]);
  });
});

describe('the host fails', () => {
  type Case = { name: string; arrange: (host: GitHubStandIn) => void; code: string; status?: number | null };
  const slow = (ms: number) => (_req: unknown, res: import('node:http').ServerResponse) => void setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end('{}'), ms);
  const cases: Case[] = [
    { name: 'a refused key (another App’s id)', arrange: (h) => (h.appId = '9999'), code: 'token', status: 401 },
    { name: 'an App without the permission to write', arrange: (h) => (h.permissions = { contents: 'read', pull_requests: 'read', metadata: 'read' }), code: 'token', status: 403 },
    { name: 'a missing repository', arrange: (h) => (h.repositoryThere = false), code: 'repository', status: 404 },
    { name: 'an App not installed on the repository', arrange: (h) => (h.installed = false), code: 'repository', status: 404 },
    { name: 'a redirect', arrange: (h) => h.hostile((m, p) => p === '/app', (_q, res) => res.writeHead(302, { location: 'https://example.org/elsewhere' }).end()), code: 'redirect', status: 302 },
    { name: 'a slow answer', arrange: (h) => h.hostile((m, p) => m === 'POST' && p.endsWith('/git/commits'), slow(4000)), code: 'timeout' },
    { name: 'an answer that is too large', arrange: (h) => h.hostile((m, p) => p.endsWith('/git/ref/heads/main'), (_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: { sha: 'a'.repeat(40) }, pad: 'x'.repeat(200 * 1024) }))), code: 'too_large', status: 200 },
    { name: 'an answer that is not JSON', arrange: (h) => h.hostile((m, p) => p.endsWith('/git/ref/heads/main'), (_q, res) => res.writeHead(200).end('<html>')), code: 'invalid' },
  ];
  for (const c of cases) {
    it(`${c.name}: the proposal waits again with the failure as one code and status, nothing stalls, and the next send goes through`, async () => {
      const { w, host } = await setUp();
      const entry = await offer(w, 'tally');
      const view = await proposed(w, entry.id);
      const fetches = vi.spyOn(globalThis, 'fetch');
      c.arrange(host);
      const started = Date.now();
      const failed = await send(w, view.id);
      expect(Date.now() - started).toBeLessThan(4000);
      expect(failed.status, failed.text).toBe(409);
      expect(failed.body.error.code).toBe('send_failed');
      expect(failed.body.failure.code).toBe(c.code);
      if (c.status !== undefined) expect(failed.body.failure.status).toBe(c.status);
      expect(failed.body.proposal.state).toBe('waiting');
      expect(host.pulls).toEqual([]);
      // Nothing went anywhere but the host's API: a redirect is never followed.
      expect(fetches.mock.calls.every(([url]) => String(url).startsWith(`${host.url}/`))).toBe(true);
      if (c.code === 'token' || c.code === 'repository') expect((await adminList(w)).account.failure).toMatchObject({ code: c.code, status: c.status });
      host.appId = STAND_IN_APP_ID;
      host.permissions = { contents: 'write', pull_requests: 'write', metadata: 'read' };
      host.repositoryThere = true;
      host.installed = true;
      host.clearHostile();
      const sent = await send(w, view.id);
      expect(sent.status, sent.text).toBe(200);
      expect(host.pulls).toHaveLength(1);
      expect(host.writes().filter((r) => r.path.endsWith('/git/refs'))).toHaveLength(1);
    });
  }

  it('a branch of the name that is not the proposal’s is not used: the send stops and says so', async () => {
    const { w, host } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    const { hash } = await adminOne(w, view.id);
    const branch = `tile-tap-tally-v1-${hash.slice(0, 12)}`;
    host.refs.set(branch, host.refs.get('main')!);
    const failed = await send(w, view.id);
    expect(failed.status).toBe(409);
    expect(failed.body.failure).toMatchObject({ code: 'branch', detail: branch });
    expect(host.pulls).toEqual([]);
    expect(host.refs.get(branch)).toBe(host.refs.get('main'));
  });

  it('a timeout between the commit and the pull request: the retry finds the branch and makes one pull request, no second commit', async () => {
    const { w, host } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    host.hostile((m, p) => m === 'POST' && p.endsWith('/pulls'), (_q, res) => void setTimeout(() => res.end(), 4000));
    const failed = await send(w, view.id);
    expect(failed.body.failure.code).toBe('timeout');
    expect(failed.body.proposal.state).toBe('waiting');
    const branch = [...host.refs.keys()].find((b) => b !== 'main')!;
    const head = host.refs.get(branch);
    const sent = await send(w, view.id);
    expect(sent.status, sent.text).toBe(200);
    expect(host.refs.get(branch)).toBe(head);
    expect(host.writes().filter((r) => r.path.endsWith('/git/commits'))).toHaveLength(1);
    expect(host.pulls).toHaveLength(1);
  });

  it('a pull request made whose answer was lost: the retry finds it open and makes no second', async () => {
    const { w, host } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    host.hostile(
      (m, p) => m === 'POST' && p.endsWith('/pulls'),
      (_q, res) => {
        const branch = [...host.refs.keys()].find((b) => b !== 'main')!;
        host.pulls.push({ number: 1, head: branch, base: 'main', title: 't', body: 'b', state: 'open', merged: false });
        res.destroy();
      },
    );
    expect((await send(w, view.id)).body.failure.code).toBe('network');
    const sent = await send(w, view.id);
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.proposal.link).toMatch(/\/pull\/1$/);
    expect(host.pulls).toHaveLength(1);
  });

  it('two sends at once are one: one branch, one commit, one pull request; the second is told it is being sent', async () => {
    const { w, host } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    const [a, b] = await Promise.all([send(w, view.id), send(w, view.id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.error.code).toBe('sending');
    expect(host.writes().filter((r) => r.path.endsWith('/git/refs'))).toHaveLength(1);
    expect(host.writes().filter((r) => r.path.endsWith('/git/commits'))).toHaveLength(1);
    expect(host.pulls).toHaveLength(1);
    // Once sent, sending again changes nothing.
    const again = await send(w, view.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('not_waiting');
    expect(host.pulls).toHaveLength(1);
  });
});

describe('merging and the state at the gallery', () => {
  it('the administrator merges through the host and both see it; a refusal is one sentence with the host’s status', async () => {
    const { w, host } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    // Not sent: nothing to merge.
    expect((await api(w, 'POST', `/api/admin/proposals/${view.id}/merge`, { as: 'ruth' })).body.error.code).toBe('not_sent');
    await send(w, view.id);
    host.mergeRefusal = { status: 405, message: 'Pull Request is not mergeable' };
    const refused = await api(w, 'POST', `/api/admin/proposals/${view.id}/merge`, { as: 'ruth' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('merge_failed');
    expect(refused.body.failure).toMatchObject({ code: 'merge', status: 405, detail: 'Pull Request is not mergeable' });
    expect(refused.body.proposal.state).toBe('sent');
    host.mergeRefusal = null;
    const merged = await api(w, 'POST', `/api/admin/proposals/${view.id}/merge`, { as: 'ruth' });
    expect(merged.status, merged.text).toBe(200);
    expect(merged.body.proposal.state).toBe('merged');
    expect(host.writes().filter((r) => r.method === 'PUT').map((r) => r.path)).toEqual([`/repos/${host.owner}/${host.repo}/pulls/1/merge`, `/repos/${host.owner}/${host.repo}/pulls/1/merge`]);
    expect(host.files('main')['tiles/tap-tally/idea.json']).toBeDefined();
    expect((await mine(w, entry.id)).proposal).toMatchObject({ state: 'merged', link: 'https://github.com/andretheile/tilee-gallery/pull/1' });
    expect((await adminOne(w, view.id)).state).toBe('merged');
    // The branch the hub made for it goes, in one request; main stays.
    const branch = host.pulls[0]!.head;
    expect(host.writes().filter((r) => r.method === 'DELETE').map((r) => r.path)).toEqual([`/repos/${host.owner}/${host.repo}/git/refs/heads/${branch}`]);
    expect([...host.refs.keys()]).toEqual(['main']);
    expect(w.log).toContain(`gallery.branch-removed ${view.id}`);
  });

  it('a merged proposal\'s branch that is gone already, or that the host refuses to remove, leaves the merge as it is and is logged without the host\'s text; a branch the row names that is not the one made for it is left', async () => {
    const { w, host } = await setUp();
    const deletes = () => host.writes().filter((r) => r.method === 'DELETE').map((r) => r.path);
    const merge = async (id: string) => {
      const merged = await api(w, 'POST', `/api/admin/proposals/${id}/merge`, { as: 'ruth' });
      expect(merged.status, merged.text).toBe(200);
      expect(merged.body.proposal.state).toBe('merged');
    };
    const sentOne = async (widget: string, name: string) => {
      const entry = await offer(w, widget);
      const view = await proposed(w, entry.id, { name });
      expect((await send(w, view.id)).status).toBe(200);
      return { view, branch: host.pulls[host.pulls.length - 1]!.head };
    };

    // Gone already: someone removed it at the host meanwhile, which answers as GitHub does.
    const gone = await sentOne('tally', 'tap-tally');
    host.hostile((m, p) => m === 'DELETE' && p.includes('/git/refs/heads/'), (_q, res) => res.writeHead(422, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'Reference does not exist' })));
    await merge(gone.view.id);
    expect(w.log).toContain(`gallery.branch-gone ${gone.view.id}`);

    // Refused by the host, with a text that is not logged.
    const refused = await sentOne('tally2', 'tap-tally-two');
    host.hostile((m, p) => m === 'DELETE' && p.includes('/git/refs/heads/'), (_q, res) => res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'Protected branch: a secret-ish text' })));
    await merge(refused.view.id);
    expect(w.log).toContain(`gallery.branch-not-removed ${refused.view.id} token 403`);
    expect(w.log.join('\n')).not.toContain('secret-ish');
    expect(host.refs.has(refused.branch)).toBe(true);
    expect((await adminOne(w, refused.view.id)).state).toBe('merged');

    // A row that names another branch than the one made for it: nothing is removed.
    const other = await sentOne('tally3', 'tap-tally-three');
    write(w, "UPDATE gallery_proposals SET branch = 'main' WHERE id = ?", other.view.id);
    const before = deletes().length;
    await merge(other.view.id);
    expect(deletes().length).toBe(before);
    expect(host.refs.has('main')).toBe(true);
    expect(host.refs.has(other.branch)).toBe(true);
    expect(w.log).toContain(`gallery.branch-not-removed ${other.view.id} not-ours`);
  });

  it('is read from the gallery at most once a minute per proposal, in the background; when the gallery fails the last state stays and since when is said', async () => {
    let clock = Date.now();
    const { w, host } = await setUp({ now: () => clock });
    host.now = () => clock;
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    await send(w, view.id);
    const asked = () => host.seen.filter((r) => r.method === 'GET' && /\/pulls\/1$/.test(r.path)).length;
    // A maintainer closes it at the host.
    host.closePull(1);
    await adminList(w);
    await mine(w, entry.id);
    await proposals(w).settled();
    expect(asked()).toBe(0);
    clock += PROPOSAL_LIMITS.checkEveryMs + 1000;
    await adminList(w);
    await adminList(w);
    await mine(w, entry.id);
    await proposals(w).settled();
    expect(asked()).toBe(1);
    expect((await adminOne(w, view.id)).state).toBe('closed');
    expect((await mine(w, entry.id)).proposal?.state).toBe('closed');

    // A second one, sent; the gallery fails when asked.
    const entry2 = await offer(w, 'tally2');
    const second = await proposed(w, entry2.id, { name: 'tap-tally-two' });
    await send(w, second.id);
    host.hostile((m, p) => /\/pulls\/2$/.test(p), (_q, res) => res.writeHead(502).end('{}'), Infinity);
    clock += PROPOSAL_LIMITS.checkEveryMs + 1000;
    await adminList(w);
    await proposals(w).settled();
    const stale = await adminOne(w, second.id);
    expect(stale.state).toBe('sent');
    expect(stale.checkFailedAt).toBe(new Date(clock).toISOString());
    host.clearHostile();
    host.mergePull(2);
    clock += PROPOSAL_LIMITS.checkEveryMs + 1000;
    await adminList(w);
    await proposals(w).settled();
    expect(await adminOne(w, second.id)).toMatchObject({ state: 'merged', checkFailedAt: null });
    // Found merged, its branch goes; the closed one's stays.
    expect(host.refs.has(host.pulls[1]!.head)).toBe(false);
    expect(host.refs.has(host.pulls[0]!.head)).toBe(true);
    expect(w.log).toContain(`gallery.branch-removed ${second.id}`);
  });
});

describe('who sees what, taking back, declining', () => {
  it('the person sees only their own, the list is the administrators’ only, nothing without a session or with a workspace token', async () => {
    const { w } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    const asBob = await api<{ entries: LibraryEntry[] }>(w, 'GET', '/api/library', { as: 'bob' });
    expect(asBob.body.entries.find((e) => e.id === entry.id)?.proposal).toBeUndefined();
    expect((await api(w, 'GET', `/api/library/${entry.id}`, { as: 'bob' })).body.proposal).toBeUndefined();
    expect((await api(w, 'GET', `/api/library/${entry.id}`, { as: 'alice' })).body.proposal).toMatchObject({ id: view.id, state: 'waiting' });
    for (const [method, url] of [
      ['GET', '/api/admin/proposals'],
      ['GET', `/api/admin/proposals/${view.id}`],
      ['POST', `/api/admin/proposals/${view.id}/send`],
      ['POST', `/api/admin/proposals/${view.id}/decline`],
      ['POST', `/api/admin/proposals/${view.id}/merge`],
    ] as const) {
      expect((await w.request(method, url, { as: 'alice' })).status, `${method} ${url}`).toBe(403);
      expect((await w.request(method, url, {})).status, `${method} ${url}`).toBe(401);
    }
    expect((await w.request('DELETE', `/api/library/${entry.id}/proposal`, { as: 'bob' })).status).toBe(404);
    expect((await w.request('DELETE', `/api/library/${entry.id}/proposal`, {})).status).toBe(401);
    expect((await w.request('DELETE', `/api/library/${entry.id}/proposal`, { token: 'alice' })).status).toBe(403);
    expect((await w.request('POST', `/api/library/${entry.id}/proposal`, { token: 'alice', body: { ...TYPED, hash: 'a'.repeat(64) } })).status).toBe(403);
    expect((await api(w, 'GET', '/api/admin/proposals/gp_nothing-here', { as: 'ruth' })).status).toBe(404);
    expect((await adminList(w)).account).toMatchObject({ repository: 'andretheile/tilee-gallery', url: 'https://github.com/andretheile/tilee-gallery' });
  });

  it('a waiting one is taken back and goes; a sent one cannot be; declined, the person reads the sentence and may propose again', async () => {
    const { w } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    expect((await w.request('DELETE', `/api/library/${entry.id}/proposal`, { as: 'alice' })).status).toBe(204);
    expect((await mine(w, entry.id)).proposal).toBeNull();
    expect((await adminList(w)).proposals).toEqual([]);
    expect((await w.api('DELETE', `/api/library/${entry.id}/proposal`, { as: 'alice' })).body.error.code).toBe('no_proposal');
    expect((await send(w, view.id)).status).toBe(404);

    const second = await proposed(w, entry.id);
    for (const reason of ['x'.repeat(PROPOSAL_LIMITS.reason + 1), 'two\nlines', 'turned ‮ around']) {
      const bad = await api(w, 'POST', `/api/admin/proposals/${second.id}/decline`, { as: 'ruth', body: { reason } });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('invalid_reason');
    }
    const declined = await api(w, 'POST', `/api/admin/proposals/${second.id}/decline`, { as: 'ruth', body: { reason: 'It is like the reading list already.' } });
    expect(declined.status, declined.text).toBe(200);
    expect((await mine(w, entry.id)).proposal).toMatchObject({ state: 'declined', reason: 'It is like the reading list already.' });
    expect((await api(w, 'POST', `/api/admin/proposals/${second.id}/decline`, { as: 'ruth' })).body.error.code).toBe('not_waiting');
    const third = await proposed(w, entry.id);
    expect((await api(w, 'POST', `/api/admin/proposals/${third.id}/decline`, { as: 'ruth' })).body.proposal).toMatchObject({ state: 'declined', reason: null });

    const fourth = await proposed(w, entry.id);
    await send(w, fourth.id);
    const late = await w.api('DELETE', `/api/library/${entry.id}/proposal`, { as: 'alice' });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('not_waiting');
    expect((await api(w, 'POST', `/api/admin/proposals/${fourth.id}/decline`, { as: 'ruth' })).status).toBe(409);
  });
});

describe('bounds', () => {
  it('one waiting proposal per entry (a new one replaces it, one being sent stays), five waiting per account, two hundred on the hub; a project of packages not in the workspace is not proposed; files changed since they were seen are not taken', async () => {
    const { w } = await setUp();
    const entries: LibraryEntryFull[] = [];
    for (let i = 0; i < 6; i++) entries.push(await offer(w, `tally${i}`));
    const once = await proposed(w, entries[0]!.id);
    const twice = await proposed(w, entries[0]!.id);
    expect((await adminList(w)).proposals.map((p) => p.id)).toEqual([twice.id]);
    expect(w.log.filter((l) => l.startsWith('gallery.proposal-replaced'))).toEqual([`gallery.proposal-replaced ${once.id} ${twice.id}`]);
    write(w, "UPDATE gallery_proposals SET state = 'sending', sending_at = ? WHERE id = ?", new Date().toISOString(), twice.id);
    const whileSending = await propose(w, entries[0]!.id);
    expect(whileSending.status).toBe(409);
    expect(whileSending.body.error.code).toBe('proposal_sending');
    write(w, "UPDATE gallery_proposals SET state = 'waiting', sending_at = NULL WHERE id = ?", twice.id);
    for (let i = 1; i < 5; i++) await proposed(w, entries[i]!.id, { name: `tap-tally-${i}` });
    const sixth = await propose(w, entries[5]!.id, { name: 'tap-tally-5' });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('too_many_proposals');
    // Taking one back makes room.
    expect((await w.request('DELETE', `/api/library/${entries[4]!.id}/proposal`, { as: 'alice' })).status).toBe(204);
    // The hub's bound, with the others' waiting proposals.
    for (let i = 0; i < PROPOSAL_LIMITS.waitingOnHub - 4; i++) {
      write(w, `INSERT INTO gallery_proposals (id, user_id, handle, entry_id, entry_version, name, idea_version, title, files, hash, consent, made_by, made_at, state) VALUES (?, '${idFor('bob')}', 'bob', ?, 1, 'x', 1, 'x', '[]', ?, '2', '${idFor('bob')}', ?, 'waiting')`, `gp_filler${String(i).padStart(5, '0')}`, `le_filler${i}`, 'b'.repeat(64), new Date().toISOString());
    }
    const full = await propose(w, entries[5]!.id, { name: 'tap-tally-5' });
    expect(full.status).toBe(429);
    expect(full.body.error.code).toBe('proposals_full');
    // The files the person saw, or nothing.
    write(w, `DELETE FROM gallery_proposals WHERE user_id = '${idFor('bob')}'`);
    const changed = await api(w, 'POST', `/api/library/${entries[5]!.id}/proposal`, { as: 'alice', body: { ...TYPED, name: 'tap-tally-5', hash: 'c'.repeat(64) } });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('changed');
    // An outdated consent is not taken.
    const outdated = await api(w, 'POST', `/api/library/${entries[5]!.id}/proposal`, { as: 'alice', body: { ...TYPED, name: 'tap-tally-5', consent: '5', hash: 'c'.repeat(64) } });
    expect(outdated.status).toBe(409);
    expect(outdated.body.error.code).toBe('consent_outdated');
    // A tile with a project of packages: the yes names it, and the person's workspace must have it ready.
    const project = { name: 'garmin_sync', package: 'garmin-sync', lock: 'lock', lockSha256: 'd'.repeat(64), hosts: ['example.org'], purpose: 'Syncs' };
    write(w, 'UPDATE library_versions SET project = ? WHERE entry_id = ?', JSON.stringify(project), entries[5]!.id);
    const unseen = await api(w, 'POST', `/api/library/${entries[5]!.id}/proposal`, { as: 'alice', body: { ...TYPED, name: 'tap-tally-5', hash: 'c'.repeat(64) } });
    expect(unseen.body.error.code).toBe('project_not_seen');
    const digest = (await api<LibraryEntryFull>(w, 'GET', `/api/library/${entries[5]!.id}`, { as: 'alice' })).body.project!.digest;
    const notShareable = await api(w, 'POST', `/api/library/${entries[5]!.id}/proposal`, { as: 'alice', body: { ...TYPED, name: 'tap-tally-5', project: digest, hash: 'c'.repeat(64) } });
    expect(notShareable.status).toBe(409);
    expect(notShareable.body.error.code).toBe('not_shareable');
  });
});

describe('an account deleted, an entry withdrawn', () => {
  it('a deleted account’s waiting proposals go; a sent one stays as the record of what the gallery got, without the account, its handle or its files', async () => {
    const { galleryAccount } = await withApp();
    world = await createWorld({
      config: { admins: ['ruth'], galleryAccount },
      deletionTimes: { logoutMs: 200, syncMs: 50, keepMs: 0 },
    });
    const w = world;
    for (const handle of ['alice', 'ruth']) w.addUser(handle);
    const waiting = await proposed(w, (await offer(w, 'tally')).id);
    const sent = await proposed(w, (await offer(w, 'tally2')).id, { name: 'tap-tally-two' });
    expect((await send(w, sent.id)).status).toBe(200);
    const server = w.hub.context.server!;
    expect(server.deletions.begin(idFor('alice'), { by: 'person', pageAccounts: [] }).ok).toBe(true);
    await server.deletions.settled();
    await waitFor(() => (server.accounts.deletion(idFor('alice')) === null ? true : undefined), 8000);
    const rows = rowsOf(w, 'SELECT * FROM gallery_proposals');
    expect(rows.map((r) => r.id)).toEqual([sent.id]);
    expect(rows[0]).toMatchObject({ user_id: null, handle: '', entry_id: null, made_by: '', files: '[]', state: 'sent', name: 'tap-tally-two', idea_version: 1, pull: 1 });
    expect(JSON.stringify(rows)).not.toContain('alice');
    expect(rows.find((r) => r.id === waiting.id)).toBeUndefined();
    const listed = await adminOne(w, sent.id);
    expect(listed).toMatchObject({ handle: '', state: 'sent', link: 'https://github.com/andretheile/tilee-gallery/pull/1' });
  });

  it('a withdrawn entry takes its waiting proposal with it; a sent one stays', async () => {
    const { w } = await setUp();
    const a = await offer(w, 'tally');
    const b = await offer(w, 'tally2');
    const waiting = await proposed(w, a.id);
    const sent = await proposed(w, b.id, { name: 'tap-tally-two' });
    await send(w, sent.id);
    expect((await w.request('DELETE', `/api/library/${a.id}`, { as: 'alice' })).status).toBe(200);
    expect((await w.request('DELETE', `/api/library/${b.id}`, { as: 'alice' })).status).toBe(200);
    const ids = (await adminList(w)).proposals.map((p) => [p.id, p.state]);
    expect(ids).toEqual([[sent.id, 'sent']]);
    expect(ids.some(([id]) => id === waiting.id)).toBe(false);
  });

  it('a waiting proposal whose entry went while it was being sent is not sent', async () => {
    const { w, host } = await setUp();
    const a = await offer(w, 'tally');
    const view = await proposed(w, a.id);
    host.hostile((m, p) => p === '/app', (_q, res) => void setTimeout(() => res.writeHead(500).end('{}'), 300));
    const sending = send(w, view.id);
    await new Promise((r) => setTimeout(r, 100));
    expect((await w.request('DELETE', `/api/library/${a.id}`, { as: 'alice' })).status).toBe(200);
    expect((await sending).status).toBe(409);
    expect(rowsOf(w, 'SELECT id FROM gallery_proposals')).toEqual([]);
    expect(host.pulls).toEqual([]);
  });
});

describe('the token', () => {
  it('the key, the JWTs and the installation tokens are in no log line, answer, event or file of the hub, also when the host echoes them back', async () => {
    answers.length = 0;
    const { w, host, pem, admin, person } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    host.hostile(
      (m, p) => m === 'POST' && p.endsWith('/git/trees'),
      (req, res) => {
        const held = (req.headers.authorization ?? '').slice('Bearer '.length);
        const jwt = [...host.seen].reverse().find((r) => r.path === '/app')!.headers.authorization!.slice('Bearer '.length);
        res.writeHead(422, { 'content-type': 'application/json' }).end(JSON.stringify({ message: `Refused ${held} ${jwt} ${pem} ghp_${'z'.repeat(36)}` }));
      },
    );
    const failed = await send(w, view.id);
    expect(failed.body.failure).toMatchObject({ code: 'status', status: 422 });
    expect(failed.body.failure.detail).toMatch(/^Refused \[token\] \[token\] \[key\] +\[token\]$/);
    await adminList(w);
    await send(w, view.id);
    host.revokeTokens();
    await api(w, 'POST', `/api/admin/proposals/${view.id}/merge`, { as: 'ruth' });
    await api(w, 'GET', `/api/admin/proposals/${view.id}`, { as: 'ruth' });
    await mine(w, entry.id);
    await proposals(w).settled();
    const out: string[] = [];
    expect(runAdmin(['galleries'], w.hub.config, { out: (l) => out.push(l), err: (l) => out.push(l) })).toBe(0);
    const files = fs.readdirSync(w.dataDir, { recursive: true }).map(String).filter((p) => fs.statSync(path.join(w.dataDir, p)).isFile());
    const secrets = secretsOf(host, pem);
    expect(host.issued.size).toBe(2);
    expect(secrets.length).toBeGreaterThan(10);
    const places: [string, string][] = [
      ['log', w.log.join('\n')],
      ['answers', answers.join('\n')],
      ['events', JSON.stringify([...admin.events, ...person.events])],
      ['admin tool', out.join('\n')],
      ['config', JSON.stringify(w.hub.config)],
      ['environment', JSON.stringify(process.env)],
      ...files.map((p) => [p, fs.readFileSync(path.join(w.dataDir, p)).toString('latin1')] as [string, string]),
    ];
    expect(answers.length).toBeGreaterThan(5);
    for (const [where, text] of places) for (const secret of secrets) expect(text.includes(secret), where).toBe(false);
  });

  it('an installation token is renewed a few minutes before its hour ends, and after the host refuses it, and kept in memory only', async () => {
    let clock = Date.now();
    const { w, host } = await setUp({ now: () => clock });
    host.now = () => clock;
    const first = await proposed(w, (await offer(w, 'tally')).id);
    expect((await send(w, first.id)).status).toBe(200);
    expect(host.tokenRequests()).toHaveLength(1);
    // Still held 50 minutes on.
    clock += 50 * 60_000;
    const second = await proposed(w, (await offer(w, 'tally2')).id, { name: 'tap-tally-two' });
    expect((await send(w, second.id)).status).toBe(200);
    expect(host.tokenRequests()).toHaveLength(1);
    // Six minutes later, less than five are left: a new one before the next request.
    clock += 6 * 60_000;
    const third = await proposed(w, (await offer(w, 'tally3')).id, { name: 'tap-tally-three' });
    expect((await send(w, third.id)).status).toBe(200);
    expect(host.tokenRequests()).toHaveLength(2);
    const [, renewed] = [...host.issued.keys()];
    const after = host.seen.findIndex((r) => r.headers.authorization === `Bearer ${renewed}`);
    expect(host.seen.slice(after).every((r) => r.path.startsWith('/app') || r.headers.authorization === `Bearer ${renewed}`)).toBe(true);
    // The host ends it early: the 401 brings a new one, and the request goes through once more.
    host.revokeTokens();
    const merged = await api(w, 'POST', `/api/admin/proposals/${first.id}/merge`, { as: 'ruth' });
    expect(merged.status, merged.text).toBe(200);
    expect(host.tokenRequests()).toHaveLength(3);
    expect(host.seen.filter((r) => r.method === 'PUT')).toHaveLength(2);
    // A host that keeps refusing is a failure of the key, said once.
    host.revokeTokens();
    host.tokenLifeMs = 0;
    const refused = await api(w, 'POST', `/api/admin/proposals/${second.id}/merge`, { as: 'ruth' });
    expect(refused.body.failure).toMatchObject({ code: 'token', status: 401 });
  });
});

describe('the settings and the admin tool', () => {
  it('the key comes from a file only, with the App’s id; the repository is the product’s or one named; the API is the host’s, or a stand-in on this machine', async () => {
    const { file, pem } = await appKey();
    const base = { MODE: 'server' };
    const app = { GALLERY_APP_ID: '4242', GALLERY_APP_KEY_FILE: file };
    expect(loadConfig({ ...base }, []).galleryAccount).toBeNull();
    expect(loadConfig({ MODE: 'local', ...app }, []).galleryAccount).toBeNull();
    expect(loadConfig({ ...base, ...app }, []).galleryAccount).toEqual({ appId: '4242', keyFile: file, apiUrl: GALLERY_API, owner: 'andretheile', repo: 'tilee-gallery' });
    expect(loadConfig({ ...base, ...app, GALLERY_PROPOSE_REPOSITORY: 'someone/ideas.test' }, []).galleryAccount).toMatchObject({ owner: 'someone', repo: 'ideas.test' });
    expect(loadConfig({ ...base, ...app, GALLERY_API_URL: 'http://127.0.0.1:5999' }, []).galleryAccount?.apiUrl).toBe('http://127.0.0.1:5999');
    const notKey = path.join(path.dirname(file), 'not-a-key.pem');
    fs.writeFileSync(notKey, 'hunter2-secret-words\n');
    const ecKey = path.join(path.dirname(file), 'ec.pem');
    const { generateKeyPairSync } = await import('node:crypto');
    fs.writeFileSync(ecKey, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
    const keyLine = pem.split('\n')[2]!;
    const refusals: [Record<string, string>, RegExp][] = [
      [{ ...app, GALLERY_APP_KEY: pem }, /GALLERY_APP_KEY is set/],
      [{ ...app, GALLERY_TOKEN: 'ghs_x' }, /GALLERY_TOKEN is set/],
      [{ ...app, GITHUB_TOKEN: 'ghs_x' }, /GITHUB_TOKEN is set/],
      [{ GALLERY_PROPOSE_REPOSITORY: 'someone/ideas' }, /without the gallery App/],
      // The overlay without the id, and the id without the overlay's file.
      [{ GALLERY_APP_KEY_FILE: file }, /GALLERY_APP_ID is not/],
      [{ GALLERY_APP_KEY_FILE: file, GALLERY_APP_ID: '' }, /GALLERY_APP_ID is not/],
      [{ GALLERY_APP_ID: '4242' }, /GALLERY_APP_KEY_FILE is not/],
      [{ ...app, GALLERY_APP_ID: 'Iv1.abc' }, /must be the App's id, a number/],
      [{ ...app, GALLERY_APP_KEY_FILE: path.join(path.dirname(file), 'missing.pem') }, /cannot be read/],
      [{ ...app, GALLERY_APP_KEY_FILE: notKey }, /holds no RSA private key/],
      [{ ...app, GALLERY_APP_KEY_FILE: ecKey }, /holds no RSA private key/],
      [{ ...app, GALLERY_PROPOSE_REPOSITORY: 'a/b/c' }, /owner>\/<name>/],
      [{ ...app, GALLERY_API_URL: 'https://example.org' }, /GALLERY_API_URL must be/],
      [{ ...app, GALLERY_API_URL: 'http://192.0.2.1:80' }, /GALLERY_API_URL must be/],
      [{ ...app, GALLERY_API_URL: 'http://127.0.0.1:5999/elsewhere' }, /GALLERY_API_URL must be/],
      [{ ...app, GALLERY_API_URL: 'https://api.github.com.example.org' }, /GALLERY_API_URL must be/],
    ];
    for (const [env, message] of refusals) {
      let thrown: Error | null = null;
      try {
        loadConfig({ ...base, ...env }, []);
      } catch (error) {
        thrown = error as Error;
      }
      expect(thrown?.message, Object.keys(env).join(',')).toMatch(message);
      expect(thrown!.message).not.toContain('hunter2');
      expect(thrown!.message).not.toContain(keyLine);
    }
  });

  it('the admin tool shows the repository, the App’s id, the name it acts under and the proposals by state, never a key or token; without the App it says so', async () => {
    const { w } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    await send(w, view.id);
    await adminList(w);
    await proposals(w).settled();
    const out: string[] = [];
    expect(runAdmin(['galleries'], w.hub.config, { out: (l) => out.push(l), err: (l) => out.push(l) })).toBe(0);
    expect(out[0]).toMatch(new RegExp(`^Proposing tiles to andretheile/tilee-gallery through the gallery's GitHub App 4242 \\(GALLERY_APP_ID\\): it acts as ${STAND_IN_LOGIN.replace(/[[\]]/g, '\\$&')}, as the host said `));
    expect(out[1]).toBe('  proposals: 1 sent');
    expect(out.join('\n')).not.toMatch(/ghs_|eyJ|PRIVATE KEY/);

    const plain = await createWorld({});
    try {
      const lines: string[] = [];
      expect(runAdmin(['galleries'], plain.hub.config, { out: (l) => lines.push(l), err: (l) => lines.push(l) })).toBe(0);
      expect(lines[0]).toBe("No App at the gallery's host (compose.gallery.yaml): people share a tile with everyone by a download.");
    } finally {
      await plain.close();
    }
  });
});

describe('a hub without the account', () => {
  it('shares nothing with everyone, asks no host, and has no route of it', async () => {
    world = await createWorld({ config: { admins: ['ruth'] } });
    const w = world;
    for (const handle of ['alice', 'ruth']) w.addUser(handle);
    const entry = await offer(w, 'tally');
    const fetches = vi.spyOn(globalThis, 'fetch');
    expect((await w.request('POST', `/api/library/${entry.id}/contribution`, { as: 'alice', body: TYPED })).status).toBe(404);
    expect((await w.request('GET', `/api/library/${entry.id}/contribution`, { as: 'alice' })).status).toBe(404);
    expect((await w.request('POST', `/api/library/${entry.id}/proposal`, { as: 'alice', body: { ...TYPED, hash: 'a'.repeat(64) } })).status).toBe(404);
    expect((await w.request('DELETE', `/api/library/${entry.id}/proposal`, { as: 'alice' })).status).toBe(404);
    for (const url of ['/api/admin/proposals', '/api/admin/proposals/gp_abcdefghijkl']) expect((await w.request('GET', url, { as: 'ruth' })).status).toBe(404);
    expect((await w.request('POST', '/api/admin/proposals/gp_abcdefghijkl/send', { as: 'ruth' })).status).toBe(404);
    expect((await w.api('GET', '/api/board', { as: 'ruth' })).body.galleryProposals).toBeUndefined();
    expect((await w.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'alice' })).body.entries.find((e) => e.id === entry.id)?.proposal).toBeUndefined();
    expect(fetches).not.toHaveBeenCalled();
    expect(w.hub.context.server!.proposals).toBeNull();
  });

  it('with the account, the board and the sign-in say so', async () => {
    const { w } = await setUp();
    expect((await w.api('GET', '/api/board', { as: 'ruth' })).body.galleryProposals).toBe(true);
    expect((await w.api('GET', '/api/signin/options')).body.galleryProposals).toBe(true);
  });
});

describe('the notices', () => {
  it('the administrators are told of a waiting proposal and of an account that does not work, the person of the answer', async () => {
    const { w, host } = await setUp();
    const entry = await offer(w, 'tally');
    const view = await proposed(w, entry.id);
    const list = async (as: string) => (await w.api<NoticesResponse>('GET', '/api/notices', { as })).body.notices;
    expect((await list('ruth')).filter((n) => n.group === 'admin')).toMatchObject([{ key: `admin-proposal:${view.id}`, kind: 'admin-proposal', proposal: view.id, handle: 'alice', dismissable: false }]);
    expect((await list('alice')).some((n) => n.group === 'admin')).toBe(false);

    host.appId = '9999';
    expect((await send(w, view.id)).status).toBe(409);
    expect((await list('ruth')).find((n) => n.kind === 'admin-gallery-account')).toMatchObject({ key: 'admin-gallery-account:token', group: 'admin', failure: { code: 'token', status: 401 } });
    expect((await list('bob')).some((n) => n.kind === 'admin-gallery-account')).toBe(false);

    expect((await api(w, 'POST', `/api/admin/proposals/${view.id}/decline`, { as: 'ruth', body: { reason: 'It is like the reading list already.' } })).status).toBe(200);
    expect((await list('ruth')).some((n) => n.kind === 'admin-proposal')).toBe(false);
    expect((await list('alice')).filter((n) => n.kind === 'proposal')).toMatchObject([
      { key: `proposal:${view.id}:declined`, group: 'new', unread: true, dismissable: true, proposal: view.id, state: 'declined', reason: 'It is like the reading list already.' },
    ]);
  });
});
