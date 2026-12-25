// The trial of this hub: hubs for the tests from outside (e2e/api), many in one process, with a clock that
// is set and rounds that are made when they are asked for. e2e/api/support/trial.ts declares what it
// answers; the trial of the hub in Rust answers the same.
//
//   node hub/trial/main.ts <socket>
//
// It ends when its standard input does.

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { asleep, moveClock } from './clock.ts';
import type { AdminRun, NewPerson, Round, TrialSettings, WorkspaceMode } from '../../e2e/api/support/trial.ts';

// Before the hub is loaded: its passwords cost no work, since every test makes people, and its requests to
// others go where the hub's settings of the network say (Net, below).
const { scrypt } = crypto;
crypto.scrypt = ((password, salt, length, options, done) => scrypt(password, salt, length, { ...options, N: 2 }, done)) as typeof scrypt;
const { request: httpsRequest } = https;
/** What stands on this machine for an address and a port, for all hubs here. */
const stands = new Map<string, string>();
https.request = ((options: https.RequestOptions, answered: (response: http.IncomingMessage) => void) => {
  // Some name the address, and others a name with a `lookup` that has found the address for it before.
  let address = options.host;
  options.lookup?.(options.hostname!, {}, (_, found) => (address = String(found)));
  const [host, port] = stands.get(`${address}:${options.port || 443}`)?.split(':') ?? [];
  if (!host) return httpsRequest(options, answered);
  const name = `${options.hostname ?? options.host}${options.port && Number(options.port) !== 443 ? `:${options.port}` : ''}`;
  const there = { ...options, port: Number(port), headers: { host: name, ...(options.headers as http.OutgoingHttpHeaders) } };
  return httpsRequest(options.lookup ? { ...there, lookup: (_name, { all }, found) => (all ? found(null, [{ address: host, family: 4 }]) : found(null, host, 4)) } : { ...there, host }, answered);
}) as typeof https.request;
syncBuiltinESMExports();

const { runCommand } = await import('../src/admin-commands.ts');
const { parseAddress } = await import('../src/addresses.ts');
const { loadConfig } = await import('../src/config.ts');
const { boardCameToHub, seedHubBoard } = await import('../src/hub-board.ts');
const { createHub } = await import('../src/hub.ts');
const { PUBLIC_ONLY } = await import('../src/net-guard.ts');
const { CODE_HOSTS } = await import('../src/tile-library-rules.ts');
const { hashPassword } = await import('../src/secrets.ts');
const { TELEGRAM_TIMES } = await import('../src/telegram.ts');
const { idFor } = await import('./numbers.ts');
type Hub = import('../src/hub.ts').Hub;
type HubOptions = import('../src/hub.ts').HubOptions;
type LiveStream = import('../src/sse.ts').LiveStream;
type TelegramTimes = import('../src/telegram.ts').TelegramTimes;

interface Running {
  hub: Hub;
  streams: Set<LiveStream>;
  log: string[];
}

const hubs = new Map<string, Running>();
let made = 0;

