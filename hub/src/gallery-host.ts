// The gallery's host, as the hub proposes tiles to it: GitHub's REST API, as a GitHub App installed
// on the gallery's repository alone (compose.gallery.yaml), and nothing else. No git program runs;
// every change is made by the API's own calls (a tree, a commit, a branch, a pull request), and the
// App is their author and committer.
//
// - The App's private key lies in a file. With it the hub signs a JWT (RS256: `iss` the App's id,
//   `iat` a minute back, `exp` nine minutes ahead), asks for the installation on the repository and
//   for an installation token of it, limited to that repository and to contents and pull requests.
//   That token lives an hour at the host; the hub keeps it in memory only, asks for a new one
//   TOKEN_RENEW_MS before it ends or when the host answers 401, and uses it for every other request.
// - The key, the JWTs and the installation tokens ("the token") go in the Authorization header of
//   requests to GALLERY_API (https://api.github.com) and to no other address: every request is that
//   base and a path this module builds itself, and no address an answer names is ever followed. A
//   redirect is a failure that is named, never followed.
// - They are never in an error, a log line, an answer, the environment or the database: every failure
//   is a HostError of a kind, the host's status, and the host's own message with anything shaped like
//   a token taken out. The key is read from its file when a JWT is signed (a new key needs no restart).
// - Every request has a fixed time, and every answer a fixed size; the bytes are counted as they come.

import { CONTROL_OR_INVISIBLE } from '@tilee/rules/text';
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import fs from 'node:fs';

/** The host's API: the one address a hub talks to with the token; GALLERY_API_URL exists for the tests' stand-in. */
export const GALLERY_API = 'https://api.github.com';

/** The bounds of one request to the host. */
export const HOST_LIMITS = {
  /** From the request's start to its answer's last byte. */
  requestMs: 15_000,
  /** The largest answer taken. */
  answerBytes: 1024 * 1024,
};

/**
 * The largest answer of a commit's whole tree: a gallery of 500 tiles of 7 files and their projects
 * lists in well under 1 MB; a larger one is the host's failure `too_large`.
 */
const TREE_BYTES = 4 * 1024 * 1024;

/** Whether `child` is `<parent>/<name>`, with a name that is one, never `.`, `..` or a deeper path. */
export function isChildOf(child: string, parent: string): boolean {
  if (!child.startsWith(`${parent}/`)) return false;
  const name = child.slice(parent.length + 1);
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\');
}

/** How long before its end an installation token is renewed. */
const TOKEN_RENEW_MS = 5 * 60_000;

/** The hub's App at the gallery's host, as the settings give it. */
export interface GalleryAccountSettings {
  /** GALLERY_APP_ID: the App's id, a number; no secret. */
  appId: string;
  /** GALLERY_APP_KEY_FILE: the App's private key (PEM); read at start and whenever a JWT is signed, never from the environment. */
  keyFile: string;
  /** GALLERY_API_URL: GALLERY_API, which a server never changes; only the tests point it at a stand-in on this machine. */
  apiUrl: string;
  /** The repository proposed to: the product's gallery, or GALLERY_PROPOSE_REPOSITORY. */
  owner: string;
  repo: string;
}

/** Reads the App's private key: an RSA key in PEM. The error never holds the file's text. */
export function readGalleryKey(file: string): KeyObject {
  const text = fs.readFileSync(file, 'utf8');
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: text, format: 'pem' });
  } catch {
    throw new Error('the file holds no private key in PEM');
  }
  if (key.asymmetricKeyType !== 'rsa') throw new Error('the file holds no RSA private key');
  return key;
}

const base64url = (data: string | Buffer): string => Buffer.from(data).toString('base64url');

