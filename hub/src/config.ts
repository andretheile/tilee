import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HANDLE_PATTERN, serverNameOf } from '@tilee/rules/addresses';
import { parseAddress, parseMailbox } from './addresses.ts';
import { readPasswordFile, type MailSettings } from './mail.ts';
import { parseMcpSettings, type McpSettings } from './mcp-settings.ts';
import { parseMetricsSettings } from './metrics-settings.ts';
import type { OperatorFileSetting } from './operator-texts.ts';
import { parseOidcFile, type OidcSettings } from './oidc-settings.ts';
import { ownBuild, type OwnBuild } from './own-build.ts';
import { parsePasskeySettings, type PasskeySettings } from './passkey-settings.ts';
import { readTelegramToken, TELEGRAM_API } from './telegram.ts';
import { GALLERY_API, readGalleryKey, type GalleryAccountSettings } from './gallery-host.ts';
import { parseClientAddressHeader, parseTrustedProxies } from './proxies.ts';
import { parseGalleries, type GallerySetting } from './gallery-settings.ts';
import { DEFAULT_APP_NAME, GALLERY_REPOSITORY_URL, type HubMode, type Registration, type WorkspaceMode } from './shared/types.ts';
import type { TileLibrariesMode } from './tile-library-rules.ts';
import { MAX_WORKERS } from './workers.ts';


/**
 * The only account in local mode, its id and its handle alike. Every layer takes an account's id all the
 * same, so that both modes run the same code.
 */
export const LOCAL_USER = 'local';

export interface HubConfig {
  appName: string;
  /**
   * `local`: one user, the board is read from WORKSPACE_DIR, no login.
   * `server`: accounts, and boards come from snapshots uploaded by each user's runner.
   */
  mode: HubMode;
  /** Address both listeners bind to (HOST). 127.0.0.1 by default; a container sets 0.0.0.0. */
  host: string;
  port: number;
  publicOrigin: string;
  widgetPort: number;
  widgetOrigin: string;
  /**
   * Extra `Host` values the shell listener accepts (ALLOWED_HOSTS), for example `hub:4400` for
   * requests from workspace containers. Pages requested on these are not redirected.
   */
  extraHosts: string[];
  /**
   * Addresses (or CIDR ranges) of reverse proxies (TRUSTED_PROXIES). Only a request whose
   * connection comes from one of them has its X-Forwarded-For believed, for rate limits.
   */
  trustedProxies: string[];
  /**
   * CLIENT_ADDRESS_HEADER, lower-cased (for Cloudflare `cf-connecting-ip`), or null: the header in
   * which the proxy in front passes the visitor's own address. Believed only from TRUSTED_PROXIES,
   * and only when it holds exactly one valid address (proxies.ts).
   */
  clientAddressHeader: string | null;
  dataDir: string;
  /** Workspace repo per user. Local mode has exactly one entry, for `local`; server mode none. */
  workspaces: Record<string, string>;
  /** Built shell (`shell/dist`), served in production mode. */
  shellDistDir: string;
  /** Source of the shell, served through Vite in dev mode. */
  shellSourceDir: string;
  dev: boolean;
  /** EXPLORE=on: `/explore` lists the pages that chose to be listed. */
  explore: boolean;
  /**
   * PAGES=on: accounts can have a page. Off by default: then no page exists,
   * "on my page" cannot be set, and flags stored earlier have no effect anywhere.
   */
  pages: boolean;
  /**
   * SEARCH_ENGINES=on: search engines may show the hub's own pages for visitors (search-engines.ts), where
   * REGISTRATION=open. Off (or left out, as in a config made by hand) unless the administrator switches it
   * on. Server mode only.
   */
  searchEngines?: boolean;
  /** MAX_PAGE_ACCOUNTS: how many page accounts a user may manage. */
  maxPageAccounts: number;
  /**
   * DATA_LIMIT_MB, in bytes: how much stored widget data a user may have in all, default 200 MB.
   * A write beyond it answers 413 `storage_full`.
   */
  dataLimitBytes: number;
  /**
   * GIVEN_FILES_ARRIVING_MB, how many bytes of given files may be on their
   * way into the hub at once, from every account together (64 MB when not set); and
   * GIVEN_FILES_MB_PER_DAY, how many an account may give in a day (1024 MB). Optional for test configs.
   */
  givenArrivingBytes?: number;
  givenBytesPerDay?: number;
  /**
   * ADMINS: the handles of the administrators, who make invitations from the page. Only
   * persons count; a page account named here is ignored (hub.ts logs it once at start).
   */
  admins: string[];
  /** MAX_WORKSPACES: how many managed workspaces the server holds, default 8. */
  maxWorkspaces: number;
  /** MAX_ACCOUNTS: how many person accounts the server holds in total, default 1000. Optional for hand-built test configs. */
  maxAccounts?: number;
  /**
   * MAX_PEOPLE: how many persons' accounts the server holds, page
   * accounts not counted, at most MAX_ACCOUNTS; null (or left out, as in a config made by hand) when
   * not set: no such limit, and MAX_ACCOUNTS alone holds.
   */
  maxPeople?: number | null;
  /** REGISTRATION: `open`, `invite` (default), or `closed`. */
  registration: Registration;
  /**
   * REVISION: the commit the image was built from (the build argument of docker/hub.Dockerfile),
   * which /api/health names; null (or left out, as in a config made by hand) for a build without it.
   */
  revision?: string | null;
  /** What the hub may say of its own build to another server (own-build.ts); left out in a config made by hand. */
  ownBuild?: OwnBuild;
  /** SERVERS: whether tiles can be shared with people on other Tilee servers (docs/between-servers.md). Server mode only; left out is off. */
  servers?: boolean;
  /** WORKSPACE_MODE: `provisioned` (the default), `byo`, or `hybrid`. Optional for hand-built test configs. */
  workspaceMode?: WorkspaceMode;
  /**
   * ACCOUNTS_LEFT_SHOWN: while REGISTRATION is open, the sign-in options
   * say how many accounts are left; on when not set. Server mode only. Optional for hand-built test
   * configs, which have the default.
   */
  accountsLeftShown?: boolean;
  /**
   * MAX_SIGNUPS_PER_DAY: how many codes open sign-ups may ask for in 24
   * hours, from everyone together (100 when not set). Optional for hand-built test configs.
   */
  maxSignupsPerDay?: number;
  /**
   * TILE_LIBRARIES: `hub` (the default) serves the scripts a tile names
   * at the two code hosts from the tiles' origin; `direct` lets each viewer's browser ask the hosts.
   * Optional for hand-built test configs, which have the default.
   */
  tileLibraries?: TileLibrariesMode;
  /**
   * UPLOADS_LIMIT_MB: what one account's workspace may keep on the hub's
   * disk of its snapshots, sites and history and the files and pictures it gave its person
   * together, beside DATA_LIMIT_MB (100 MB when not set).
   */
  uploadsLimitBytes?: number;

