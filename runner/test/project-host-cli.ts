// The stand-in git host and package index of project-host.ts as a program, for the container tests:
// `node project-host-cli.ts <repos> <wheels> <certs dir> <port>`, listening on every
// address of its container, with the CA, key and certificate made by the test (ca.pem, server.key,
// server.pem in <certs dir>). Prints "ready <port>" once it listens.

import path from 'node:path';
import { standInHost } from './project-host.ts';

const [root, wheels, certs, port] = process.argv.slice(2);
const host = await standInHost({
  root: root!,
  wheels: wheels!,
  listenHost: '0.0.0.0',
  port: Number(port ?? 8443),
  certs: { ca: path.join(certs!, 'ca.pem'), key: path.join(certs!, 'server.key'), cert: path.join(certs!, 'server.pem') },
});
console.log(`ready ${host.port}`);