/** A JWT of the App, as the host takes it: RS256; `iss` its id, `iat` a minute back, `exp` nine minutes ahead. */
function appJwt(appId: string, key: KeyObject, nowMs: number): string {
  const now = Math.floor(nowMs / 1000);
  const body = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: appId }))}`;
  return `${body}.${base64url(sign('RSA-SHA256', Buffer.from(body), key))}`;
}

/**
 * Why a request to the host failed, as the administrator reads it. `token`: the host refused the
 * App's key or token (401, or 403 for want of a permission); `repository`: the repository is not
 * there for it, or the App is not installed on it (404); `redirect`, `timeout`, `too_large`,
 * `network`: as said; `status`: any other answer; `invalid`: an answer that is not the host's JSON.
 */
export type HostFailureCode = 'token' | 'repository' | 'redirect' | 'timeout' | 'too_large' | 'network' | 'status' | 'invalid';

export class HostError extends Error {
  readonly code: HostFailureCode;
  readonly status: number | null;
  /** The host's own message without anything shaped like a token, one line of at most 200 characters; or Node's error code. */
  readonly detail: string;
  constructor(code: HostFailureCode, status: number | null = null, detail = '') {
    super(`gallery host ${code}${status ? ` ${status}` : ''}`);
    this.name = 'HostError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

/** The host's text with the secrets given and anything shaped like a token or a JWT taken out; one line of at most 200 characters. */
function cleanHostText(text: unknown, secrets: readonly (string | null)[] = []): string {
  if (typeof text !== 'string') return '';
  let clean = text;
  for (const secret of secrets) if (secret) clean = clean.split(secret).join('[token]');
  clean = clean.replace(/\b(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{10,}/g, '[token]');
  clean = clean.replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, '[token]');
  clean = clean.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[key]');
  clean = clean.replace(INVISIBLE_RUNS, ' ').trim();
  return [...clean].slice(0, 200).join('');
}

function networkCode(error: unknown): string {
  // fetch's error is a TypeError whose cause is Node's; only its code, never its message.
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  const code = cause && typeof cause.code === 'string' ? cause.code : (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'error';
}

/** A body of at most `max` bytes, counted as it comes; one more ends it. */
async function readLimited(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    throw new HostError('too_large', res.status);
  }
  const reader = res.body?.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  while (reader) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new HostError('too_large', res.status);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const INVISIBLE_RUNS = new RegExp(`${CONTROL_OR_INVISIBLE.source}+`, 'g');
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A file of a tree as the hub writes it: its path in the repository and its text; null removes the path. */
export interface TreeChange {
  path: string;
  /** The file's text; null removes what is at the path (a file, or a folder with `folder`). */
  content: string | null;
  folder?: boolean;
}

/** A pull request as the hub reads it. */
export interface PullState {
  number: number;
  state: 'open' | 'merged' | 'closed';
}

interface HostOptions {
  settings: GalleryAccountSettings;
  fetch?: typeof fetch;
  /** Tests give shorter times and smaller answers, and their own clock. */
  limits?: Partial<typeof HOST_LIMITS>;
  now?: () => number;
}

/** An installation token as the hub holds it, in memory only. */
interface InstallationToken {
  token: string;
  /** When the host says it ends, in ms. */
  endsAt: number;
  /** Whether it may write contents and pull requests. */
  canWrite: boolean;
}

/** The repository at the host, through the App. Each method is one request, or a few in a fixed order. */
export class GalleryHost {
  readonly owner: string;
  readonly repo: string;
  readonly #settings: GalleryAccountSettings;
  readonly #base: string;
  readonly #fetch: typeof fetch;
  readonly #limits: typeof HOST_LIMITS;
  readonly #now: () => number;
  #installation: InstallationToken | null = null;
  /** A renewal that goes on: every request that needs the token waits for the same one. */
  #renewing: Promise<InstallationToken> | null = null;
  /** The secrets of the last requests, taken out of whatever the host says. */
  readonly #secrets = new Set<string>();

  constructor(options: HostOptions) {
    this.#settings = options.settings;
    this.owner = options.settings.owner;
    this.repo = options.settings.repo;
    this.#base = options.settings.apiUrl.replace(/\/+$/, '');
    this.#fetch = options.fetch ?? fetch;
    this.#limits = { ...HOST_LIMITS, ...options.limits };
    this.#now = options.now ?? Date.now;
  }

  /** The repository's address on the host's site, as people open it. */
  get repositoryPath(): string {
    return `${this.owner}/${this.repo}`;
  }

  /** A new JWT of the App, signed with the key as its file holds it now. */
  #jwt(): string {
    let key: KeyObject;
    try {
      key = readGalleryKey(this.#settings.keyFile);
    } catch {
      throw new HostError('token', null, 'the App\'s private key cannot be read from its file');
    }
    const jwt = appJwt(this.#settings.appId, key, this.#now());
    this.#remember(jwt);
    return jwt;
  }

  #remember(secret: string): void {
    // A few at most: the JWT of now and the installation token of now, and the ones before.
    if (this.#secrets.size >= 8) this.#secrets.delete(this.#secrets.values().next().value as string);
    this.#secrets.add(secret);
  }

  /** The installation token: the one held while it has more than TOKEN_RENEW_MS left, else a new one. */
  async #token(): Promise<InstallationToken> {
    const held = this.#installation;
    if (held && held.endsAt - this.#now() > TOKEN_RENEW_MS) return held;
    this.#renewing ??= this.#renew().finally(() => {
      this.#renewing = null;
    });
    return this.#renewing;
  }

  /** Asks the host for the App's installation on the repository and a token of it for that repository alone. */
  async #renew(): Promise<InstallationToken> {
    this.#installation = null;
    const found = await this.#send('GET', this.#repoPath('/installation'), this.#jwt(), undefined, [404]);
    if (found.status === 404) throw new HostError('repository', 404, `the App is not installed on ${this.repositoryPath}, or the repository is not there`);
    const id = isObject(found.json) ? found.json.id : null;
    if (!Number.isSafeInteger(id)) throw new HostError('invalid', found.status);
    const made = await this.#send('POST', `/app/installations/${id as number}/access_tokens`, this.#jwt(), {
      repositories: [this.repo],
      permissions: { contents: 'write', pull_requests: 'write' },
    });
    const json = isObject(made.json) ? made.json : {};
    const token = str(json.token);
    const endsAt = Date.parse(str(json.expires_at));
    // The host decides how long its tokens are (390 characters in December 2026, 40 before): the bound only refuses what is no token at all.
    if (!/^[A-Za-z0-9_.-]{20,4096}$/.test(token) || !Number.isFinite(endsAt)) throw new HostError('invalid', made.status);
    this.#remember(token);
    const permissions = isObject(json.permissions) ? json.permissions : {};
    this.#installation = { token, endsAt, canWrite: permissions.contents === 'write' && permissions.pull_requests === 'write' };
    return this.#installation;
  }

  /**
   * One request with the installation token: `path` below the API's address, a JSON body or none.
   * A 401 is answered once more with a new token: the host may have ended the one held.
   */
  async #call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, expect: readonly number[] = [], answerBytes?: number): Promise<{ status: number; json: unknown }> {
    const held = await this.#token();
    try {
      return await this.#send(method, path, held.token, body, expect, answerBytes);
    } catch (error) {
      if (!(error instanceof HostError && error.code === 'token' && error.status === 401)) throw error;
      if (this.#installation === held) this.#installation = null;
      return this.#send(method, path, (await this.#token()).token, body, expect, answerBytes);
    }
  }

  /**
   * One request with a bearer: answers the status and the parsed JSON; a 2xx and the statuses in
   * `expect` are answers, anything else a HostError.
   */
  async #send(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, bearer: string, body?: unknown, expect: readonly number[] = [], answerBytes = this.#limits.answerBytes): Promise<{ status: number; json: unknown }> {
    const signal = AbortSignal.timeout(this.#limits.requestMs);
    let res: Response;
    try {
      res = await this.#fetch(`${this.#base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${bearer}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'Tilee-gallery/1',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new HostError('timeout');
      throw new HostError('network', null, networkCode(error));
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new HostError('redirect', res.status);
    }
    let bytes: Buffer;
    try {
      bytes = await readLimited(res, answerBytes);
    } catch (error) {
      if (error instanceof HostError) throw error;
      if (signal.aborted) throw new HostError('timeout', res.status);
      throw new HostError('network', res.status, networkCode(error));
    }
    let json: unknown = null;
    if (bytes.length > 0) {
      try {
        json = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new HostError('invalid', res.status);
      }
    }
    const ok = (res.status >= 200 && res.status < 300) || expect.includes(res.status);
    if (ok) return { status: res.status, json };
    const message = this.clean(isObject(json) ? json.message : '');
    if (res.status === 401) throw new HostError('token', 401, message);
    if (res.status === 403 && !/rate limit/i.test(message)) throw new HostError('token', 403, message);
    throw new HostError('status', res.status, message);
  }

  /** The host's text without the hub's secrets or anything shaped like one. */
  clean(text: unknown): string {
    return cleanHostText(text, [...this.#secrets]);
  }

  #repoPath(rest = ''): string {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${rest}`;
  }

  /**
   * The name the App acts under (`<its slug>[bot]`), whether its token may write the repository's
   * contents and pull requests, and the repository's main branch.
   */
  async account(): Promise<{ login: string; canWrite: boolean; branch: string }> {
    const app = await this.#send('GET', '/app', this.#jwt());
    const slug = isObject(app.json) ? str(app.json.slug) : '';
    if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug)) throw new HostError('invalid', app.status);
    const held = await this.#token();
    const repo = await this.#call('GET', this.#repoPath(), undefined, [404]);
    if (repo.status === 404) throw new HostError('repository', 404, this.clean(isObject(repo.json) ? repo.json.message : ''));
    const branch = isObject(repo.json) ? str(repo.json.default_branch) : '';
    if (!branch) throw new HostError('invalid', repo.status);
    return { login: `${slug}[bot]`, canWrite: held.canWrite, branch };
  }

  /** The commit a branch is at; null when there is no such branch. */
  async branchHead(branch: string): Promise<string | null> {
    const got = await this.#call('GET', this.#repoPath(`/git/ref/heads/${encodeURIComponent(branch)}`), undefined, [404]);
    if (got.status === 404) return null;
    const sha = isObject(got.json) && isObject(got.json.object) ? str(got.json.object.sha) : '';
    if (!SHA.test(sha)) throw new HostError('invalid', got.status);
    return sha;
  }

  /** A commit's tree and message. */
  async commit(sha: string): Promise<{ tree: string; message: string }> {
    const got = await this.#call('GET', this.#repoPath(`/git/commits/${sha}`));
    const tree = isObject(got.json) && isObject(got.json.tree) ? str(got.json.tree.sha) : '';
    if (!SHA.test(tree)) throw new HostError('invalid', got.status);
    return { tree, message: isObject(got.json) ? str(got.json.message) : '' };
  }

  /**
   * What is in a folder at a commit: each entry's path and whether it is a folder; empty when there is
   * no such folder. Only its direct children: a path the host answers that is not `<path>/<name>`, with
   * a name that has no slash and is not `.` or `..`, is left out.
   */
  async folder(path: string, ref: string): Promise<{ path: string; folder: boolean }[]> {
    const got = await this.#call('GET', this.#repoPath(`/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`), undefined, [404]);
    if (got.status === 404) return [];
    if (!Array.isArray(got.json)) return [];
    return got.json.filter(isObject).map((item) => ({ path: str(item.path), folder: item.type === 'dir' })).filter((item) => isChildOf(item.path, path));
  }

  /**
   * Every path of a commit's tree, files and folders, in one request (`/git/trees/<commit>?recursive=1`),
   * within TREE_BYTES; `truncated` when the host did not list all of it.
   */
  async paths(ref: string): Promise<{ paths: { path: string; folder: boolean }[]; truncated: boolean }> {
    const got = await this.#call('GET', this.#repoPath(`/git/trees/${encodeURIComponent(ref)}?recursive=1`), undefined, [], TREE_BYTES);
    if (!isObject(got.json) || !Array.isArray(got.json.tree)) throw new HostError('invalid', got.status);
    const paths = got.json.tree.filter(isObject).map((item) => ({ path: str(item.path), folder: item.type === 'tree' }));
    return { paths, truncated: got.json.truncated === true };
  }

  /** A file's text at a commit; null when there is no such file. */
  async file(path: string, ref: string): Promise<string | null> {
    const got = await this.#call('GET', this.#repoPath(`/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`), undefined, [404]);
    if (got.status === 404 || !isObject(got.json) || got.json.type !== 'file' || got.json.encoding !== 'base64') return null;
    return Buffer.from(str(got.json.content), 'base64').toString('utf8');
  }

  /** A tree made from `base` with the changes; its sha. */
  async tree(base: string, changes: readonly TreeChange[]): Promise<string> {
    const tree = changes.map((change) =>
      change.content === null
        ? { path: change.path, mode: change.folder ? '040000' : '100644', type: change.folder ? 'tree' : 'blob', sha: null }
        : { path: change.path, mode: '100644', type: 'blob', content: change.content },
    );
    const made = await this.#call('POST', this.#repoPath('/git/trees'), { base_tree: base, tree });
    const sha = isObject(made.json) ? str(made.json.sha) : '';
    if (!SHA.test(sha)) throw new HostError('invalid', made.status);
    return sha;
  }

  /** A commit of `tree` on `parent`, by the App (its author and its committer: neither is named in the request). */
  async makeCommit(message: string, tree: string, parent: string): Promise<string> {
    const made = await this.#call('POST', this.#repoPath('/git/commits'), { message, tree, parents: [parent] });
    const sha = isObject(made.json) ? str(made.json.sha) : '';
    if (!SHA.test(sha)) throw new HostError('invalid', made.status);
    return sha;
  }

  /** A new branch at a commit; false when a branch of that name is there already. */
  async makeBranch(branch: string, sha: string): Promise<boolean> {
    const made = await this.#call('POST', this.#repoPath('/git/refs'), { ref: `refs/heads/${branch}`, sha }, [422]);
    return made.status !== 422;
  }

  /** The open pull request of a branch of this repository; null when there is none. */
  async openPull(branch: string): Promise<number | null> {
    const got = await this.#call('GET', this.#repoPath(`/pulls?state=open&head=${encodeURIComponent(`${this.owner}:${branch}`)}`));
    const first = Array.isArray(got.json) ? got.json.find(isObject) : undefined;
    return first && Number.isInteger(first.number) ? (first.number as number) : null;
  }

  /** A new pull request of `branch` into `base`; null when the host says one is open for it already. */
  async makePull(title: string, body: string, branch: string, base: string): Promise<number | null> {
    const made = await this.#call('POST', this.#repoPath('/pulls'), { title, body, head: branch, base, maintainer_can_modify: true }, [422]);
    if (made.status === 422) return null;
    const number = isObject(made.json) ? made.json.number : null;
    if (!Number.isInteger(number)) throw new HostError('invalid', made.status);
    return number as number;
  }

  /** A pull request's state as the host has it. */
  async pull(number: number): Promise<PullState> {
    const got = await this.#call('GET', this.#repoPath(`/pulls/${number}`));
    const json = isObject(got.json) ? got.json : {};
    const state = json.merged === true ? 'merged' : json.state === 'closed' ? 'closed' : json.state === 'open' ? 'open' : null;
    if (!state) throw new HostError('invalid', got.status);
    return { number, state };
  }

  /** Closes a pull request without merging it (one the host merged meanwhile stays merged). */
  async closePull(number: number): Promise<PullState> {
    const done = await this.#call('PATCH', this.#repoPath(`/pulls/${number}`), { state: 'closed' });
    const json = isObject(done.json) ? done.json : {};
    return { number, state: json.merged === true ? 'merged' : json.state === 'closed' ? 'closed' : 'open' };
  }

  /** Asks the host to merge a pull request: true when it did; else the host's status and its message. */
  async merge(number: number): Promise<{ merged: true } | { merged: false; status: number; message: string }> {
    const done = await this.#call('PUT', this.#repoPath(`/pulls/${number}/merge`), {}, [405, 409, 422]);
    if (done.status >= 200 && done.status < 300 && isObject(done.json) && done.json.merged === true) return { merged: true };
    return { merged: false, status: done.status, message: this.clean(isObject(done.json) ? done.json.message : '') };
  }

  /**
   * Removes a branch: `removed`, or `gone` when the host has no branch of that name (it answers 422
   * or 404 for one); anything else the host answers is a HostError.
   */
  async removeBranch(branch: string): Promise<'removed' | 'gone'> {
    const done = await this.#call('DELETE', this.#repoPath(`/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`), undefined, [404, 422]);
    return done.status === 404 || done.status === 422 ? 'gone' : 'removed';
  }

  /** The address of a pull request on the host's site. */
  pullLink(number: number): string {
    return `https://github.com/${this.owner}/${this.repo}/pull/${number}`;
  }
}