  /**
   * GALLERIES and PRODUCT_GALLERY_URL: the galleries the hub follows,
   * in their order, each with its id and address (gallery-settings.ts). Unset in a hand-built test
   * config: the product's own, from the build.
   */
  galleries?: GallerySetting[];

  /**
   * PROVISIONER_SOCKET: the Unix socket the hub also listens on for the provisioner, or
   * null. Null: the hub makes no workspace, and the administrator makes them with
   * scripts/add-workspace. Server mode only; a local hub never reads it.
   */
  provisionerSocket: string | null;
  /**
   * EMBED_URL: the embedding service, such as http://board-embed:8080, which
   * compose.embed.yaml sets; null without one, and then there is no index and the search goes
   * by words only.
   */
  embedUrl: string | null;
  /**
   * Mail: set up when MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE
   * are all set, which compose.mail.yaml does; null otherwise, and then nothing that sends mail
   * is active: no codes, no registering with an address, no new password by mail. Server mode only.
   */
  mail: MailSettings | null;
  /** PRIVACY_FILE: the privacy notice, shown at /privacy; null: no notice and no link. */
  privacyFile: string | null;
  /**
   * IMPRINT_FILE: the operator's imprint, shown at /imprint and /impressum;
   * null (or left out, as in a config made by hand) without one: no imprint and no link. Server mode only.
   */
  imprintFile?: string | null;
  /**
   * TERMS_FILE: the operator's terms of use, shown at /terms and
   * /nutzungsbedingungen, which making an account in the page takes the acceptance of; null (or left
   * out, as in a config made by hand) without them: no terms, no link and no box. Server mode only.
   */
  termsFile?: string | null;
  /**
   * HUB_WORKERS: the worker threads of the hub's own process that do its heavy work beside its main
   * loop, default 2.
   */
  workers: number;
  /** The web front's program (crates/front), which answers on the hub's two ports. */
  frontProgram: string;
  /** The program that draws a picture anew (crates/pictures), started for each one. */
  pictureProgram: string;
  /**
   * PUBLISH_ARRIVING_MB, how many bytes of publishes' bodies may be on
   * their way into the hub at once, from every account together (64 MB when not set). Optional, so that
   * a config made by hand (the tests) has the default.
   */
  publishArrivingBytes?: number;
  /** PUBLISH_MB_PER_DAY, the bytes of published widgets and sites together an account takes a day (100 MB). */
  publishBytesPerDay?: number;
  /** SNAPSHOT_CACHE_MB, in bytes: RAM budget for the hub's in-memory snapshot LRU cache (default 128 MB). */
  snapshotCacheBytes?: number;
  /**
   * SLEEP_AFTER, in milliseconds: how long a workspace has nothing to do before it sleeps,
   * 30 minutes when not set; 0 switches sleeping off for the server. It needs a
   * provisioner whose PROVISION_SLEEP is on. Optional, so that a config made by hand (the tests) has
   * the default.
   */
  sleepAfterMs?: number;
  /** SLEEP_REFRESH_EVERY, in milliseconds: a refresh with `whileAsleep` wakes a workspace at most this often, 60 minutes when not set. */
  sleepRefreshEveryMs?: number;
  /**
   * TELEGRAM_TOKEN_FILE: the server's bot, whose token lies in that file, which
   * compose.telegram.yaml mounts; null without it, and then nothing of Telegram is active. Optional,
   * so that a config made by hand (the tests) has none.
   */
  telegram?: TelegramSettings | null;
  /**
   * GALLERY_TOKEN_FILE: the hub's technical account at the gallery's host, whose token lies in that
   * file, which compose.gallery.yaml mounts; null without it, and then a person shares a tile with
   * everyone by a download. GALLERY_PROPOSE_REPOSITORY names the repository it proposes to, the
   * product's gallery when not set. Optional, so that a config made by hand (the tests) has none.
   */
  galleryAccount?: GalleryAccountSettings | null;
  /** The listener for Prometheus (`METRICS_PORT`); none when null or left out. */
  metricsPort?: number | null;
  /** Its address (`METRICS_HOST`, an IP address, default `127.0.0.1`). */
  metricsHost?: string;
  /** The file of its token (`METRICS_TOKEN_FILE`), needed on any address but a loopback one. */
  metricsTokenFile?: string | null;
  /** The file of the token that reads the events there (`EVENTS_TOKEN_FILE`); without it nothing is kept of them. */
  eventsTokenFile?: string | null;
  /**
   * PASSKEYS=on and PASSKEY_ALGORITHMS: the algorithms a server with passkeys
   * switched on accepts, in order of preference; null (or left out, as in a config made by hand) while
   * passkeys are off, which is the default. Server mode only.
   */
  passkeys?: PasskeySettings | null;
  /** PASSKEY_ALGORITHMS is set while passkeys are off: not read, and said once in the log at start. */
  passkeyAlgorithmsIgnored?: boolean;
  /**
   * OIDC_FILE: the identity providers people may sign in with beside the password (oidc-settings.ts);
   * null (or left out, as in a config made by hand) while it is not set. Server mode only.
   */
  oidc?: OidcSettings | null;
  /**
   * MCP=on and MCP_REDIRECT_HOSTS: people may let an AI app of their own use their board through the
   * hub's MCP endpoint, with a sign-in at the hub (mcp-settings.ts); null (or left out, as in a
   * config made by hand) while it is off, which is the default. Server mode only.
   */
  mcp?: McpSettings | null;
  /**
   * MAILBOXES=on: a person may connect a mailbox for their assistant to read in their workspace
   * (mailboxes-api.ts). Off (or left out, as in a config made by hand) unless the administrator
   * switches it on. Server mode only.
   */
  mailboxes?: boolean;
  /**
   * DEVICE_NOTIFICATIONS: notifications on a person's own devices (web push, devices.ts). On unless
   * the administrator switches it off; off (or left out, as in a config made by hand) otherwise.
   * Server mode only, and only where PUBLIC_ORIGIN is https or this machine (devicePushOn).
   */
  deviceNotifications?: boolean;
}

