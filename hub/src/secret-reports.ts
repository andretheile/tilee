// What the hub knows about each workspace's secrets:
// the runner's report of which secrets are set and when, and the key the page encrypts new values
// for. Never a value: the report is names and times only, and its shape is checked strictly before
// anything of it is kept (secrets-api.ts).
//
// The names are among the account's records, so that the page can list them while the workspace is stopped.
// The runner's key is kept in memory only: the runner makes a new one whenever it starts, and sends
// its report again whenever it connects, so a key the hub remembered from before could only be a
// stale one. It is dropped when the runner goes offline.
//
// Secrets exist only for a workspace that runs with separate users: its report carries
// `"protected": true`. For any other report the hub keeps nothing, forgets an earlier one, and
// remembers (in memory) only that this workspace cannot keep secrets, for the page to say so.
//
// The runner's word alone counts for nothing: in a workspace without
// separate users an agent can read the workspace token and send that report itself. A workspace
// counts as protected only while the administrator has marked it as running with separate users
// (admin CLI `separate-users`; scripts/add-workspace marks it when it starts one with such an image,
// `separate-users <handle> off` takes it away) and its runner's last report says so too. state() is the
// one place that decides it, and every path that offers secrets, Connect or "Check", and
// `separateUsers` in GET /api/agents, asks it. The mark is read from hub.sqlite each time, so that
// the admin CLI, another process, takes effect at once.
//
// A workspace on its person's own computer (the account's workspace mode
// `byo`) has no administrator to mark it. For it the mark is its runner's own word: the runner
// reports `protected` only when it runs in the workspace image and its start checks of the users
// and the exec services passed (exec.ids; without them it does not start at all); the
// computer, and what a runner changed by its person would put at risk, are that person's own. The
// administrator's mark (separate_users) is not needed for such an account; and only a report made
// since the account's newest workspace token counts, so that a new token (a new computer, or a
// token that got out) leaves nothing a runner of an older one claimed.

import type { DatabaseSync } from 'node:sqlite';
import type { Kind, Records } from './account-records.ts';
import type { PublicJwk, SecretsUnavailable } from './shared/types.ts';

interface SecretEntry {
  name: string;
  updatedAt: string;
}

type SecretsState =
  | { available: true; secrets: SecretEntry[]; publicKey: PublicJwk | null }
  | { available: false; reason: SecretsUnavailable };

const REPORT: Kind<{ secrets: SecretEntry[]; at: string }> = { name: 'secrets-report', id: () => '' };

/** The names and times of the runner's last protected report, or null without one. */
export const secretNames = (own: Records): SecretEntry[] | null => own.get(REPORT, '')?.secrets ?? null;

export class SecretReports {
  readonly #db: DatabaseSync;
  readonly #keys = new Map<string, PublicJwk>();
  /** Users whose latest report, since the hub started, said the workspace is not protected. */
  readonly #unprotected = new Set<string>();
  /** What this hub last told the user's pages of state(user).available (untold). */
  readonly #told = new Map<string, boolean>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /**
   * The runner's report, checked already. Returns whether anything the page shows changed: a name,
   * a time, the key, or whether secrets can be kept at all.
   */
  report(own: Records, secrets: readonly SecretEntry[], publicKey: PublicJwk, isProtected: boolean): boolean {
    const user = own.account;
    const before = this.#signature(own);
    if (!isProtected) {
      own.delete(REPORT, '');
      this.#keys.delete(user);
      this.#unprotected.add(user);
    } else {
      const sorted = [...secrets].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map(({ name, updatedAt }) => ({ name, updatedAt }));
      own.put(REPORT, { secrets: sorted, at: new Date().toISOString() });
      this.#keys.set(user, { kty: 'EC', crv: 'P-256', x: publicKey.x, y: publicKey.y });
      this.#unprotected.delete(user);
    }
    return this.#signature(own) !== before;
  }

  /**
   * A token the person made replaces whatever ran before; the
   * administrator's mark and the last report were about that, and both go.
   */
  replaced(own: Records): void {
    own.delete(REPORT, '');
    this.#keys.delete(own.account);
    this.#unprotected.delete(own.account);
    this.setMarked(own.account, false);
  }

  /** What is in memory of a deleted account. */
  forget(user: string): void {
    this.#keys.delete(user);
    this.#unprotected.delete(user);
    this.#told.delete(user);
  }

  /** The runner went away: its key goes with it. Returns whether there was one. */
  offline(user: string): boolean {
    return this.#keys.delete(user);
  }

  /**
   * Whether the user's workspace may be given secrets, a connect script and a check: marked by the
   * administrator and reported protected by its runner. The one function that decides it.
   */
  state(own: Records): SecretsState {
    const user = own.account;
    const byo = !this.marked(user);
    if ((byo && !this.ownMachine(user)) || this.#unprotected.has(user)) return { available: false, reason: 'not_protected' };
    const report = own.get(REPORT, '');
    if (!report || (byo && !this.#madeSinceToken(user, report.at))) return { available: false, reason: 'not_reported' };
    return { available: true, secrets: report.secrets, publicKey: this.#keys.get(user) ?? null };
  }

  /**
   * Whether the account's workspace runs on its person's own computer, where the
   * runner's report stands in for the administrator's mark. Read from hub.sqlite each time, as the mark.
   */
  ownMachine(user: string): boolean {
    const row = this.#db.prepare('SELECT workspace_mode FROM users WHERE id = ?').get(user) as { workspace_mode?: string } | undefined;
    return row?.workspace_mode === 'byo';
  }

  /** Whether a report was made since the account's newest workspace token. */
  #madeSinceToken(user: string, reportedAt: string): boolean {
    const token = this.#db.prepare('SELECT created_at FROM workspace_tokens WHERE user_id = ?').get(user) as { created_at: string } | undefined;
    return token !== undefined && Date.parse(reportedAt) >= Date.parse(token.created_at);
  }

  // --- the administrator's mark ---------------------------------------------------------------

  /** Whether the administrator marked the user's workspace as running with separate users. */
  marked(user: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM separate_users WHERE user_id = ?').get(user));
  }

  /** Marks it (true), or takes the mark away (false). Returns whether anything changed. */
  setMarked(user: string, marked: boolean): boolean {
    if (marked) {
      return this.#db.prepare('INSERT INTO separate_users (user_id, marked_at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING').run(user, new Date().toISOString()).changes > 0;
    }
    return this.#db.prepare('DELETE FROM separate_users WHERE user_id = ?').run(user).changes > 0;
  }

  /**
   * Whether the user's open pages must now hear that state(user).available changed (`separateUsers`
   * of GET /api/agents): true once for each change since they were last told, whoever made it (a
   * runner's report, the provisioner's mark, or the administrator's mark from another process), and
   * noted as told. Every path that tells the page asks here, so that one path telling it does not
   * hide from another a change that came after. `before` stands for what they were told while this
   * hub has told them nothing yet.
   */
  untold(own: Records, before: boolean): boolean {
    const user = own.account;
    const now = this.state(own).available;
    const told = this.#told.get(user) ?? before;
    this.#told.set(user, now);
    return now !== told;
  }

  /** Every marked workspace, by handle, with when it was marked. */
  marks(): { user: string; markedAt: string }[] {
    return (this.#db.prepare('SELECT user_id, marked_at FROM separate_users ORDER BY user_id').all() as { user_id: string; marked_at: string }[]).map((row) => ({
      user: row.user_id,
      markedAt: row.marked_at,
    }));
  }

  #signature(own: Records): string {
    return JSON.stringify(this.state(own));
  }
}
