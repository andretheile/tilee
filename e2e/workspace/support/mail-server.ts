// The server of a person's mailbox, for a test: one that a workspace finds under the name SERVER, at an address like any
// out there. It takes one name and password, notes what it is asked for, and no real one is ever asked.

import fs from 'node:fs';
import { imapStandIn, planFolder, standInFolders, type ImapStandIn, type ImapStandInOptions, type StandInFolder } from '../../../runner/test/imap-stand-in.ts';

export const SERVER = 'imap.example.org';
export const USER = 'bob@example.org';
export const PASSWORD = 'correct horse battery staple';

export class MailServer {
  readonly #options: ImapStandInOptions;
  readonly #server: ImapStandIn;

  private constructor(options: ImapStandInOptions, server: ImapStandIn) {
    this.#options = options;
    this.#server = server;
  }

  /** Its inbox has five mails (`4711-11` to `4711-15`), and its folder "Plans" these besides. */
  static async open(...plans: StandInFolder[]): Promise<MailServer> {
    const options = { host: SERVER, user: USER, password: PASSWORD, folders: [...standInFolders(), ...plans] };
    return new MailServer(options, await imapStandIn(options));
  }

  close(): Promise<void> {
    return this.#server.close();
  }

  /** Where it is on this machine. */
  get port(): number {
    return this.#server.port;
  }

  /** The certificate of whoever signed its own. */
  get authority(): string {
    return fs.readFileSync(this.#server.ca, 'utf8');
  }

  /** From now on it takes another password. */
  takes(password: string): void {
    this.#options.password = password;
  }

  /** How often somebody signed in, or tried to. */
  get logins(): number {
    return this.#server.logins;
  }

  /** Everything that it was asked for and that changes a mailbox. */
  get changes(): string[] {
    return this.#server.changes;
  }
}

export { planFolder };