/** The bot's token file, and the address of Telegram's API. */
export interface TelegramSettings {
  /** Read at start and at every request; never from the environment, never written anywhere. */
  tokenFile: string;
  /** TELEGRAM_API_URL: https://api.telegram.org, which a server never changes; only the tests point it at a stand-in on this machine. */
  apiUrl: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));
// Same depth from hub/src and from hub/dist, so this works both from source and from the build.
const repoRoot = path.resolve(here, '..', '..');

function parsePort(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${name} must be a port number, got "${value}"`);
  }
  return port;
}

function parseOrigin(name: string, value: string | undefined, fallback: string): string {
  const raw = value === undefined || value === '' ? fallback : value;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an origin such as http://localhost:4400, got "${raw}"`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${name} must use http or https, got "${raw}"`);
  }
  return url.origin;
}

/** This server's name in the full addresses of its people and tiles, such as `tilee.example` in `anna@tilee.example` (rules/addresses.ts). */
export function serverName(config: Pick<HubConfig, 'publicOrigin'>): string {
  return serverNameOf(config.publicOrigin);
}

function parseMode(value: string | undefined): HubMode {
  const mode = (value ?? '').trim().toLowerCase();
  if (mode === '' || mode === 'local') return 'local';
  if (mode === 'server') return 'server';
  throw new Error(`MODE must be "local" or "server", got "${value}"`);
}

/** ALLOWED_HOSTS: comma-separated `host` or `host:port` values, as they appear in a Host header. */
function parseHosts(value: string | undefined): string[] {
  const hosts: string[] = [];
  for (const raw of (value ?? '').split(',')) {
    const host = raw.trim().toLowerCase();
    if (!host) continue;
    if (!/^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/.test(host)) {
      throw new Error(`ALLOWED_HOSTS entries are host names with an optional port, such as hub:4400; got "${raw.trim()}"`);
    }
    hosts.push(host);
  }
  return hosts;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): HubConfig {
  const port = parsePort('PORT', env.PORT, 4400);
  const widgetPort = parsePort('WIDGET_PORT', env.WIDGET_PORT, 4401);
  const publicOrigin = parseOrigin('PUBLIC_ORIGIN', env.PUBLIC_ORIGIN, `http://localhost:${port}`);
  const widgetOrigin = parseOrigin('WIDGET_ORIGIN', env.WIDGET_ORIGIN, `http://localhost:${widgetPort}`);
  if (publicOrigin === widgetOrigin) {
    throw new Error('WIDGET_ORIGIN must differ from PUBLIC_ORIGIN: widgets never run on the shell origin');
  }
  const mode = parseMode(env.MODE);
  const trustedProxies = parseTrustedProxies(env.TRUSTED_PROXIES);
  const provisionerSocket = mode === 'server' ? parseSocketPath(env.PROVISIONER_SOCKET) : null;
  const registration = parseRegistration(env.REGISTRATION);
  const workspaceMode = parseWorkspaceMode(env.WORKSPACE_MODE);
  const mail = mode === 'server' ? parseMail(env) : null;
  const privacyFile = mode === 'server' ? parseOperatorFile('PRIVACY_FILE', env.PRIVACY_FILE) : null;
  const imprintFile = mode === 'server' ? parseOperatorFile('IMPRINT_FILE', env.IMPRINT_FILE) : null;
  const termsFile = mode === 'server' ? parseOperatorFile('TERMS_FILE', env.TERMS_FILE) : null;
  // A local hub has no accounts: REGISTRATION means nothing there.
  if (mode === 'server') checkOpenRegistration({ registration, workspaceMode, mail, privacyFile, provisionerSocket });
  const maxAccounts = parseMaxAccounts(env.MAX_ACCOUNTS);
  return {
    appName: env.APP_NAME?.trim() || DEFAULT_APP_NAME,
    mode,
    host: env.HOST?.trim() || '127.0.0.1',
    port,
    publicOrigin,
    widgetPort,
    widgetOrigin,
    extraHosts: parseHosts(env.ALLOWED_HOSTS),
    trustedProxies,
    clientAddressHeader: parseClientAddressHeader(env.CLIENT_ADDRESS_HEADER, trustedProxies),
    dataDir: path.resolve(env.DATA_DIR || './data'),
    // In server mode the hub never reads a workspace folder.
    workspaces: mode === 'local' ? { [LOCAL_USER]: path.resolve(env.WORKSPACE_DIR || './dev-workspace') } : {},
    shellDistDir: path.resolve(env.SHELL_DIST_DIR || path.join(repoRoot, 'shell', 'dist')),
    shellSourceDir: path.join(repoRoot, 'shell'),
    dev: argv.includes('--dev'),
    explore: parseSwitch('EXPLORE', env.EXPLORE),
    pages: parseSwitch('PAGES', env.PAGES),
    searchEngines: mode === 'server' && parseSwitch('SEARCH_ENGINES', env.SEARCH_ENGINES),
    maxPageAccounts: parseCount('MAX_PAGE_ACCOUNTS', env.MAX_PAGE_ACCOUNTS, 5),
    dataLimitBytes: parseMegabytes('DATA_LIMIT_MB', env.DATA_LIMIT_MB, 200),
    givenArrivingBytes: parseMegabytes('GIVEN_FILES_ARRIVING_MB', env.GIVEN_FILES_ARRIVING_MB, 64),
    givenBytesPerDay: parseMegabytes('GIVEN_FILES_MB_PER_DAY', env.GIVEN_FILES_MB_PER_DAY, 1024),
    admins: parseAdmins(env.ADMINS),
    maxWorkspaces: parseCount('MAX_WORKSPACES', env.MAX_WORKSPACES, 8),
    maxAccounts,
    maxPeople: parseMaxPeople(env.MAX_PEOPLE, maxAccounts),
    // On unless switched off, in server mode only (a local hub has no accounts).
    accountsLeftShown: mode === 'server' && parseSwitch('ACCOUNTS_LEFT_SHOWN', env.ACCOUNTS_LEFT_SHOWN, true),
    maxSignupsPerDay: parseCount('MAX_SIGNUPS_PER_DAY', env.MAX_SIGNUPS_PER_DAY, DEFAULT_MAX_SIGNUPS_PER_DAY),
    tileLibraries: parseTileLibraries(env.TILE_LIBRARIES),
    uploadsLimitBytes: parseMegabytes('UPLOADS_LIMIT_MB', env.UPLOADS_LIMIT_MB, DEFAULT_UPLOADS_LIMIT_MB),
    registration,
    revision: parseRevision(env.REVISION),
    ownBuild: ownBuild(env),
    workspaceMode,
    provisionerSocket,
    embedUrl: parseEmbedUrl(env.EMBED_URL),
    galleries: parseGalleries(env.GALLERIES, env.PRODUCT_GALLERY_URL),
    mail,
    privacyFile,
    imprintFile,
    termsFile,
    workers: parseWorkers(env.HUB_WORKERS),
    // Where cargo puts it; the image has it at the same place.
    frontProgram: path.join(repoRoot, 'target', 'release', 'tilee-front'),
    pictureProgram: path.join(repoRoot, 'target', 'release', 'tilee-picture'),
    publishArrivingBytes: parseMegabytes('PUBLISH_ARRIVING_MB', env.PUBLISH_ARRIVING_MB, 64),
    publishBytesPerDay: parseMegabytes('PUBLISH_MB_PER_DAY', env.PUBLISH_MB_PER_DAY, 100),
    snapshotCacheBytes: parseMegabytes('SNAPSHOT_CACHE_MB', env.SNAPSHOT_CACHE_MB, 128),
    sleepAfterMs: parseMinutes('SLEEP_AFTER', env.SLEEP_AFTER, 30, 0),
    sleepRefreshEveryMs: parseMinutes('SLEEP_REFRESH_EVERY', env.SLEEP_REFRESH_EVERY, 60, 1),
    telegram: mode === 'server' ? parseTelegram(env) : null,
    galleryAccount: mode === 'server' ? parseGalleryAccount(env) : null,
    // Off unless the administrator switches it on, in server mode only.
    ...passkeySettings(mode === 'server' && parseSwitch('PASSKEYS', env.PASSKEYS), env.PASSKEY_ALGORITHMS, publicOrigin),
    // Off unless the administrator names a file of providers, in server mode only.
    oidc: mode === 'server' ? parseOidcFile(env.OIDC_FILE, publicOrigin) : null,
    // Off unless the administrator switches it on, in server mode only.
    mcp: parseMcpSettings(mode === 'server' && parseSwitch('MCP', env.MCP), env.MCP_REDIRECT_HOSTS, publicOrigin),
    servers: mode === 'server' && parseServers(env.SERVERS, publicOrigin),
    // Off unless the administrator switches it on, in server mode only.
    mailboxes: mode === 'server' && parseSwitch('MAILBOXES', env.MAILBOXES),
    // On unless the administrator switches it off, in server mode only.
    deviceNotifications: mode === 'server' && parseSwitch('DEVICE_NOTIFICATIONS', env.DEVICE_NOTIFICATIONS, true),
    ...parseMetricsSettings(env, port, widgetPort),
  };
}

