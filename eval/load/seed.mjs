// Fills the benchmark's own data folder with N made-up accounts. It asks the program for the tests
// (e2e/api/support/trial.ts), which is the hub itself with ways in that a real one has not, and which there
// is one of for each server:
//
// 1. Per account: a person past their first visit with a workspace the server runs, an address at example.org
//    and a session, a workspace token as `admin workspace-token` makes it, and the mark that it runs with
//    separate users (`admin separate-users`). Also the provisioner's token, for the stage in which
//    workspaces sleep.
// 2. Through the paths a runner and a page take: each account's runner uploads its published and its draft
//    board and its history, and writes each tile's first data; each account makes a list with its
//    neighbour in it and shares its first tile with that list to edit, as the page's sharing dialog does.
// 3. The hub's own round that shares the uploaded boards in its store of files, which a running hub makes a
//    minute after its start and then hourly; so the stages start from a data folder as a hub that has run a
//    while leaves it.
// 4. With the hub ended, what a person's browser and their invitation would have told of them (language, time
//    zone), and their password, straight into hub.sqlite. Every account has the same, hashed once with the work
//    that a server asks for, so that a sign-in in the stages costs what every sign-in costs. The program for
//    the tests makes passwords that cost nothing, and hashing 5,000 properly would take minutes.
//
// What a real registration does and this does not: the mail with the invitation and its confirmation code,
// the onboarding, the provisioner's job that makes the workspace (there is no container), the agents'
// sign-ins, and git: the history is one commit.

import { randomBytes, scryptSync } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { REPO, freePorts, hubEnv } from './hub-process.mjs';
import { boardOf } from './board.mjs';

/** The made-up handle of account number `i` (from 1). */
const handleOf = (i) => `person${String(i).padStart(5, '0')}`;

/** The password of all of them. */
const PASSWORD = randomBytes(18).toString('base64url');

/** What a hub keeps of a password: `scrypt$N$r$p$salt$key` with the work both servers ask for (crates/entry/src/passwords.rs). */
function hashOf(password) {
  const [N, r, p] = [32768, 8, 1];
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/**
 * Fills `dataDir` for `server`. Resolves with the accounts (each with its handle, its workspace token, its
 * session, its tiles and the tile it sees of its neighbour), the password they share, and the provisioner's
 * token; and with how long the people and their boards took.
 *
 * @param {{ server: 'new' | 'old', dir: string, dataDir: string, count: number, tiles: number, runners: number }} what
 *   `tiles` is the number of starters per board; the first `runners` accounts, whose runner the stages connect, also get the query tile
 */
export async function seedAccounts({ server, dir, dataDir, count, tiles, runners }) {
  // Which program it is trial.ts reads when it is loaded.
  process.env.TILEE_TRIAL = server;
  const { theTrial } = await import(path.join(REPO, 'e2e', 'api', 'support', 'trial.ts'));
  const trial = await theTrial();
  const env = hubEnv({ dir, dataDir, ports: await freePorts(), accounts: count });
  const admin = async (...words) => {
    const { code, out, err } = await trial.admin(env, {}, words);
    if (code !== 0) throw new Error(`admin ${words[0]} ended with ${code}: ${err.join(' ')}`);
    return out.join('\n');
  };
  const hub = await trial.hub(env, {});
  try {
    const began = performance.now();
    const accounts = [];
    for (let i = 1; i <= count; i++) {
      const handle = handleOf(i);
      const { session } = await hub.person({ handle, name: `Person ${i}`, address: `${handle}@example.org` });
      const token = /\bbw_[\w-]{43}\b/.exec(await admin('workspace-token', handle))[0];
      await admin('separate-users', handle, 'on');
      accounts.push({ handle, session, token });
    }
    const provisionerToken = /\bbp_[\w-]+/.exec(await admin('provisioner-token', 'load'))[0];
    const peopleMs = performance.now() - began;
    await seedBoards(env.PUBLIC_ORIGIN, accounts, { tiles, runners });
    await seedShares(env.PUBLIC_ORIGIN, accounts);
    await hub.round('snapshots');
    const boardsMs = performance.now() - began - peopleMs;
    return { accounts, password: PASSWORD, provisionerToken, peopleMs, boardsMs };
  } finally {
    await hub.close();
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.prepare("UPDATE users SET password = ?, language = 'en', timezone = 'Europe/Berlin'").run(hashOf(PASSWORD));
    db.close();
  }
}

/** Accounts that are seeded at the same time. */
const AT_ONCE = 8;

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

/**
 * The address a stand-in of account number `i` comes from, behind the trusted proxy. People come from many
 * networks, and the hub lets no network have more than its share of the sign-ins (SHARES in
 * crates/kit/src/limits.rs): so accounts one after the other are in a hundred of them by turns.
 */
export const addressOf = (i, kind) => `10.${(kind === 'page' ? 0 : 100) + (i % 100)}.${Math.floor(i / 100) % 250}.${Math.floor(i / 25_000) + 1}`;

/** The boards, histories and data of every account, through the hub at `origin`, as each account's runner uploads them. */
async function seedBoards(origin, accounts, { tiles, runners }) {
  await eachLimited(accounts, AT_ONCE, async (account, i) => {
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
 * Each account shares its first tile, to edit, with a list that holds the next account, as
 * the page's sharing dialog does. Notes on each account the tile shared with it.
 */
async function seedShares(origin, accounts) {
  await eachLimited(accounts, AT_ONCE, async (account, i) => {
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
