// The stand-in IMAP server of imap-stand-in.ts as a program, for the container case:
// `node imap-stand-in-cli.ts <certs dir> <port> <plain port> [<file>]`, listening on every address of its
// container with the CA, key and certificate the test made (ca.pem, server.key, server.pem), the
// user bob@example.org and the mailbox of standInFolders(), with the folder "Plans" whose one mail
// brings <file>. On <plain port> it takes plain TCP
// connections and says nothing: a port other than 993 that a user either reaches or does not.
// Prints "ready <port>" once it listens, "logins <n>" as sign-ins come, and "change <command>" for
// each command that would change the mailbox.

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { imapStandIn, planFolder, standInFolders } from './imap-stand-in.ts';

const [certs, port, plain, file] = process.argv.slice(2);
const server = await imapStandIn({
  user: 'bob@example.org',
  password: 'correct horse battery staple',
  folders: [...standInFolders(), ...(file ? [planFolder(path.basename(file), fs.readFileSync(file))] : [])],
  listenHost: '0.0.0.0',
  port: Number(port ?? 993),
  certs: { ca: path.join(certs!, 'ca.pem'), key: path.join(certs!, 'server.key'), cert: path.join(certs!, 'server.pem') },
});
await new Promise<void>((resolve) => net.createServer((s) => s.on('error', () => {})).listen(Number(plain ?? 8993), '0.0.0.0', resolve));
let told = 0;
let logins = 0;
setInterval(() => {
  while (told < server.changes.length) console.log(`change ${server.changes[told++]}`);
  if (server.logins !== logins) console.log(`logins ${(logins = server.logins)}`);
}, 200);
console.log(`ready ${server.port}`);