/**
 * SERVERS: off unless the administrator switches it on. Other servers find this one at its address and
 * believe it because of that address's certificate, so it has to be https, at a name.
 */
function parseServers(value: string | undefined, publicOrigin: string): boolean {
  if (!parseSwitch('SERVERS', value)) return false;
  const { protocol, hostname } = new URL(publicOrigin);
  if (protocol !== 'https:') throw new Error(`SERVERS=on needs an https PUBLIC_ORIGIN, which other servers can check; it is ${publicOrigin}`);
  if (hostname.startsWith('[') || net.isIP(hostname) !== 0) throw new Error(`SERVERS=on needs a PUBLIC_ORIGIN with a name, by which other servers know this one; it is ${publicOrigin}`);
  return true;
}

/**
 * Whether the hub offers notifications on devices: switched on, in server mode, and at an address
 * where a browser gives push (https, or this machine, which browsers count as secure).
 */
export function devicePushOn(config: Pick<HubConfig, 'mode' | 'deviceNotifications' | 'publicOrigin'>): boolean {
  if (config.mode !== 'server' || config.deviceNotifications !== true) return false;
  const url = new URL(config.publicOrigin);
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname.endsWith('.localhost') || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
}

/** PASSKEYS and PASSKEY_ALGORITHMS; the list is read only while passkeys are on. */
function passkeySettings(on: boolean, algorithms: string | undefined, publicOrigin: string): Pick<HubConfig, 'passkeys' | 'passkeyAlgorithmsIgnored'> {
  return { passkeys: parsePasskeySettings(on, algorithms, publicOrigin), passkeyAlgorithmsIgnored: !on && (algorithms ?? '').trim() !== '' };
}

