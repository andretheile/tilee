// A server that speaks as docs/between-servers.md says and is no Tilee: written from that page with
// Node's own cryptography, so that the tests hold the hub to the page and not to its own code. It says
// and answers whatever a test wants, which is how a server that misbehaves is played.

import { createHash, generateKeyPairSync, randomBytes, sign, verify, createPublicKey, type KeyObject } from 'node:crypto';
import { requestBounded, type Net } from '../src/net-request.ts';
import type { AtName } from './servers-world.ts';

const digest = (body: string) => `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;
const b64u = (bytes: Buffer) => bytes.toString('base64url');
const END = ';alg="ed25519";tag="tilee-servers-1"';
const REQUEST = '("@method" "@authority" "@path" "content-digest")';
const ANSWER = '("@status" "content-digest" "signature";req;key="tilee")';
const CARD = '("@status" "content-digest")';

export interface Key {
  secret: KeyObject;
  /** The 32 public bytes. */
  open: Buffer;
  id: string;
}

export function makeKey(): Key {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const open = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  return { secret: privateKey, open, id: idOf(open) };
}

export const randomId = () => b64u(randomBytes(16));

/** What a key is called, by its 32 public bytes. */
const idOf = (open: Buffer) => b64u(createHash('sha256').update(open).digest().subarray(0, 16));

const bytesOf = (signature: string) => Buffer.from(/^tilee=:(.*):$/.exec(signature)?.[1] ?? '', 'base64');

export class ServerByHand {
  readonly name: string;
  key = makeKey();
  /** What it says of its build. */
  build: unknown = undefined;
  /** What other servers said to it, once their signature held. */
  readonly heard: Record<string, any>[] = [];
  /** What it answers to a message, by status and body; signed by its key. */
  answers: (say: Record<string, any>) => { status?: number; body: unknown } = () => ({ body: {} });
  readonly #net: Net;

  constructor(name: string, net: Net) {
    this.name = name;
    this.#net = net;
  }

  #sign(lines: [string, string][], params: string): string {
    const base = [...lines.map(([name, value]) => `${name}: ${value}`), `"@signature-params": ${params}`].join('\n');
    return `tilee=:${sign(null, Buffer.from(base), this.key.secret).toString('base64')}:`;
  }

  /** The headers of an answer to `request` (its `Signature`), or of the card. */
  signedAnswer(status: number, body: string, request?: string): Record<string, string> {
    const params = `${request ? ANSWER : CARD};created=${Math.floor(Date.now() / 1000)};keyid="${this.name}#${this.key.id}"${END}`;
    const lines: [string, string][] = [['"@status"', String(status)], ['"content-digest"', digest(body)]];
    if (request) lines.push(['"signature";req;key="tilee"', `:${bytesOf(request).toString('base64')}:`]);
    return { 'content-type': 'application/json', 'content-digest': digest(body), 'signature-input': `tilee=${params}`, signature: this.#sign(lines, params) };
  }

  /** A message to the server `to`, ready to be sent once or more often. */
  message(to: string, say: Record<string, unknown>, { created = Math.floor(Date.now() / 1000), from = this.name } = {}): { headers: Record<string, string>; body: string } {
    const body = JSON.stringify(say);
    const params = `${REQUEST};created=${created};nonce="${randomId()}";keyid="${from}#${this.key.id}"${END}`;
    const lines: [string, string][] = [['"@method"', 'POST'], ['"@authority"', to], ['"@path"', '/api/servers/inbox'], ['"content-digest"', digest(body)]];
    return { headers: { 'content-type': 'application/json', 'content-digest': digest(body), 'signature-input': `tilee=${params}`, signature: this.#sign(lines, params) }, body };
  }

  async post(to: string, { headers, body }: { headers: Record<string, string>; body: string }): Promise<{ status: number; body: any }> {
    const answer = await requestBounded(new URL(`https://${to}/api/servers/inbox`), { method: 'POST', headers, body }, { ...this.#net, timeoutMs: 5000, maxBytes: 6 * 1024 * 1024 });
    return { status: answer.status, body: JSON.parse(Buffer.from(answer.body).toString('utf8')) };
  }

  say(to: string, say: Record<string, unknown>): Promise<{ status: number; body: any }> {
    return this.post(to, this.message(to, say));
  }

  /** The key on another server's card, its 32 public bytes. */
  async #open(server: string): Promise<Buffer> {
    const card = await requestBounded(new URL(`https://${server}/.well-known/tilee-server`), { method: 'GET', headers: {} }, { ...this.#net, timeoutMs: 5000, maxBytes: 65_536 });
    return Buffer.from((JSON.parse(Buffer.from(card.body).toString('utf8')) as { key: string }).key, 'base64url');
  }

  /** What another server's key is called, by its card. */
  async keyOf(server: string): Promise<string> {
    return idOf(await this.#open(server));
  }

  card(server = this.name): Response {
    const body = JSON.stringify({ server, speaks: [1], key: b64u(this.key.open), before: [], ...(this.build === undefined ? {} : { build: this.build }) });
    return new Response(body, { headers: this.signedAnswer(200, body) });
  }

  /** What stands at its name. */
  readonly stands: AtName = async (request) => {
    if (new URL(request.url).pathname === '/.well-known/tilee-server') return this.card();
    const text = await request.text();
    const input = request.headers.get('signature-input') ?? '';
    const [from, id] = (/keyid="([^"#]+)#([^"]+)"/.exec(input)?.slice(1) ?? []) as [string?, string?];
    const open = await this.#open(from!);
    const spki = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), open]), format: 'der', type: 'spki' });
    const base = [`"@method": POST`, `"@authority": ${this.name}`, `"@path": /api/servers/inbox`, `"content-digest": ${digest(text)}`, `"@signature-params": ${input.replace(/^tilee=/, '')}`].join('\n');
    const signature = request.headers.get('signature') ?? '';
    if (id !== idOf(open) || !verify(null, Buffer.from(base), spki, bytesOf(signature))) return new Response('{"refused":"not_signed"}', { status: 401 });
    const say = JSON.parse(text) as Record<string, any>;
    this.heard.push(say);
    const { status = 200, body } = this.answers(say);
    const answer = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(answer, { status, headers: this.signedAnswer(status, answer, signature) });
  };
}