/** An error that the test is told, and nothing that is wrong here. */
class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The hub's options in code, of what the tests may set. A round that is not named makes none by itself. */
function optionsOf({ every = {}, waits = {}, most = {}, reach }: TrialSettings): HubOptions {
  const network = {
    policy: PUBLIC_ONLY,
    lookup: async (host: string) => {
      const addresses = reach?.names[host];
      if (!addresses?.length) throw new Error('no address');
      return addresses.map((address) => ({ address, family: net.isIP(address) as 4 | 6 }));
    },
    ...(reach ? { ca: reach.authority } : {}),
  };
  for (const [there, here] of Object.entries(reach?.stands ?? {})) stands.set(there, here);
  const never = 2 ** 31 - 1;
  return defined({
    newAccountId: idFor,
    triggerTimeoutMs: waits.trigger,
    tokenCheckMs: waits['token-check'],
    runStaleMs: waits.run,
    runSweepMs: every.runs ?? 0,
    loginLimitMs: waits.login,
    loginGraceMs: waits['login-grace'],
    connectLimitMs: waits.connect,
    connectGraceMs: waits['connect-grace'],
    checkTimeoutMs: waits.check,
    routineTickMs: every.routines ?? 0,
    lineTellTickMs: every['line-tells'] ?? 0,
    askTickMs: every.asks ?? 0,
    fits: defined({ timer: every.fits !== undefined, gatherMs: waits['fits-gather'], mostMs: waits['fits-most'] }),
    deviceTickMs: every.devices ?? 0,
    deviceWaits: defined({ gatherMs: waits['device-waits-gather'], boundMs: waits['device-waits-most'], lookEveryMs: every['device-waits'] ?? 0 }),
    pushNet: defined({ ...network, timeoutMs: waits.patience }),
    bodyTimeoutMs: waits.body,
    uploadTimeoutMs: waits.upload,
    jobSweepMs: every.jobs ?? 0,
    uploadSweepMs: every.uploads ?? 0,
    uploadMaxBytes: most['upload-bytes'],
    uploadsWaitingMaxBytes: most['uploads-waiting-bytes'],
    givenFileMaxBytes: most['given-file-bytes'],
    givenSweepMs: every['given-files'] ?? 0,
    giveBodyMs: waits['given-body'],
    publishAnswerMs: waits['publish-widget'] === undefined && waits['publish-site'] === undefined ? undefined : { widget: waits['publish-widget'] ?? 30_000, site: waits['publish-site'] ?? 30_000 },
    publishBodyMs:
      waits['publish-widget-body'] === undefined && waits['publish-data-body'] === undefined && waits['publish-site-body'] === undefined
        ? undefined
        : { widget: waits['publish-widget-body'] ?? 60_000, data: waits['publish-data-body'] ?? 60_000, site: waits['publish-site-body'] ?? 60_000 },
    queryWaitMs: waits.query,
    provisionTimes: defined({ sentMs: waits['job-sent'], acceptedMs: waits['job-accepted'], connectMs: waits['job-connect'], retryMs: waits['job-retry'] }),
    provisionSyncMs: every.provisioning ?? 0,
    embedTimers: every.index !== undefined,
    galleryFetch: defined({ ...network, pollMs: every.galleries ?? never }),
    galleryHost: defined({ limits: defined({ requestMs: waits['gallery-host'], answerBytes: most['gallery-host-answer-bytes'] }) }),
    otherServers: { net: network, releases: false },
    events: { countForMs: 0 },
    libraryFetch: { bases: { ...CODE_HOSTS }, ...network },
    libraryBounds: defined({ requestMs: waits.library, suspensionsMs: every.suspensions }),
    libraryCollect: { firstMs: every.libraries ?? never, everyMs: every.libraries ?? never },
    mailTimes: defined({ downMs: waits['mail-down'], stepMs: waits.patience }),
    mailCa: reach?.authority,
    telegramTimes: { ...telegramTimes(waits.patience), ...defined({ outboxEveryMs: every.telegram }) },
    telegramOfflineWaitMs: waits['telegram-offline'],
    exportBounds: defined({
      waitMs: waits.export,
      bodyMs: waits['export-body'],
      sendMs: waits['export-send'],
      graceMs: waits['export-grace'],
      checkMs: waits['export-look'],
      minRate: most['export-least-rate'],
      totalRate: most['export-whole-rate'],
      heldBytes: most['export-held-bytes'],
    }),
    deletionTimes: defined({
      logoutMs: waits['deletion-logout'],
      removeWaitMs: waits['deletion-remove'],
      inventoryWaitMs: waits['deletion-inventory'],
      keepMs: waits['deletion-keep'],
      leaseMs: waits['deletion-lease'],
      checkpointMs: waits['deletion-checkpoint'],
      syncMs: every.deletions ?? 0,
    }),
    sleepTimes: defined({
      tickMs: every.sleep ?? 0,
      wakeMs: waits['sleep-wake'],
      retryMs: waits['sleep-retry'],
      youngMs: waits['sleep-young'],
      viewerEveryMs: waits['sleep-viewer'],
      stopAcceptMs: waits['sleep-stop'],
    }),
    snapshotCollect: { firstMs: every.snapshots ?? never, everyMs: every.snapshots ?? never },
    oidcLimits: defined({ requestMs: waits.oidc, answerBytes: most['oidc-answer-bytes'] }),
    clientMetadataFetch: defined({ ...network, timeoutMs: waits['client-document'] }),
  }) as HubOptions;
}

/** Telegram's times for a patience, each less in the same measure. */
function telegramTimes(patience: number | undefined): Partial<TelegramTimes> {
  if (patience === undefined) return {};
  const less = (ms: number) => (ms * patience) / 20_000;
  return {
    pollSeconds: Math.max(1, Math.floor(less(TELEGRAM_TIMES.pollSeconds))),
    backoffMs: TELEGRAM_TIMES.backoffMs.map(less),
    refusedMs: less(TELEGRAM_TIMES.refusedMs),
    conflictMs: less(TELEGRAM_TIMES.conflictMs),
    emptyMinMs: less(TELEGRAM_TIMES.emptyMinMs),
    requestMs: patience,
  };
}