/**
 * The bot is set up by TELEGRAM_TOKEN_FILE alone. A token in the environment is
 * refused, so that it is never in an environment listing; the file must be readable and hold a token
 * (its text is never in the message). TELEGRAM_API_URL may only be Telegram's own address, or one on
 * this machine for the tests' stand-in, so that no setting can send the token anywhere else.
 */
function parseTelegram(env: NodeJS.ProcessEnv): TelegramSettings | null {
  for (const name of ['TELEGRAM_TOKEN', 'TELEGRAM_BOT_TOKEN']) {
    if ((env[name] ?? '') !== '') throw new Error(`${name} is set: the bot's token is never in the environment. Put it into a file and name the file in TELEGRAM_TOKEN_FILE (docker/README.md, "Telegram")`);
  }
  const file = (env.TELEGRAM_TOKEN_FILE ?? '').trim();
  if (!file) return null;
  try {
    readTelegramToken(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(`TELEGRAM_TOKEN_FILE ${file} cannot be read by the hub's user or holds no bot token (${code ?? 'not a token'}): it holds the bot's token and must be readable by the user the hub runs as (docker/README.md, "Telegram")`);
  }
  const raw = (env.TELEGRAM_API_URL ?? '').trim();
  if (!raw) return { tokenFile: file, apiUrl: TELEGRAM_API };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`TELEGRAM_API_URL must be ${TELEGRAM_API}, or a stand-in on this machine for tests, got "${raw}"`);
  }
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/' && !url.search && !url.username;
  if (url.origin !== TELEGRAM_API && !local) throw new Error(`TELEGRAM_API_URL must be ${TELEGRAM_API}, or a stand-in on this machine for tests, got "${raw}"`);
  return { tokenFile: file, apiUrl: url.origin };
}

/**
 * The gallery's account is set up by GALLERY_TOKEN_FILE alone. A token in the environment is refused,
 * so that it is never in an environment listing; the file must be readable and hold a token (its text
 * is never in the message). GALLERY_API_URL may only be the host's own address, or one on this
 * machine for the tests' stand-in, so that no setting can send the token anywhere else.
 */
