// Stands in for the runner at its socket, where the command asks it for what a workspace does itself.

import http from 'node:http';
import path from 'node:path';
import { afterEach } from 'vitest';
import { newFolder } from './repository.ts';

export interface Asked {
  method: string;
  url: string;
  body: any;
}

const open: http.Server[] = [];
afterEach(async () => {
  for (const socket of open.splice(0)) await new Promise((resolve) => socket.close(resolve));
});

/** Answers with this until the test ends: what it was asked, and the environment in which the command asks it. */
export async function standInRunner(answer: (asked: Asked) => [status: number, body: unknown]): Promise<{ got: Asked[]; env: { BOARD_SOCKET: string } }> {
  const got: Asked[] = [];
  const socket = http.createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8').on('data', (part: string) => (text += part));
    req.on('end', () => {
      const asked = { method: req.method!, url: req.url!, body: text ? JSON.parse(text) : null };
      got.push(asked);
      const [status, body] = answer(asked);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  open.push(socket);
  const at = path.join(newFolder(), 'board.sock');
  await new Promise<void>((resolve) => socket.listen(at, resolve));
  return { got, env: { BOARD_SOCKET: at } };
}