/** Without what is undefined, so that the hub's own times stand. */
function defined<T extends object>(given: T): T {
  return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) as T;
}

/** Makes one round of one of the hub's parts. */
const ROUNDS: Record<Round, (hub: Hub) => unknown> = {
  routines: ({ context }) => context.server!.routines.tick(),
  'line-tells': ({ context }) => context.server!.lineTells.tick(),
  asks: ({ context }) => context.server!.asks.tick(),
  fits: ({ context }) => context.server!.fits.tick(),
  devices: ({ context }) => context.server!.devices?.pump(),
  'device-waits': async ({ context }) => {
    for (const { id } of context.server!.accounts.users()) await context.server!.deviceWaits?.check(id);
  },
  jobs: ({ context }) => context.server!.jobs.sweep(),
  uploads: ({ context }) => context.server!.uploads.sweep(),
  'given-files': ({ context }) => context.server!.givenFiles.sweep(),
  runs: ({ context }) => context.server!.chat.sweep(),
  provisioning: ({ context }) => context.server!.provisioning?.sync(),
  sleep: ({ context }) => context.server!.sleep.tick(),
  invitations: ({ context }) => context.server!.invitations.tick(),
  galleries: ({ context }) => context.server!.galleries.round(),
  snapshots: ({ context }) => context.server!.snapshots.collect({ share: true }),
  libraries: ({ context }) => context.libraries.collect(),
  playbooks: ({ context }) => context.server!.playbooks.sweep(),
  index: ({ context }) => context.server!.embed?.tick(),
  oauth: ({ context }) => context.server!.oauth?.sweep(),
  files: async ({ context }) => {
    const { showing } = await context.accountFiles.sweep();
    for (const owner of showing) await context.server!.entryShares.sweep(owner);
  },
  deletions: ({ context }) => context.server!.deletions.sync(),
  // Only the scripts of tiles look for these.
  suspensions: ({ context }) => context.libraries.collect(),
  mail: ({ context }) => context.server!.mail?.tick(),
};

/** What the hub does in later turns of its loop is done, with what it reads and writes for that, however long the disk takes. */
async function turns({ context }: Hub): Promise<void> {
  const until = performance.now() + 2000;
  for (let quiet = 0; quiet < 3 && performance.now() < until; ) {
    await asleep(0);
    const reads = context.accountFiles.waiting > 0 || process.getActiveResourcesInfo().some((one) => one.startsWith('FSReq'));
    quiet = reads ? 0 : quiet + 1;
  }
}

/** What the hub changed of the accounts' records is in their files, where a test may look; what could not be kept is in the log. */
async function kept({ context }: Hub): Promise<void> {
  const { accounts, accountRecords } = context.server ?? {};
  await Promise.allSettled((accounts?.users() ?? []).map(async ({ id }) => (await accountRecords!.of(id)).saved()));
}

async function settled({ hub }: Running): Promise<void> {
  const { context } = hub;
  // What one part does may give another something to do.
  for (let i = 0; i < 2; i++) {
    await turns(hub);
    await context.server?.mail?.idle();
    await context.libraries.settled();
    await context.server?.proposals?.settled();
    await context.server?.deletions.settled();
    await kept(hub);
  }
  await turns(hub);
  await kept(hub);
}

async function start(env: Record<string, string>, settings: TrialSettings): Promise<{ id: string }> {
  let config;
  try {
    config = loadConfig(env, []);
  } catch (error) {
    throw new Refused(422, (error as Error).message);
  }
  const log: string[] = [];
  let hub: Hub;
  try {
    hub = createHub(config, { log: (line) => log.push(line), ...optionsOf(settings) });
  } catch (error) {
    throw new Refused(422, (error as Error).message);
  }
  const streams = new Set<LiveStream>();
  const { live } = hub.context;
  const answer = live.answer.bind(live);
  live.answer = (c, options) =>
    answer(c, {
      ...options,
      subscribe(stream) {
        streams.add(stream);
        const left = options.subscribe(stream);
        return () => {
          streams.delete(stream);
          left();
        };
      },
    });
  // Nobody asks the server to read its copy of the gallery, and pages hear of it once that is done. So it is done
  // before anybody connects, however busy the machine is.
  const galleries = hub.context.server?.galleries;
  const read = galleries?.loadBuild.bind(galleries);
  let isRead: Promise<void> | undefined;
  if (galleries && read) galleries.loadBuild = () => (isRead = read());
  try {
    await hub.start();
    await isRead;
  } catch (error) {
    await hub.close().catch(() => {});
    throw new Refused(422, (error as Error).message);
  }
  const id = String(++made);
  hubs.set(id, { hub, streams, log });
  return { id };
}