function parseGalleryAccount(env: NodeJS.ProcessEnv): GalleryAccountSettings | null {
  for (const name of ['GALLERY_APP_KEY', 'GALLERY_TOKEN', 'GITHUB_TOKEN']) {
    if ((env[name] ?? '') !== '') throw new Error(`${name} is set: the gallery App's key is never in the environment. Put it into gallery-app-key.pem beside the compose files (docker/README.md, "Proposing tiles to the gallery")`);
  }
  const file = (env.GALLERY_APP_KEY_FILE ?? '').trim();
  const appId = (env.GALLERY_APP_ID ?? '').trim();
  const named = (env.GALLERY_PROPOSE_REPOSITORY ?? '').trim();
  if (!file && !appId) {
    if (named) throw new Error('GALLERY_PROPOSE_REPOSITORY is set without the gallery App: the hub proposes tiles only through its App (compose.gallery.yaml)');
    return null;
  }
  if (!appId) throw new Error('GALLERY_APP_KEY_FILE is set and GALLERY_APP_ID is not: with compose.gallery.yaml, .env names the App\'s id (docker/README.md, "Proposing tiles to the gallery")');
  if (!file) throw new Error('GALLERY_APP_ID is set and GALLERY_APP_KEY_FILE is not: the App\'s private key is mounted by compose.gallery.yaml, which COMPOSE_FILE names (docker/README.md, "Proposing tiles to the gallery")');
  if (!/^[1-9][0-9]{0,15}$/.test(appId)) throw new Error(`GALLERY_APP_ID must be the App's id, a number, got "${appId.slice(0, 40)}"`);
  try {
    readGalleryKey(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(`GALLERY_APP_KEY_FILE ${file} cannot be read by the hub's user or holds no RSA private key (${code ?? 'not a key'}): it holds the gallery App's private key, gallery-app-key.pem, and must be readable by the user the hub runs as (docker/README.md, "Proposing tiles to the gallery")`);
  }
  const repository = named || GALLERY_REPOSITORY_URL.replace(/^https:\/\/github\.com\//, '');
  const parts = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(repository);
  if (!parts || parts[2] === '.' || parts[2] === '..') throw new Error(`GALLERY_PROPOSE_REPOSITORY must be <owner>/<name> of a repository at the gallery's host, got "${repository.slice(0, 200)}"`);
  const raw = (env.GALLERY_API_URL ?? '').trim();
  const settings = { appId, keyFile: file, owner: parts[1]!, repo: parts[2]! };
  if (!raw) return { ...settings, apiUrl: GALLERY_API };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`GALLERY_API_URL must be ${GALLERY_API}, or a stand-in on this machine for tests, got "${raw.slice(0, 200)}"`);
  }
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/' && !url.search && !url.username && !url.password;
  if (url.origin !== GALLERY_API && !local) throw new Error(`GALLERY_API_URL must be ${GALLERY_API}, or a stand-in on this machine for tests, got "${raw.slice(0, 200)}"`);
  return { ...settings, apiUrl: url.origin };
}

/** A number of whole minutes, from `min` to a week, as milliseconds. */
function parseMinutes(name: string, value: string | undefined, fallback: number, min: number): number {
  if (value === undefined || value.trim() === '') return fallback * 60_000;
  const n = Number(value);
  if (!/^\s*\d+\s*$/.test(value) || !Number.isInteger(n) || n < min || n > 10_080) throw new Error(`${name} must be a whole number of minutes from ${min} to 10080, got "${value}"`);
  return n * 60_000;
}

/** HUB_WORKERS: 1 to MAX_WORKERS, 2 when not set. */
function parseWorkers(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 2;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_WORKERS) throw new Error(`HUB_WORKERS must be a whole number from 1 to ${MAX_WORKERS}, got "${value}"`);
  return n;
}

/** The four settings that together set mail up. */
const MAIL_REQUIRED = ['MAIL_FROM', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD_FILE'] as const;

/**
 * Mail's settings, or null while none of the four that set it up is set. With
 * only some of them, or a password file the hub's user cannot read, the hub does not start.
 */
function parseMail(env: NodeJS.ProcessEnv): MailSettings | null {
  // Each read by its name, so that e2e/scripts/settings.test.ts finds every setting the hub reads.
  const given: Record<(typeof MAIL_REQUIRED)[number], string> = {
    MAIL_FROM: (env.MAIL_FROM ?? '').trim(),
    SMTP_HOST: (env.SMTP_HOST ?? '').trim(),
    SMTP_USER: (env.SMTP_USER ?? '').trim(),
    SMTP_PASSWORD_FILE: (env.SMTP_PASSWORD_FILE ?? '').trim(),
  };
  const missing = MAIL_REQUIRED.filter((name) => !given[name]);
  if (missing.length === MAIL_REQUIRED.length) return null;
  if (missing.length > 0) {
    throw new Error(`mail is set up by MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE together; ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set`);
  }
  const from = parseMailbox(given.MAIL_FROM);
  if (!from) throw new Error(`MAIL_FROM must be a sender such as "Tilee <no-reply@example.org>", got "${given.MAIL_FROM}"`);
  const host = given.SMTP_HOST;
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host) && net.isIP(host) === 0) throw new Error(`SMTP_HOST must be the relay's host name, such as smtp.example.org, got "${host}"`);
  const tlsValue = (env.SMTP_TLS ?? '').trim().toLowerCase();
  if (tlsValue !== '' && tlsValue !== 'starttls' && tlsValue !== 'tls') {
    throw new Error(`SMTP_TLS must be "starttls" (port 587) or "tls" (port 465); plain connections are never used. Got "${env.SMTP_TLS}"`);
  }
  const tls = tlsValue === 'tls' ? 'tls' : 'starttls';
  const port = parsePort('SMTP_PORT', (env.SMTP_PORT ?? '').trim(), tls === 'tls' ? 465 : 587);
  if (port === 0) throw new Error("SMTP_PORT must be the relay's port, such as 587");
  const file = given.SMTP_PASSWORD_FILE;
  try {
    readPasswordFile(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(`SMTP_PASSWORD_FILE ${file} cannot be read by the hub's user (${code ?? (error as Error).message}): it holds the relay's password and must be readable by the user the hub runs as (docker/README.md, "Mail")`);
  }
  const perHourRaw = (env.MAIL_PER_HOUR ?? '').trim();
  const perHour = perHourRaw === '' ? 60 : Number(perHourRaw);
  if (!Number.isInteger(perHour) || perHour < 1 || perHour > 100_000) throw new Error(`MAIL_PER_HOUR must be a whole number from 1 to 100000, got "${perHourRaw}"`);
  const adminRaw = (env.ADMIN_MAIL ?? '').trim();
  const adminMail = adminRaw ? parseAddress(adminRaw) : null;
  if (adminRaw && !adminMail) throw new Error(`ADMIN_MAIL must be an e-mail address, got "${adminRaw}"`);
  return { from, host, port, tls, user: given.SMTP_USER, passwordFile: file, perHour, adminMail };
}

