// A stand-in for the gallery's host (GitHub's REST API), started by the tests themselves on
// 127.0.0.1: one repository in memory, with its branches, commits, trees and pull requests, one App
// installed on it, and the calls the hub makes (gallery-host.ts), a branch's removal among them,
// answered as GitHub answers them. The App's JWTs are checked as GitHub checks them, with the public key of the pair the test made: the
// signature (RS256), `iss` the App's id, `iat` not ahead, `exp` at most ten minutes after `iat` and
// not past. Installation tokens are given for an hour (`tokenLifeMs`) and taken for every other call. Every request is kept with
// its method, path, headers and body, so that a test can read what the hub sent and to where. It can
// be made hostile: any answer for a request a test picks, once or every time. No test ever reaches
// GitHub.

import { createHash, generateKeyPairSync, randomBytes, verify, type KeyObject } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STAND_IN_APP_ID = '4242';
export const STAND_IN_APP_SLUG = 'tilee-gallery-test';
export const STAND_IN_LOGIN = `${STAND_IN_APP_SLUG}[bot]`;
const INSTALLATION_ID = 77;

/** A key pair made for one test: the private key as the App's file holds it, and the public key the stand-in checks with. */
export function testAppKeys(): { privatePem: string; publicKey: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { privatePem: privateKey.export({ type: 'pkcs1', format: 'pem' }) as string, publicKey };
}

/** A JWT as the stand-in read it. */
export interface SeenJwt {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
  valid: boolean;
}

export interface SeenRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

interface Commit {
  tree: Map<string, string>;
  message: string;
  parents: string[];
  author: string;
}

export interface StandInPull {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  state: 'open' | 'closed';
  merged: boolean;
}

type Hostile = (req: http.IncomingMessage, res: http.ServerResponse) => void;

export class GitHubStandIn {
  readonly #server: http.Server;
  readonly owner: string;
  readonly repo: string;
  readonly seen: SeenRequest[] = [];
  readonly commits = new Map<string, Commit>();
  readonly trees = new Map<string, Map<string, string>>();
  readonly refs = new Map<string, string>();
  readonly pulls: StandInPull[] = [];
  /** The App's public key; a JWT not signed with its pair is 401. */
  publicKey: KeyObject;
  appId = STAND_IN_APP_ID;
  /** The stand-in's clock, in ms (the test may move it with the hub's). */
  now: () => number = Date.now;
  /** Every JWT seen, and every installation token given, with when it ends. */
  readonly jwts: SeenJwt[] = [];
  readonly issued = new Map<string, number>();
  /** How long an installation token lives. */
  tokenLifeMs = 60 * 60_000;
  /** Whether the repository is there, whether the App is installed on it, and the permissions its tokens get. */
  repositoryThere = true;
  installed = true;
  permissions: Record<string, string> = { contents: 'write', pull_requests: 'write', metadata: 'read' };
  /** What a merge answers instead of merging, while set. */
  mergeRefusal: { status: number; message: string } | null = null;
  readonly #hostile: { when: (method: string, path: string) => boolean; answer: Hostile; times: number }[] = [];
  #counter = 0;

  private constructor(server: http.Server, publicKey: KeyObject, owner: string, repo: string) {
    this.#server = server;
    this.publicKey = publicKey;
    this.owner = owner;
    this.repo = repo;
  }