const MOVES = {
  async told({ hub, streams, log }: Running, { mark }: { mark: number }) {
    await turns(hub);
    for (const user of hub.context.bus.users()) await hub.context.bus.settled(user);
    const event = { event: 'trial', data: mark };
    for (const stream of streams) stream.send(event);
    return { log: log.splice(0) };
  },
  async round({ hub }: Running, { name }: { name: Round }) {
    await ROUNDS[name](hub);
    await kept(hub);
    return {};
  },
  async settled(running: Running) {
    await settled(running);
    return {};
  },
  async person({ hub }: Running, { handle, name, password, address }: NewPerson) {
    const { accounts } = hub.context.server!;
    const invitation = accounts.createInvitation({ handle: null, note: null, madeBy: null, total: 1_000_000, registration: 'invite' });
    if (!invitation.ok) throw new Refused(400, `no invitation for ${handle}: ${invitation.reason}`);
    const joined = accounts.acceptInvite(invitation.code, { handle, name, password: password === undefined ? 'nobody knows it' : await hashPassword(password) });
    if (!joined.ok) throw new Refused(400, `no account for ${handle}: ${joined.reason}`);
    if (address !== undefined) {
      const stored = accounts.setAddress(joined.user.id, parseAddress(address)!);
      if (!stored.ok) throw new Refused(400, `${address} is not for ${handle}: ${stored.reason}`);
    }
    return { session: accounts.createSession(joined.user.id) };
  },
  async session({ hub }: Running, { handle }: { handle: string }) {
    const { accounts } = hub.context.server!;
    return { session: accounts.createSession(known(hub, handle)) };
  },
  async workspace({ hub }: Running, { handle, to }: { handle: string; to: WorkspaceMode }) {
    const user = known(hub, handle);
    const { accounts, snapshots } = hub.context.server!;
    await boardCameToHub(hub.context, user, accounts.moveWorkspace(user, to));
    // Who never had a workspace gets the board of a new account.
    if (to === 'hub' && !(await snapshots.get(user, 'published'))) await seedHubBoard(hub.context, user, 'en');
    return {};
  },
  async close({ hub }: Running) {
    await hub.close();
    return {};
  },
};

function known(hub: Hub, handle: string): string {
  const account = hub.context.server?.accounts.byHandle(handle);
  if (!account) throw new Refused(400, `there is no account ${handle}`);
  return account.id;
}

async function admin(env: Record<string, string>, args: string[], input: string, { reach, waits = {} }: TrialSettings): Promise<AdminRun> {
  const out: string[] = [];
  const err: string[] = [];
  let config;
  try {
    config = loadConfig(env, []);
  } catch (error) {
    return { code: 1, out, err: [`Configuration error: ${(error as Error).message}`] };
  }
  const io = {
    out: (line: string) => out.push(line),
    err: (line: string) => err.push(line),
    in: () => input,
    inBytes: (max: number) => Buffer.from(input).subarray(0, max),
  };
  const code = await runCommand(args, config, io, undefined, { ca: reach?.authority, timeoutMs: waits.patience });
  return { code, out, err };
}

async function answer(url: string, body: any): Promise<object> {
  if (url === '/hubs') return start(body.env, body.settings);
  if (url === '/admin') return admin(body.env, body.args, body.input, body.settings);
  if (url === '/clock') return { now: moveClock(body) };
  const [, id = '', move = ''] = /^\/hubs\/(\d+)\/(\w+)$/.exec(url) ?? [];
  const running = hubs.get(id);
  if (!running || !Object.hasOwn(MOVES, move)) throw new Refused(404, `there is no ${url}`);
  if (move === 'close') hubs.delete(id);
  return MOVES[move as keyof typeof MOVES](running, body as never);
}

const server = http.createServer((request, response) => {
  const parts: Buffer[] = [];
  request.on('data', (part: Buffer) => parts.push(part));
  request.on('end', () => {
    const say = (status: number, body: object) => void response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    void (async () => answer(request.url ?? '', JSON.parse(Buffer.concat(parts).toString('utf8'))))().then(
      (body) => say(200, body),
      (error: Error) => say(error instanceof Refused ? error.status : 500, { error: error instanceof Refused ? error.message : (error.stack ?? String(error)) }),
    );
  });
});
server.keepAliveTimeout = 0;
server.listen(process.argv[2], () => console.log('ready'));
process.stdin.on('end', () => process.exit(0)).resume();