/**
 * A file of the operator's own text: the privacy notice, the imprint or the terms of use
 * (operator-texts.ts lists them). Readable by the hub's user, a
 * file, at most 256 KB; empty is none. Anything else stops the start.
 */
export const OPERATOR_FILE_MAX_BYTES = 256 * 1024;
function parseOperatorFile(name: OperatorFileSetting, value: string | undefined): string | null {
  const file = (value ?? '').trim();
  if (!file) return null;
  let size: number;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw Object.assign(new Error('not a file'), { code: 'not a file' });
    size = stat.size;
    fs.accessSync(file, fs.constants.R_OK);
  } catch (error) {
    throw new Error(`${name} ${file} cannot be read by the hub's user (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  if (size > OPERATOR_FILE_MAX_BYTES) throw new Error(`${name} ${file} has more than 256 KB`);
  return file;
}

/**
 * The longest path of a Unix socket that every system takes: sun_path has 104 bytes on macOS and 108
 * on Linux, the closing zero included.
 */
const SOCKET_PATH_MAX = 100;

/** PROVISIONER_SOCKET: an absolute path to a file, short enough for a Unix socket; empty is none. */
function parseSocketPath(value: string | undefined): string | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  if (!path.isAbsolute(raw) || raw.endsWith('/') || raw.includes('\0') || path.normalize(raw) !== raw) {
    throw new Error(`PROVISIONER_SOCKET must be the absolute path of the socket, such as /run/board-provision/hub.sock; got "${raw}"`);
  }
  if (Buffer.byteLength(raw) > SOCKET_PATH_MAX) throw new Error(`PROVISIONER_SOCKET may have at most ${SOCKET_PATH_MAX} bytes, the limit of a Unix socket's path; got ${Buffer.byteLength(raw)}`);
  return raw;
}

/** EMBED_URL: an http address without a path, or nothing. */
function parseEmbedUrl(value: string | undefined): string | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`EMBED_URL must be the embedding service's address, such as http://board-embed:8080; got "${raw}"`);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error(`EMBED_URL must be an http address without a path, such as http://board-embed:8080; got "${raw}"`);
  }
  return url.origin;
}

/** ADMINS: handles separated by commas, as typed or in any case; each must be a handle. */
function parseAdmins(value: string | undefined): string[] {
  const admins: string[] = [];
  for (const raw of (value ?? '').split(',')) {
    const handle = raw.trim().toLowerCase();
    if (!handle) continue;
    if (!HANDLE_PATTERN.test(handle)) throw new Error(`ADMINS names handles separated by commas, such as ADMINS=ann; "${raw.trim()}" is not a handle`);
    if (!admins.includes(handle)) admins.push(handle);
  }
  return admins;
}

/** MAX_SIGNUPS_PER_DAY when not set. */
const DEFAULT_MAX_SIGNUPS_PER_DAY = 100;
/** UPLOADS_LIMIT_MB when not set. */
export const DEFAULT_UPLOADS_LIMIT_MB = 100;

/**
 * REGISTRATION=open starts only with mail and a privacy
 * notice, and never with a WORKSPACE_MODE that gives a new account a container on the server by
 * itself. Each refusal says what to set.
 */
function checkOpenRegistration(config: { registration: Registration; workspaceMode: WorkspaceMode; mail: unknown; privacyFile: string | null; provisionerSocket: string | null }): void {
  if (config.registration !== 'open') return;
  if (!config.mail) {
    throw new Error('REGISTRATION=open needs mail: set MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE (compose.mail.yaml), or set REGISTRATION=invite');
  }
  if (!config.privacyFile) {
    throw new Error('REGISTRATION=open needs a privacy notice: set PRIVACY_FILE to the file that holds it, or set REGISTRATION=invite');
  }
  if (config.workspaceMode === 'provisioned') {
    throw new Error(
      config.provisionerSocket
        ? 'REGISTRATION=open never gives a stranger a container by itself: with PROVISIONER_SOCKET set, set WORKSPACE_MODE=hybrid (a new account starts with a board on the hub and may ask for a managed workspace while places are left) or WORKSPACE_MODE=byo'
        : 'REGISTRATION=open never gives a new account a workspace made by the server: set WORKSPACE_MODE=byo or WORKSPACE_MODE=hybrid',
    );
  }
}

/** Effective WORKSPACE_MODE for a HubConfig (hand-built test configs omit workspaceMode). */
export function effectiveWorkspaceMode(config: Pick<HubConfig, 'workspaceMode' | 'provisionerSocket'>): WorkspaceMode {
  return config.workspaceMode ?? 'provisioned';
}

/**
 * The limits of open sign-ups: MAX_SIGNUPS_PER_DAY from everyone, a
 * few a day per client address, and no second code mail to one address within 10 minutes.
 */
