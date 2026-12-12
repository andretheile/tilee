// A stand-in for a connector (the program at the person's home that runs the scripts of the tiles
// they allow there), for the end-to-end tests only. With its token it holds the hub's trigger stream
// for connectors open, reports its secrets' names and a key of its own, decrypts a secret's value
// the page sent with node:crypto (as a workspace's runner does, the same encryption), and answers
// the hub's triggers. And the workspace's side of such a tile: sendTileFiles puts a tile's files at
// the hub as the runner does for a tile whose widget.json names "runsAt".

import { createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { openSealed, readTriggers } from './triggers.ts';

interface ConnectorTrigger {
  id: string;
  type: string;
  name?: string;
  widget?: string;
  ephemeralKey?: { kty: string; crv: string; x: string; y: string };
  iv?: string;
  ciphertext?: string;
}

export class FakeConnector {
  readonly hubUrl: string;
  readonly token: string;
  readonly received: ConnectorTrigger[] = [];
  /** The secrets as stored here, values included. */
  readonly secrets = new Map<string, { value: string; updatedAt: string }>();
  #key: KeyObject = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  #stream: AbortController | null = null;

  constructor(hubUrl: string, token: string) {
    this.hubUrl = hubUrl;
    this.token = token;
  }

  /** Opens the trigger stream and reports its key, as the connector does when it starts. */
  async connect(): Promise<void> {
    const controller = new AbortController();
    this.#stream = controller;
    const res = await fetch(`${this.hubUrl}/api/connector/triggers`, { headers: { authorization: `Bearer ${this.token}` }, signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(`the connector's trigger stream answered ${res.status}`);
    void readTriggers(res.body.pipeThrough(new TextDecoderStream()).getReader(), (data) => void this.#handle(JSON.parse(data) as ConnectorTrigger).catch(() => {}));
    await this.report();
  }

  async disconnect(): Promise<void> {
    this.#stream?.abort();
    this.#stream = null;
  }

  /** `PUT /api/connector/secrets`: the names and times, and its key. */
  async report(): Promise<void> {
    const { x, y } = createPublicKey(this.#key).export({ format: 'jwk' }) as { x: string; y: string };
    const secrets = [...this.secrets].map(([name, s]) => ({ name, updatedAt: s.updatedAt })).sort((a, b) => (a.name < b.name ? -1 : 1));
    await this.#call('PUT', '/api/connector/secrets', { secrets, publicKey: { kty: 'EC', crv: 'P-256', x, y } });
  }

  async #call(method: string, path: string, body?: unknown): Promise<void> {
    const res = await fetch(`${this.hubUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${await res.text()}`);
  }

  async #handle(trigger: ConnectorTrigger): Promise<void> {
    this.received.push(trigger);
    const answer = (ok: boolean, message = '') => this.#call('POST', `/api/connector/triggers/${trigger.id}/result`, { ok, message });
    const name = trigger.name ?? '';
    if (trigger.type === 'secret-set') {
      this.secrets.set(name, { value: openSealed(this.#key, 'board-secret', name, trigger).trim(), updatedAt: new Date().toISOString() });
      await answer(true);
      await this.report();
      return;
    }
    if (trigger.type === 'secret-delete') {
      this.secrets.delete(name);
      await answer(true);
      await this.report();
      return;
    }
    await answer(true);
  }
}

/** The workspace sends a tile's files for its connector (`PUT /api/workspace/tile-runs/:widget`), as its runner does. */
export async function sendTileFiles(hubUrl: string, workspaceToken: string, widget: string, files: Record<string, string>, executable: readonly string[] = []): Promise<void> {
  const res = await fetch(`${hubUrl}/api/workspace/tile-runs/${widget}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${workspaceToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ files: Object.entries(files).map(([path, text]) => ({ path, exec: executable.includes(path), content: Buffer.from(text).toString('base64') })) }),
  });
  if (!res.ok) throw new Error(`PUT /api/workspace/tile-runs/${widget} answered ${res.status}: ${await res.text()}`);
}
