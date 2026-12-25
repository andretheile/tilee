// How much the hub can do of one thing: a set number of connections, each a signed-in person of their own, and
// each sends the next request as soon as it has the answer. So the hub always has as much to do as there are
// connections, and the answers a second are the most that it and this machine manage together. The stand-in
// pages of the other stages cost more than such a request does, and would be measured instead of the hub: here
// a thread of its own writes the same bytes again and again, and looks in an answer only for its status and end.

import net from 'node:net';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const CONNECTIONS = 64;

/** What people do most, as the page asks it. */
export const KINDS = {
  'board-read': () => ({ method: 'GET', path: '/api/board' }),
  'tile-read': ({ tiles }) => ({ method: 'GET', path: `/api/data/${tiles[0]}` }),
  'tile-write': ({ tiles }) => ({ method: 'PUT', path: `/api/data/${tiles[0]}`, body: JSON.stringify({ items: Array.from({ length: 20 }, (_, n) => ({ id: `item-${n}`, text: `Number ${n} of a list`, done: n % 2 === 0 })) }) }),
};

/**
 * Has it done for `seconds`; resolves with the milliseconds each answer took, and how many were refused, by status.
 *
 * @param {{ port: number, accounts: { session: string, tiles: string[], address: string }[], kind: keyof typeof KINDS, seconds: number }} what
 * @returns {Promise<{ times: Float64Array, refused: Record<string, number> }>}
 */
export function most({ port, accounts, kind, seconds }) {
  const requests = Array.from({ length: CONNECTIONS }, (_, i) => {
    const account = accounts[i % accounts.length];
    const { method, path, body } = KINDS[kind](account);
    const head = [`${method} ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, `Origin: http://127.0.0.1:${port}`, `Cookie: board_session=${account.session}`, `X-Forwarded-For: ${account.address}`];
    if (body) head.push('Content-Type: application/json', `Content-Length: ${Buffer.byteLength(body)}`);
    return `${head.join('\r\n')}\r\n\r\n${body ?? ''}`;
  });
  return new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { port, requests, seconds } });
    worker.once('message', resolve);
    worker.once('error', reject);
  });
}

/** Where the first answer in `got` ends and its status; null while it is not whole. */
export function answerIn(got) {
  const head = got.indexOf('\r\n\r\n');
  if (head < 0) return null;
  const text = got.toString('latin1', 0, head);
  const status = Number(text.slice(9, 12));
  const length = /\r\ncontent-length: *(\d+)/i.exec(text)?.[1];
  let end = head + 4 + Number(length ?? 0);
  if (length === undefined && /\r\ntransfer-encoding: *chunked/i.test(text)) {
    const last = got.indexOf('0\r\n\r\n', head + 2);
    if (last < 0) return null;
    end = last + 5;
  }
  return got.length < end ? null : { status, end };
}

function go({ port, requests, seconds }) {
  const until = performance.now() + seconds * 1000;
  const times = [];
  const refused = {};
  let open = requests.length;
  const over = () => {
    open -= 1;
    if (open === 0) parentPort.postMessage({ times: Float64Array.from(times), refused });
  };
  for (const request of requests) {
    const socket = net.connect({ host: '127.0.0.1', port, noDelay: true });
    let sent = 0;
    let got = Buffer.alloc(0);
    const send = () => {
      sent = performance.now();
      socket.write(request);
    };
    socket.on('connect', send);
    socket.on('data', (part) => {
      got = got.length > 0 ? Buffer.concat([got, part]) : part;
      const answer = answerIn(got);
      if (!answer) return;
      const now = performance.now();
      if (answer.status < 300) times.push(now - sent);
      else refused[answer.status] = (refused[answer.status] ?? 0) + 1;
      got = got.subarray(answer.end);
      if (now < until) send();
      else socket.end();
    });
    // The end is told once, also after an error.
    socket.on('error', () => (refused.broken = (refused.broken ?? 0) + 1));
    socket.on('close', over);
  }
}

if (!isMainThread && workerData?.requests) go(workerData);