export function effectiveMaxSignupsPerDay(config: Pick<HubConfig, 'maxSignupsPerDay'>): { perDay: number; perClient: number; againAfterMs: number } {
  return { perDay: config.maxSignupsPerDay ?? DEFAULT_MAX_SIGNUPS_PER_DAY, perClient: OPEN_SIGNUPS_PER_CLIENT, againAfterMs: OPEN_SIGNUP_AGAIN_MS };
}
/** Open sign-ups' codes per client address (an IPv6 /64) in 24 hours. */
const OPEN_SIGNUPS_PER_CLIENT = 5;
/** No second open sign-up's code to one address within this time (a code lives as long). */
const OPEN_SIGNUP_AGAIN_MS = 10 * 60_000;

/**
 * What an account an invitation makes is: a board on the hub where
 * WORKSPACE_MODE is byo (no workspace is made there; the person may connect one of their own), managed
 * otherwise.
 */
export function invitedMode(config: Pick<HubConfig, 'workspaceMode' | 'provisionerSocket'>): 'hub' | 'provisioned' {
  return effectiveWorkspaceMode(config) === 'byo' ? 'hub' : 'provisioned';
}

/** Effective MAX_ACCOUNTS for a HubConfig (hand-built test configs omit maxAccounts). */
export function effectiveMaxAccounts(config: Pick<HubConfig, 'maxAccounts'>): number {
  return config.maxAccounts ?? 1000;
}

/** MAX_ACCOUNTS and MAX_PEOPLE, what a new person's account is held to. */
export function accountLimits(config: Pick<HubConfig, 'maxAccounts' | 'maxPeople'>): { maxAccounts: number; maxPeople: number | null } {
  return { maxAccounts: effectiveMaxAccounts(config), maxPeople: config.maxPeople ?? null };
}

/**
 * Whether the sign-in options say how many accounts are left; only while
 * REGISTRATION is open, so that a server of invited people shows no number. A hand-built test config
 * that leaves ACCOUNTS_LEFT_SHOWN out has the default, on.
 */
export function accountsLeftShown(config: Pick<HubConfig, 'registration' | 'accountsLeftShown'>): boolean {
  return config.registration === 'open' && (config.accountsLeftShown ?? true);
}

function parseRegistration(value: string | undefined): Registration {
  const v = (value ?? '').trim().toLowerCase();
  if (v === '' || v === 'invite') return 'invite';
  if (v === 'open' || v === 'closed') return v;
  throw new Error(`REGISTRATION must be "open", "invite" or "closed", got "${value}"`);
}

function parseWorkspaceMode(value: string | undefined): WorkspaceMode {
  const v = (value ?? '').trim().toLowerCase();
  // Not set: `provisioned`, with or without a provisioner (without one the administrator makes the
  // workspaces by hand).
  if (v === '') return 'provisioned';
  if (v === 'provisioned' || v === 'byo' || v === 'hybrid') return v;
  throw new Error(`WORKSPACE_MODE must be "provisioned", "byo" or "hybrid", got "${value}"`);
}

/** TILE_LIBRARIES: `hub` when not set. */
function parseTileLibraries(value: string | undefined): TileLibrariesMode {
  const v = (value ?? '').trim().toLowerCase();
  if (v === '' || v === 'hub') return 'hub';
  if (v === 'direct') return 'direct';
  throw new Error(`TILE_LIBRARIES must be "hub" or "direct", got "${value}"`);
}

function parseMaxAccounts(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 1000;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new Error(`MAX_ACCOUNTS must be a whole number from 1 to 100000, got "${value}"`);
  return n;
}

/** MAX_PEOPLE: not set, no such limit; else 1 to 100,000 and at most MAX_ACCOUNTS. */
function parseMaxPeople(value: string | undefined, maxAccounts: number): number | null {
  if (value === undefined || value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new Error(`MAX_PEOPLE must be a whole number from 1 to 100000, got "${value}"`);
  if (n > maxAccounts) {
    throw new Error(`MAX_PEOPLE (${n}) must not be larger than MAX_ACCOUNTS (${maxAccounts}), which counts every account, persons and page accounts: set MAX_ACCOUNTS to at least ${n}, or MAX_PEOPLE to at most ${maxAccounts}`);
  }
  return n;
}

/** A size in whole megabytes, from 1 to 1,000,000, as bytes. */
function parseMegabytes(name: string, value: string | undefined, fallback: number): number {
  const raw = value === undefined || value.trim() === '' ? String(fallback) : value.trim();
  const mb = Number(raw);
  if (!Number.isInteger(mb) || mb < 1 || mb > 1_000_000) throw new Error(`${name} must be a whole number of megabytes from 1 to 1000000, got "${value}"`);
  return mb * 1024 * 1024;
}

/** `on` or `off` (and 1, 0, true, false); not set or empty, `fallback`, which is off unless a setting says otherwise. */
/** A commit's whole id (SHA-1 or SHA-256), or nothing. */
function parseRevision(value: string | undefined): string | null {
  const v = (value ?? '').trim();
  if (v === '') return null;
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v)) throw new Error(`REVISION must be the whole id of a commit (40 or 64 hexadecimal digits), got "${v.slice(0, 80)}"`);
  return v;
}

function parseSwitch(name: string, value: string | undefined, fallback = false): boolean {
  const v = (value ?? '').trim().toLowerCase();
  if (v === '') return fallback;
  if (v === 'off' || v === '0' || v === 'false') return false;
  if (v === 'on' || v === '1' || v === 'true') return true;
  throw new Error(`${name} must be "on" or "off", got "${value}"`);
}

function parseCount(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1000) throw new Error(`${name} must be a whole number from 0 to 1000, got "${value}"`);
  return n;
}
