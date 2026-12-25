// What a person is told about a workspace of their own and a managed one on request: a notice on
// the board, and for the first use of a token the person made, a mail to the account's confirmed
// address. Nothing here goes to a suspended account's address.

import type { AccountStore } from './accounts.ts';
import type { ChatHub } from './chat.ts';
import type { MailHub } from './mail.ts';
import { megabytes } from './runner-uploads.ts';
import { say } from './said.ts';

interface PairingNoticesOptions {
  accounts: AccountStore;
  /** The hub's mail, or null without mail. */
  mail: () => MailHub | null;
  chat: () => ChatHub;
  /** The account's page hears that its workspace changed (the `workspace` event). */
  changed: (user: string) => void;
  log: (line: string) => void;
  now?: () => number;
}

export class PairingNotices {
  readonly #options: PairingNoticesOptions;
  readonly #now: () => number;

  constructor(options: PairingNoticesOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /**
   * A token the person made was used for the first time. The board says so, and the
   * account's confirmed address gets a mail with the time, what such a workspace sees, and that a new
   * password ends it.
   */
  firstUse(user: string): void {
    const { accounts } = this.#options;
    this.#options.log(`workspace.own-token-first-use @${user}`);
    this.#options.chat().notice(user, 'assistant', say('workspace.connected'), 'workspace');
    const account = accounts.user(user);
    const address = accounts.address(user);
    const mail = this.#options.mail();
    if (!account || !address || !mail || accounts.suspended(user)) return;
    const time = new Date(this.#now()).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
    mail.queueNotice('workspace-connected', address, accounts.language(user) ?? 'en', { handle: account.handle, time });
  }

  /** A connector's token was used for the first time: the board says so (no mail: the connector sees no chat). */
  connectorFirstUse(user: string, name: string): void {
    this.#options.log(`connector.first-use @${user} ${name}`);
    this.#options.chat().notice(user, 'assistant', say('workspace.connector_connected', { name }), 'workspace');
  }

  /**
   * An upload of the workspace was refused for UPLOADS_LIMIT_MB, the
   * first time since one was last taken. The runner takes the refusal as final, so the board says what
   * the uploads would hold, the limit, and what makes room.
   */
  uploadsRefused(user: string, holds: number, limit: number): void {
    this.#options.log(`workspace.uploads-full @${user}`);
    this.#options.chat().notice(user, 'assistant', say('workspace.uploads_full', { holds: megabytes(holds), limit: megabytes(limit) }), 'workspace');
  }

  /**
   * The workspace's first published upload after it took the board over did not
   * hold some of the files the hub handed over, and did not say why. The board names them (at most
   * five) and where it says more.
   */
  handoverWaits(user: string, paths: readonly string[]): void {
    this.#options.log(`workspace.handover-waits @${user}: ${paths.length} files`);
    this.#options.chat().notice(user, 'assistant', say('workspace.handover_waits', { files: fileList(paths) }), 'workspace');
  }

  /**
   * The hand-over ended, and the workspace did not take some of the board's files.
   * The board names them (at most five), and until when they can be downloaded in Settings, Where your AI runs.
   */
  handoverLeft(user: string, paths: readonly string[], until: string | null): void {
    this.#options.log(`workspace.handover-left @${user}: ${paths.length} files`);
    const day = until ? until.slice(0, 10) : null;
    this.#options.chat().notice(user, 'assistant', day ? say('workspace.handover_left', { files: fileList(paths), until: day }) : say('workspace.handover_left_lost', { files: fileList(paths) }), 'workspace');
    this.#options.changed(user);
  }

  /** A request for a managed workspace ended without one; the board says so and why. */
  requestEnded(user: string, why: 'failed' | 'expired'): void {
    this.#options.chat().notice(user, 'assistant', say(why === 'failed' ? 'workspace.request_failed' : 'workspace.request_expired'), 'workspace');
    this.#options.changed(user);
  }
}

/** At most five paths, then how many more: a notice stays short, Settings shows them all. */
function fileList(paths: readonly string[]): string {
  const shown = paths.slice(0, 5).join(', ');
  return paths.length > 5 ? `${shown} (and ${paths.length - 5} more)` : shown;
}
