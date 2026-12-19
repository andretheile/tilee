// The apps that identify themselves by a metadata document at their https address (a client id that
// is a URL): fetched only while a signed-in person looks at an app's request, from public addresses
// only, without redirects, bounded in time and size, and kept an hour (oauth-store.ts). The checks of
// a registration and of a return address live here too.
//
// This file holds the contract; its body follows in its own change. Until then `resolve` throws, and
// nothing constructs it while MCP is off.

import type { McpSettings } from './mcp-settings.ts';
import type { AddressPolicy, Lookup } from './net-guard.ts';
import type { OauthClient, OauthStore } from './oauth-store.ts';

/** How the documents are fetched; the tests give a stand-in's authority and address. */
export interface ClientFetchOptions {
  policy?: AddressPolicy;
  lookup?: Lookup;
  ca?: string | Buffer | (string | Buffer)[];
  timeoutMs?: number;
}

export class ClientDocuments {
  readonly #options: { store: OauthStore; settings: McpSettings; fetch?: ClientFetchOptions; log: (line: string) => void; now?: () => number };

  constructor(options: { store: OauthStore; settings: McpSettings; fetch?: ClientFetchOptions; log: (line: string) => void; now?: () => number }) {
    this.#options = options;
  }

  resolve(_clientId: string): Promise<{ ok: true; client: OauthClient } | { ok: false; problem: 'unknown_app' | 'app_unreadable'; detail: string }> {
    void this.#options;
    throw new Error('not implemented');
  }
}
