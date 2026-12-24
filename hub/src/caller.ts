// How a request reached the hub: through the web front (front.ts), which has the caller's connection and
// tells the hub about it beside the request, where no caller can write; or, for the provisioner alone, over
// its socket (provisioner-api.ts). Whoever needs something of the connection asks here.

import type { Context } from 'hono';

/** What the hub knows of a request that came through the front. */
export interface ThroughFront {
  /** The address the front saw the request come from. */
  peer: string;
  /** Where the hub hands over a live connection (sse.ts). */
  streams: StreamCarrier;
}

/** Holds the live connections for the hub. */
export interface StreamCarrier {
  /**
   * Begins a stream for a request being answered now; the answer names it by the headers. `gone` is
   * called once when the reader left or fell behind, and never after end().
   */
  open(gone: () => void): CarriedStream;
}

export interface CarriedStream {
  headers: Record<string, string>;
  /** Streams that are given the same array, one after the other, share it on the way. */
  write(bytes: Uint8Array): void;
  /** Ends the stream once what was written is with the reader. */
  end(): void;
}

/** What @hono/node-server gives with a request, and front.ts adds; none of it for a request a test makes itself. */
interface CallerEnv {
  incoming?: { socket?: { remoteAddress?: string } };
  outgoing?: { destroy(): void };
  front?: ThroughFront;
}

const envOf = (c: { env: unknown }): CallerEnv | undefined => c.env as CallerEnv | undefined;

/** The front's side of a request that came through it, else undefined. */
export function throughFront(c: { env: unknown }): ThroughFront | undefined {
  return envOf(c)?.front;
}

/** The address of whoever connected: the proxy's, a workspace's or a browser's own (proxies.ts judges it). */
export function peerAddress(c: Context): string | undefined {
  const env = envOf(c);
  return env?.front ? env.front.peer : env?.incoming?.socket?.remoteAddress;
}

/**
 * How to cut the connection of a request, for an answer that must not go on: false when there is none to
 * cut (a test's request). Through the front this breaks the answer off, and the front then cuts the caller's.
 */
export function connectionOf(c: { env: unknown }): () => boolean {
  return () => {
    const outgoing = envOf(c)?.outgoing;
    outgoing?.destroy();
    return outgoing !== undefined;
  };
}
