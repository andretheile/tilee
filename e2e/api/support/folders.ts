// Temporary folders, what lies in one, and free ports.

import { readdirSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const made: string[] = [];

/** A new empty folder, gone at the end of the test file. */
export async function tempDir(prefix = 'tilee-api-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(made.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

/** The bytes of every file in this folder and those in it. */
export function sizeOf(folder: string): number {
  return readdirSync(folder, { recursive: true, withFileTypes: true }).reduce((sum, entry) => sum + (entry.isFile() ? statSync(path.join(entry.parentPath, entry.name)).size : 0), 0);
}

/** Whether a server can listen on `port` of this machine right now. */
function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

let portsGiven = 0;

/**
 * A port for a server the test starts next. Each test process takes its ports from a range of its own (by
 * vitest's number of the process, 250 ports each from 20000), below the ranges systems give to outgoing
 * connections: a port the system picked (`listen(0)`, closed again) was now and then taken by another test
 * file's server, or by a connection, before the test listened on it.
 */
export async function freePort(): Promise<number> {
  const first = 20000 + (Number(process.env.VITEST_POOL_ID ?? 0) % 40) * 250;
  for (;;) {
    const port = first + (portsGiven++ % 250);
    if (await canListen(port)) return port;
  }
}
