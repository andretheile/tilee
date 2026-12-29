// The internet between people and servers, in the test's own hands. Each person's browser reaches
// everything through a line of their own, an HTTP proxy that knows the servers of the run by name. So a
// name like board.north.internal needs no entry on this computer, a line can be cut and mended like a
// phone's in a tunnel, and a page that asks for a host nobody serves is noticed.

import http from 'node:http';
import net from 'node:net';

/**
 * Where the servers of this worker are reached: a host name for its port 443, or a name with another port
 * (home.internal:8443), and the port on this computer.
 */
const servers = new Map<string, number>();

export function announce(hosts: string[], port: number): void {
  for (const host of hosts) servers.set(host, port);
}

export class Line {
  /** Hosts the browser asked for that no server of the run has. */
  readonly strangers = new Set<string>();
  /** What the browser is given as its proxy. */
  readonly address: string;
  #open = new Set<net.Socket>();
  #cut = false;
  #server: http.Server;

  private constructor(server: http.Server) {
    this.#server = server;
    this.address = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    server.on('connect', (request, client: net.Socket) => this.#connect(request.url ?? '', client));
  }

  static async open(): Promise<Line> {
    // Plain http goes nowhere: every server is reached with https, through CONNECT.
    const server = http.createServer((_, response) => response.writeHead(502).end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return new Line(server);
  }

  #connect(target: string, client: net.Socket): void {
    const host = target.replace(/:443$/, '');
    const port = servers.get(host);
    client.on('error', () => client.destroy());
    if (port === undefined) this.strangers.add(host);
    if (this.#cut || port === undefined) {
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    const server = net.connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      server.pipe(client).pipe(server);
    });
    this.#open.add(client);
    server.on('error', () => client.destroy());
    server.on('close', () => client.destroy());
    client.on('close', () => {
      this.#open.delete(client);
      server.destroy();
    });
  }

  /** The person has no network: what is open breaks off, and nothing new is reached. */
  cut(): void {
    this.#cut = true;
    for (const socket of this.#open) socket.destroy();
  }

  mend(): void {
    this.#cut = false;
  }

  async close(): Promise<void> {
    this.cut();
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }
}
