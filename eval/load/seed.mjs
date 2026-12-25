// Fills the benchmark's own data folder with N made-up accounts, in three steps:
//
// 1. Before the hub starts, with the hub's own store classes from hub/dist on hub.sqlite (what the
//    admin command uses): per account an invitation with its handle and its acceptance, as the page's
//    invitation form does (a person with a workspace the server runs), an address at example.org, a
//    workspace token as `hub admin workspace-token` makes it, the mark that it runs with separate
//    users (`hub admin separate-users`), and one session for the steps below.
//    Every account has the same made-up password, hashed once: the hub hashes each password with
//    scrypt (about 50 ms of a processor), which would make seeding 5,000 accounts take minutes and
//    measures nothing; the pages' sign-ins in the stages check it as every sign-in does. Also the
//    provisioner's token, for the stage in which workspaces sleep.
// 2. With the hub running, through the paths a runner and a page take: each account's runner
//    uploads its published and its draft board and its history, and writes each tile's first data;
//    each account makes a list with its neighbour in it and shares its first tile with that list to
//    edit, as the page's sharing dialog does.
// 3. With the hub ended, its own collector shares the uploaded boards into its store of files.
//
// What a real registration does and this does not: the mail with the invitation and its
// confirmation code, the scrypt of each password, the onboarding, the provisioner's job that makes
// the workspace (there is no container), the agents' sign-ins, and git: the history is one commit.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO } from './hub-process.mjs';
import { boardOf } from './board.mjs';

const dist = (file) => pathToFileURL(path.join(REPO, 'hub', 'dist', file)).href;

/** The made-up handle of account number `i` (from 1). */
export const handleOf = (i) => `person${String(i).padStart(5, '0')}`;

/**
 * Step 1: the accounts in hub.sqlite. Returns, per account, its handle, its workspace token and its
 * session; the password they share; and the provisioner's token.
 */
export async function seedStore(dataDir, count) {
  const { AccountStore, openHubDb } = await import(dist('accounts.js'));
  const { hashPassword } = await import(dist('secrets.js'));
  const { parseAddress } = await import(dist('addresses.js'));
  const { makeProvisionerToken } = await import(dist('provisioning.js'));
  const { SecretReports } = await import(dist('secret-reports.js'));
  const password = randomBytes(18).toString('base64url');
  const hash = await hashPassword(password);
  const db = openHubDb(dataDir);
  const accounts = new AccountStore(db);
  const reports = new SecretReports(db);
  const out = [];
  try {
    // This connection's own setting: a commit waits for the write-ahead log, not for the disk.
    db.exec('PRAGMA synchronous = NORMAL');
    for (let i = 1; i <= count; i++) {
      const handle = handleOf(i);
      const invited = accounts.createInvitation({ handle, note: null, madeBy: null, total: count, registration: 'invite' });
      if (!invited.ok) throw new Error(`no invitation for ${handle}: ${invited.reason}`);
      const address = parseAddress(`${handle}@example.org`);
      const accepted = accounts.acceptInvite(invited.code, { handle, name: `Person ${i}`, password: hash, language: 'en', timezone: 'Europe/Berlin', address });
      if (!accepted.ok) throw new Error(`the account ${handle} was not made: ${accepted.reason}`);
      const { id } = accepted.user;
      const token = accounts.createWorkspaceToken(id);
      // The administrator's word that the workspace runs with separate users, as on a server
      // (`hub admin separate-users <handle> on`): its secrets and its database for tiles open.
      reports.setMarked(id, true);
      const session = accounts.createSession(id);
      out.push({ handle, token, session });
    }
    const provisionerToken = makeProvisionerToken(db, 'load', new Date().toISOString());
    return { accounts: out, password, provisionerToken };
  } finally {
    db.close();
  }
}

/** Runs `work` for every item, `parallel` at once. */
export async function eachLimited(items, parallel, work) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(parallel, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await work(items[i], i);
    }
  });
  await Promise.all(lanes);
}

/** One request of the seeding; throws with the hub's answer when it was not 2xx. */
async function send(origin, method, route, { headers = {}, body } = {}) {
  const res = await fetch(`${origin}${route}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route.replace(/person\d+/g, '<handle>')}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** The address a stand-in of account number `i` comes from, behind the trusted proxy. */
export const addressOf = (i, kind) => `10.${kind === 'page' ? 1 : 2}.${Math.floor(i / 250)}.${(i % 250) + 1}`;

/**
 * Step 2a: the boards, histories and data of every account, through the hub at `origin`, as each
 * account's runner uploads them. `tiles` is the number of starters per board; the first `runners`
 * accounts (those whose runner the stages connect) also get the query tile.
 */
export async function seedBoards(origin, accounts, { tiles, runners, parallel = 8 }) {
  await eachLimited(accounts, parallel, async (account, i) => {
    const board = boardOf(i, tiles, { query: i < runners });
    const runner = { authorization: `Bearer ${account.token}`, 'x-forwarded-for': addressOf(i, 'runner') };
    await send(origin, 'PUT', '/api/workspace/snapshot/published', { headers: runner, body: { commit: board.commit, files: board.files } });
    await send(origin, 'PUT', '/api/workspace/snapshot/draft', { headers: runner, body: { commit: board.commit, files: board.files } });
    await send(origin, 'PUT', '/api/workspace/history', { headers: runner, body: board.history });
    for (const [name, data] of Object.entries(board.data)) await send(origin, 'PUT', `/api/data/${name}`, { headers: runner, body: data });
    account.tiles = board.tiles;
    account.query = i < runners;
  });
}

/**
 * Step 2b: each account shares its first tile, to edit, with a list that holds the next account, as
 * the page's sharing dialog does. Notes on each account the tile shared with it.
 */
export async function seedShares(origin, accounts, { parallel = 8 } = {}) {
  await eachLimited(accounts, parallel, async (account, i) => {
    const neighbour = accounts[(i + 1) % accounts.length];
    if (neighbour === account) return;
    const page = { cookie: `board_session=${account.session}`, origin, 'x-forwarded-for': addressOf(i, 'page') };
    const list = await send(origin, 'POST', '/api/lists', { headers: page, body: { name: 'Neighbours' } });
    await send(origin, 'PUT', `/api/lists/${encodeURIComponent(list.id)}/members/${neighbour.handle}`, { headers: page });
    await send(origin, 'PUT', `/api/shares/${account.tiles[0]}`, { headers: page, body: { lists: [{ id: list.id, access: 'edit' }], instance: false } });
    account.shared = account.tiles[0];
  });
  for (let i = 0; i < accounts.length; i++) {
    const owner = accounts[(i - 1 + accounts.length) % accounts.length];
    if (owner !== accounts[i]) accounts[i].sharedWithMe = { owner: owner.handle, widget: owner.shared };
  }
}

/**
 * Step 3, with no hub running: every board an upload marked is shared into the store of files by
 * content, by the hub's own collector (snapshots.ts), which a running hub starts a minute after its
 * start and then hourly; so the stages start from a data folder as a hub that has run a while leaves
 * it. Throws when a board is left unshared.
 */
export async function shareBoards(dataDir) {
  const { SnapshotStore } = await import(dist('snapshots.js'));
  await new SnapshotStore(dataDir, { log: () => {} }).collect({ share: true });
  const users = path.join(dataDir, 'users');
  for (const user of fs.readdirSync(users)) {
    for (const view of ['draft', 'published']) {
      if (fs.existsSync(path.join(users, user, 'snapshots', view, '.unshared'))) throw new Error(`the board of ${user} (${view}) was not shared into the store`);
    }
  }
}
