// What a stand-in asks another server in the test's network with.

import https from 'node:https';

export interface Asked {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export type Ask = (url: string, request?: Asked) => Promise<{ status: number; text: string }>;

/** Asks whatever name at one port of this machine, where a certificate that `ca` signed is believed. */
export function askAt(port: number, ca: string): Ask {
  return (url, { method = 'GET', headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const { host, hostname, pathname, search } = new URL(url);
      const sent = https.request({ host: '127.0.0.1', port, servername: hostname, ca, method, path: `${pathname}${search}`, headers: { ...headers, host }, agent: false, timeout: 5000 }, (answer) => {
        const chunks: Buffer[] = [];
        answer.on('data', (chunk: Buffer) => chunks.push(chunk));
        answer.on('error', reject);
        answer.on('end', () => resolve({ status: answer.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      });
      sent.on('error', reject);
      sent.on('timeout', () => sent.destroy(new Error(`no answer from ${host}`)));
      sent.end(body);
    });
}