  static async start(publicKey: KeyObject, owner = 'andretheile', repo = 'tilee-gallery'): Promise<GitHubStandIn> {
    let standIn: GitHubStandIn | null = null;
    const server = http.createServer((req, res) => void standIn!.#handle(req, res));
    standIn = new GitHubStandIn(server, publicKey, owner, repo);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    standIn.seed({ 'README.md': '# Ideas\n' });
    return standIn;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  close(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  /** Whether a whole tree's answer says it is not whole, as GitHub's does for a very large one. */
  truncateTrees = false;
  /** Paths a tree's answer lists beside the real ones (a host that answers wrongly). */
  treeExtra: { path: string; type: string }[] | null = null;

  /** The main branch at a new commit of exactly these files. */
  seed(files: Record<string, string>, message = 'Seed'): string {
    const sha = this.#commit(new Map(Object.entries(files)), message, this.refs.has('main') ? [this.refs.get('main')!] : [], 'maintainer');
    this.refs.set('main', sha);
    return sha;
  }

  /** The files of a branch's head. */
  files(branch = 'main'): Record<string, string> {
    const sha = this.refs.get(branch);
    return sha ? Object.fromEntries([...this.commits.get(sha)!.tree].sort(([a], [b]) => (a < b ? -1 : 1))) : {};
  }

  /** Answers the next `times` requests that match with `answer` instead (Infinity until cleared). */
  hostile(when: (method: string, path: string) => boolean, answer: Hostile, times = 1): void {
    this.#hostile.push({ when, answer, times });
  }

  clearHostile(): void {
    this.#hostile.splice(0);
  }

  /** The requests that changed something in the repository (asking for a token changes nothing there). */
  writes(): SeenRequest[] {
    return this.seen.filter((r) => r.method !== 'GET' && !r.path.startsWith('/app/'));
  }

  /** The installation tokens the stand-in gave: none of them is taken any more. */
  revokeTokens(): void {
    for (const token of this.issued.keys()) this.issued.set(token, 0);
  }

  /** The requests for a new installation token. */
  tokenRequests(): SeenRequest[] {
    return this.seen.filter((r) => r.method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/.test(r.path));
  }

  /** Reads and checks a JWT as GitHub does. */
  #jwt(bearer: string): boolean {
    const parts = bearer.split('.');
    let seen: SeenJwt = { header: {}, claims: {}, valid: false };
    try {
      if (parts.length !== 3) return false;
      seen = { header: JSON.parse(Buffer.from(parts[0]!, 'base64url').toString()), claims: JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()), valid: false };
      const signed = verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), this.publicKey, Buffer.from(parts[2]!, 'base64url'));
      const now = Math.floor(this.now() / 1000);
      const { iat, exp, iss } = seen.claims as { iat?: unknown; exp?: unknown; iss?: unknown };
      seen.valid =
        signed &&
        seen.header.alg === 'RS256' &&
        String(iss) === this.appId &&
        Number.isInteger(iat) && Number.isInteger(exp) &&
        (iat as number) <= now + 5 &&
        (exp as number) > now &&
        (exp as number) - (iat as number) <= 600 + 60 &&
        (exp as number) <= now + 600;
      return seen.valid;
    } catch {
      return false;
    } finally {
      this.jwts.push(seen);
    }
  }

  #sha(text: string): string {
    return createHash('sha1').update(`${++this.#counter}:${text}`).digest('hex');
  }

  #commit(tree: Map<string, string>, message: string, parents: string[], author: string): string {
    const sha = this.#sha(message);
    this.commits.set(sha, { tree: new Map(tree), message, parents, author });
    return sha;
  }

  async #handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    const url = new URL(req.url ?? '/', 'http://stand-in');
    const method = req.method ?? 'GET';
    this.seen.push({ method, path: `${url.pathname}${url.search}`, headers: { ...req.headers }, body });
    const hostile = this.#hostile.find((h) => h.times > 0 && h.when(method, url.pathname));
    if (hostile) {
      hostile.times -= 1;
      hostile.answer(req, res);
      return;
    }
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    };
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const path = url.pathname;
    const prefix = `/repos/${this.owner}/${this.repo}`;
    // The App's own calls, with a JWT.
    if ((method === 'GET' && path === '/app') || (method === 'GET' && path === `${prefix}/installation`) || (method === 'POST' && path === `/app/installations/${INSTALLATION_ID}/access_tokens`)) {
      if (!this.#jwt(bearer)) return json(401, { message: 'A JSON web token could not be decoded' });
      if (path === '/app') return json(200, { id: Number(this.appId), slug: STAND_IN_APP_SLUG, name: 'Tilee gallery test' });
      if (path.endsWith('/installation')) return this.repositoryThere && this.installed ? json(200, { id: INSTALLATION_ID, account: { login: this.owner } }) : json(404, { message: 'Not Found' });
      const input = (body ?? {}) as { repositories?: string[]; permissions?: Record<string, string> };
      if (!this.installed) return json(404, { message: 'Not Found' });
      // As long as the host's own are, with their characters: letters, digits, `_`, `-` and `.`.
      const token = `ghs_${randomBytes(18).toString('hex')}.${randomBytes(261).toString('base64url')}`;
      const ends = this.now() + this.tokenLifeMs;
      this.issued.set(token, ends);
      const permissions = Object.fromEntries(Object.entries(input.permissions ?? this.permissions).filter(([k]) => k in this.permissions).map(([k, v]) => [k, this.permissions[k] === 'write' ? v : this.permissions[k]!]));
      return json(201, { token, expires_at: new Date(ends).toISOString().replace(/\.\d{3}Z$/, 'Z'), permissions, repository_selection: 'selected', repositories: (input.repositories ?? [this.repo]).map((name) => ({ name })) });
    }
    if ((this.issued.get(bearer) ?? 0) <= this.now()) return json(401, { message: 'Bad credentials' });
    if (!path.startsWith(prefix) || !this.repositoryThere) return json(404, { message: 'Not Found' });
    const rest = path.slice(prefix.length);
    const writing = method !== 'GET';
    if (writing && (this.permissions.contents !== 'write' || (rest.startsWith('/pulls') && this.permissions.pull_requests !== 'write'))) return json(403, { message: 'Resource not accessible by integration' });
    if (method === 'GET' && rest === '') return json(200, { full_name: `${this.owner}/${this.repo}`, default_branch: 'main', permissions: { admin: false, push: false, pull: true } });
    let match: RegExpExecArray | null;
    if (method === 'GET' && (match = /^\/git\/ref\/heads\/(.+)$/.exec(rest))) {
      const sha = this.refs.get(decodeURIComponent(match[1]!));
      return sha ? json(200, { ref: `refs/heads/${match[1]}`, object: { sha, type: 'commit' } }) : json(404, { message: 'Not Found' });
    }
    if (method === 'GET' && (match = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest))) {
      const commit = this.commits.get(match[1]!);
      if (!commit) return json(404, { message: 'Not Found' });
      const tree = this.#sha('tree');
      this.trees.set(tree, new Map(commit.tree));
      return json(200, { sha: match[1], tree: { sha: tree }, message: commit.message, parents: commit.parents.map((sha) => ({ sha })) });
    }
    if (method === 'GET' && (match = /^\/contents\/(.+)$/.exec(rest))) {
      const at = this.commits.get(url.searchParams.get('ref') ?? '') ?? this.commits.get(this.refs.get(url.searchParams.get('ref') ?? 'main') ?? '');
      if (!at) return json(404, { message: 'No commit found for the ref' });
      const wanted = decodeURIComponent(match[1]!);
      const file = at.tree.get(wanted);
      if (file !== undefined) return json(200, { type: 'file', path: wanted, encoding: 'base64', content: Buffer.from(file).toString('base64') });
      const inside = [...at.tree.keys()].filter((p) => p.startsWith(`${wanted}/`));
      if (inside.length === 0) return json(404, { message: 'Not Found' });
      const entries = new Map<string, 'file' | 'dir'>();
      for (const p of inside) {
        const [first, ...more] = p.slice(wanted.length + 1).split('/');
        entries.set(`${wanted}/${first}`, more.length > 0 ? 'dir' : 'file');
      }
      return json(200, [...entries].map(([p, type]) => ({ path: p, type, name: p.split('/').pop() })));
    }
    if (method === 'GET' && (match = /^\/git\/trees\/([0-9a-f]+)$/.exec(rest))) {
      // A commit's sha or a tree's, as GitHub takes either; with ?recursive=1, every path.
      const files = this.commits.get(match[1]!)?.tree ?? this.trees.get(match[1]!);
      if (!files) return json(404, { message: 'Not Found' });
      const folders = new Set<string>();
      for (const p of files.keys()) {
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
      }
      const tree = [...[...folders].map((p) => ({ path: p, type: 'tree' })), ...[...files.keys()].map((p) => ({ path: p, type: 'blob' }))].sort((a, b) => a.path.localeCompare(b.path));
      return json(200, { sha: match[1], tree: this.treeExtra ? [...tree, ...this.treeExtra] : tree, truncated: this.truncateTrees });
    }
    if (method === 'POST' && rest === '/git/trees') {
      const input = body as { base_tree?: string; tree?: { path: string; type: string; content?: string; sha?: string | null }[] };
      const base = new Map(this.trees.get(input.base_tree ?? '') ?? []);
      for (const item of input.tree ?? []) {
        if (item.sha === null && item.type === 'tree') {
          for (const p of [...base.keys()]) if (p.startsWith(`${item.path}/`)) base.delete(p);
        } else if (item.sha === null) base.delete(item.path);
        else if (typeof item.content === 'string') base.set(item.path, item.content);
      }
      const sha = this.#sha('tree');
      this.trees.set(sha, base);
      return json(201, { sha });
    }
    if (method === 'POST' && rest === '/git/commits') {
      const input = body as { message: string; tree: string; parents: string[]; author?: unknown; committer?: unknown };
      const tree = this.trees.get(input.tree);
      if (!tree) return json(422, { message: 'Tree not found' });
      // Without an author or committer in the request, GitHub makes the App both.
      return json(201, { sha: this.#commit(tree, input.message, input.parents, input.author || input.committer ? 'someone named' : STAND_IN_LOGIN) });
    }
    if (method === 'POST' && rest === '/git/refs') {
      const input = body as { ref: string; sha: string };
      const name = input.ref.replace(/^refs\/heads\//, '');
      if (this.refs.has(name)) return json(422, { message: 'Reference already exists' });
      this.refs.set(name, input.sha);
      return json(201, { ref: input.ref, object: { sha: input.sha } });
    }
    if (method === 'DELETE' && (match = /^\/git\/refs\/heads\/(.+)$/.exec(rest))) {
      // As GitHub: 204 with no body; a branch that is not there is 422.
      const name = decodeURIComponent(match[1]!);
      if (!this.refs.has(name)) return json(422, { message: 'Reference does not exist' });
      this.refs.delete(name);
      res.writeHead(204).end();
      return;
    }
    if (method === 'GET' && rest === '/pulls') {
      const head = url.searchParams.get('head') ?? '';
      const state = url.searchParams.get('state') ?? 'open';
      const branch = head.replace(new RegExp(`^${this.owner}:`), '');
      return json(200, this.pulls.filter((p) => p.head === branch && (state === 'all' || p.state === state)).map((p) => this.#pullJson(p)));
    }
    if (method === 'POST' && rest === '/pulls') {
      const input = body as { title: string; body: string; head: string; base: string };
      if (!this.refs.has(input.head)) return json(422, { message: 'Validation Failed', errors: [{ field: 'head', code: 'invalid' }] });
      if (this.pulls.some((p) => p.head === input.head && p.state === 'open')) return json(422, { message: `A pull request already exists for ${this.owner}:${input.head}.` });
      const pull: StandInPull = { number: this.pulls.length + 1, head: input.head, base: input.base, title: input.title, body: input.body, state: 'open', merged: false };
      this.pulls.push(pull);
      return json(201, this.#pullJson(pull));
    }
    if (method === 'GET' && (match = /^\/pulls\/(\d+)$/.exec(rest))) {
      const pull = this.pulls.find((p) => p.number === Number(match![1]));
      return pull ? json(200, this.#pullJson(pull)) : json(404, { message: 'Not Found' });
    }
    if (method === 'PATCH' && (match = /^\/pulls\/(\d+)$/.exec(rest))) {
      // As GitHub: only the state is changed here, and a merged one stays as it is.
      const pull = this.pulls.find((p) => p.number === Number(match![1]));
      if (!pull) return json(404, { message: 'Not Found' });
      const input = body as { state?: string };
      if (input.state === 'closed' && !pull.merged) pull.state = 'closed';
      return json(200, this.#pullJson(pull));
    }
    if (method === 'PUT' && (match = /^\/pulls\/(\d+)\/merge$/.exec(rest))) {
      const pull = this.pulls.find((p) => p.number === Number(match![1]));
      if (!pull) return json(404, { message: 'Not Found' });
      if (this.mergeRefusal) return json(this.mergeRefusal.status, { message: this.mergeRefusal.message });
      if (pull.state !== 'open') return json(405, { message: 'Pull Request is not mergeable' });
      this.mergePull(pull.number);
      return json(200, { merged: true, message: 'Pull Request successfully merged', sha: this.refs.get('main') });
    }
    return json(404, { message: 'Not Found' });
  }

  /** A maintainer merges a pull request at the host: main takes the branch's files. */
  mergePull(number: number): void {
    const pull = this.pulls.find((p) => p.number === number)!;
    const head = this.commits.get(this.refs.get(pull.head)!)!;
    const sha = this.#commit(head.tree, `Merge pull request #${number}`, [this.refs.get('main')!, this.refs.get(pull.head)!], 'maintainer');
    this.refs.set('main', sha);
    pull.state = 'closed';
    pull.merged = true;
  }

  /** A maintainer closes a pull request without merging it. */
  closePull(number: number): void {
    this.pulls.find((p) => p.number === number)!.state = 'closed';
  }

  #pullJson(p: StandInPull): Record<string, unknown> {
    return { number: p.number, state: p.state, merged: p.merged, title: p.title, body: p.body, head: { ref: p.head }, base: { ref: p.base }, html_url: `https://github.com/${this.owner}/${this.repo}/pull/${p.number}` };
  }
}

/**
 * A stand-in with the App's key in its file, and the hub's settings of the gallery account for it:
 * for a test that needs a hub with the account (sharing with everyone exists only there).
 */
export async function standInAccount(): Promise<{ host: GitHubStandIn; galleryAccount: { appId: string; keyFile: string; apiUrl: string; owner: string; repo: string } }> {
  const keys = testAppKeys();
  const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-app-key-')), 'gallery-app-key.pem');
  fs.writeFileSync(keyFile, keys.privatePem, { mode: 0o600 });
  const host = await GitHubStandIn.start(keys.publicKey);
  return { host, galleryAccount: { appId: STAND_IN_APP_ID, keyFile, apiUrl: host.url, owner: host.owner, repo: host.repo } };
}
