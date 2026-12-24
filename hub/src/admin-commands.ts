// The admin CLI, run on the server next to the hub. It works on
// {DATA_DIR}/hub.sqlite directly, so it also works while the hub is stopped.
//
// What a script needs goes to stdout alone (the link or the token); explanations go to stderr.

import fs from 'node:fs';
import path from 'node:path';
import { handleOf, idOf } from './account-ids.ts';
import { AccountStore, handleProblemMessage, normalizeHandle, openHubDb, RESET_TTL_MS, retiredHandleKey, type HandleProblem, type UserRecord } from './accounts.ts';
import { adminDeletionCheck, DELETION_STEPS, HANDLE_MISMATCH_WORDS, lastManagerWords, pageAccountsChangedWords, syncRetiredHandles } from './deletions.ts';
import { loadOrCreateSecret } from './secrets.ts';
import { maskAddress, parseAddress } from './addresses.ts';
import { serverName, type HubConfig } from './config.ts';
import { native } from './native.ts';
import { readMailStatus, smtpSettings } from './mail.ts';
import { adminMail, noticeMail, type NoticeKind } from './mail-texts.ts';
import { buildMessage, sendMessage, SmtpError } from './smtp.ts';
import { randomBytes } from 'node:crypto';
import { parseServerName } from '@tilee/rules/addresses';
import {
  cleanJobMessage,
  DEFAULT_MACHINE,
  ENDED_JOBS_SHOWN,
  forgetInventory,
  listJobs,
  listProvisioners,
  MACHINE_PATTERN,
  makeProvisionerToken,
  queueRetry,
  type JobRow,
  type ProvisionerRow,
} from './provisioning.ts';
import { SecretReports } from './secret-reports.ts';
import { agentLines, busyNow } from './busy.ts';
import { Gallery, LibraryStore } from './library.ts';
import { visibleText } from './library-check.ts';
import { GALLERY_ID_PATTERN, GALLERY_IDEA_ID_PATTERN, GALLERY_PROJECT_ID_PATTERN, isLibraryId, STARTER_ID_PATTERN, WIDGET_NAME_PATTERN } from './shared/types.ts';
import { GalleryStore } from './galleries.ts';
import { DEFAULT_GALLERIES } from './gallery-settings.ts';
import { problemLine } from './gallery-idea.ts';
import { checkDisplayName, checkInvitationNote } from './shared/names.ts';
import { printLoad } from './load.ts';
import { siteHostCommand } from './site-hosts.ts';
import { PasskeyStore, PASSKEY_ID, passkeyInfo } from './passkey-store.ts';
import { DEFAULT_PASSKEY_ALGORITHMS, PASSKEY_ALGORITHMS } from './passkey-settings.ts';
import { askedAnswer, askSleep, sleepListing } from './sleep.ts';
import { AccountFiles } from './account-files.ts';
import { AccountRecords } from './account-records.ts';
import { archiveCounts, archiveTarget, exportAccountArchive, hubJsonMaxBytes, importAccountArchive, keptOnServer, loginsEnded, planAccountImport } from './workspace-archive.ts';
import { ARCHIVE_MAC_ALGORITHM, ARCHIVE_MAC_KEY, archiveMac, HOLD_MAX_MS, heldNow, holdReason, holdWorkspace, releaseWorkspace } from './workspace-hold.ts';
import { HandoverState, type LeftFile } from './handover-state.ts';
import { readInside, realRoot } from './files.ts';
import { readEvents } from './events-out.ts';
import { SnapshotStore } from './snapshots.ts';
import { blockLibraryFile, HUB_RESERVE, libraryReport, SMALL_ACCOUNT, unblockLibraryFile } from './tile-libraries.ts';
import { mirrorSha, mirrorUnblocks, noteTakedowns, TAKEDOWNS_FILE, TAKEDOWNS_REMEDY, type Takedown } from './takedowns.ts';

const ADMIN_USAGE = `Usage: node hub/dist/admin.js <command>   (or: pnpm hub:admin <command>)

  invite [--handle <handle> [--take-listed]] [--note <text>]
                               Print a one-time invite link, valid for 7 days. With --handle the
                               invited person gets exactly that handle; --note says whom it is for,
                               for the administrators' list in the page. Needs a place left
                               (MAX_WORKSPACES); refused while REGISTRATION=closed. A handle that a
                               provisioner's report lists as a workspace, and nothing else holds, is
                               taken only with --take-listed: when that workspace is this person's
                               (after restoring the hub's data from a backup older than it).
  users                        List users, whether a workspace token exists, and when their
                               runner was last seen.
  workspace-token <handle>     Create a new workspace token and print it once. The previous token
                               stops working, a token the person made too, and the account becomes
                               managed: a workspace the server runs.
  revoke-token <handle>        Revoke the workspace token without creating a new one. A connected
                               runner is disconnected within a few seconds.
  end-handover <handle>        End the wait for a workspace to take over the board the hub held,
                               when it cannot end by itself. The workspace's next upload is then
                               taken as it is. The board the hub held is kept for the person for 30
                               days (Settings, Workspace), and its views stay as they are until that
                               upload.
  reset-password <handle>      Print a one-time link to set a new password, valid for 24 hours.
                               Setting it removes the account's passkeys too.
  passkeys [<handle>]          The passkeys of an account: id, name, when made and last used, the
                               address it was made for, its algorithm, whether it is synced, and
                               whether it signs in here now. Without a handle, how many each account
                               has, and those made for another address.
  remove-passkeys <handle> [<passkey id>]
                               Remove every passkey of the account, or the one with that id (pk_...).
                               The person signs in with the password. When mail is set up and the
                               account has an address, the person is told by mail at once. The
                               account's sessions stay; reset-password's link ends both.
  suspend <handle>             Suspend an account: it cannot sign in and its sessions end; its page,
                               public links and sites answer as if they did not exist; its runner is
                               disconnected and refused; it gets no mail and its channels are
                               silent. Nothing of it is deleted.
  unsuspend <handle>           Lift the suspension: everything is as it was.
  sign-out-everyone            After restoring the hub's data from an older backup: end every
                               session of every account, with the devices they allowed
                               notifications on, every link for a new password, every app's access
                               (Settings, Apps with access) and every connector's token. Everybody
                               signs in again, lets their apps in again and makes their connectors a
                               new token. The workspaces' tokens stay: runners stay connected.
  delete-account <handle> [--with-page-accounts]
                               Delete an account and everything in it, for good: a person or a
                               page account, a suspended one too, never one named in ADMINS. Asks
                               for the handle again first. A person who is the last manager of page
                               accounts is refused unless --with-page-accounts is given; those are
                               named, and deleted with it. The running hub carries it out within
                               seconds (or at its next start); a workspace the server made is
                               removed by the provisioner, or waits for you in the administrators'
                               list.
  page-account <handle> --manager <user> [--name <name>] [--take-listed]
                               Create a page account (it stands for a thing, has no password, and
                               its managers act for it), or add a manager to an existing one.
                               --take-listed as for invite.
  provision <handle>           Make the workspace of an account again, as "Try again" in the page's
                               Accounts does, once its last try failed for good. Needs a
                               provisioner (PROVISIONER_SOCKET). Prints the new job's id.
  provisioner-token [<machine>]
                               Make the provisioner's token for that machine (main when not given)
                               and print it once. The machine's earlier token stops working.
  forget-inventory <machine>   Forget the last inventory of a machine whose provisioner is gone for
                               good (switched off, its machine renamed or replaced): the workspaces
                               it named no longer keep their handles taken, nor "Removed" refused in
                               the administrators' list. Refused while that machine counts as
                               connected (it reported within the last 15 minutes). Its token stays.
  jobs                         List the jobs that make and remove workspaces: the open ones and the
                               last 20 that ended, with their codes and messages.
  mail-test <address>          Send one test mail to that address through the relay of the mail
                               settings, and print what the relay answered. Sends nothing else and
                               registers nobody.
  mail-status                  The hub's last check of the relay, whether mail counts as down, and
                               its last 20 sends (their kind, outcome and the relay's reply code,
                               never an address).
  remove-address <handle>      Remove the e-mail address of an account. It then signs in with its
                               handle only, and gets a new password by reset-password.
  separate-users [<handle> on|off]
                               Mark a workspace as running with separate users (on), or take the
                               mark away (off); without a handle, list the marked workspaces.
                               Secrets, Connect and Check need the mark and the runner's report.
                               scripts/add-workspace sets it.
  busy [<handle>]              Whether an account's workspace is in use: an agent run that waits or
                               runs, a job that runs, a sign-in or a connection in progress, a take
                               that waits, a routine due within 2 minutes. For one handle: exit code
                               0 and nothing when it is not, 3 and one line per reason when it is;
                               without one, a line for each account that is.
  agents <handle>              What the account's runner last reported of its agents, for scripts:
                               "reported <time>" or "reported never", then "<agent> signed-in",
                               "signed-out", "unknown" or "not-installed", with "time-up" or
                               "paused" after it when so. scripts/update-workspaces asks both.
  library list                 List the library: every entry people offered, every starter of the
                               gallery and every idea of the galleries this hub follows, with its id,
                               version, who offered it and how often it was taken; removed entries,
                               hidden starters and ideas, and ideas that failed are marked.
  library remove <id>          Remove an entry (le_...), or hide a starter (st_<name>) or an idea of a
                               gallery (gi_<gallery>_<name>), at once, for every account; copies
                               already taken stay. What is hidden stays hidden across updates and
                               fetches.
  library restore <id>         Bring back an entry, a starter or an idea that was removed or hidden.
  mirror [list]                The files of code hosts the hub keeps for tiles: what it keeps and
                               fetched today against its bounds, the ten accounts that hold the most
                               (their tiles and their previews) and that fetched the most today, and
                               what is blocked.
  mirror block <path>          Take a file of the mirror down (/npm/..., /gh/..., /ajax/libs/...): its
                               bytes go from the disk at once, under every path that has them, the hub
                               answers 404 for it and never keeps those bytes again, and a tile that
                               names it says so on its board.
  mirror unblock <path>        Lift the block, with the paths blocked for having its bytes: they are
                               fetched again for whoever names them.
  galleries                    The App at the gallery's host through which tiles are proposed
                               (compose.gallery.yaml): its repository, its id, the name it acts
                               under and whether it works, never its key or a token; the proposals
                               by state.
                               Then the galleries this hub follows (GALLERIES): each one's address,
                               when it was last asked and last answered, why not, how many of its
                               ideas are listed and how many failed; then every idea that failed,
                               with each fault.
  galleries fetch              Ask the hub to fetch every gallery with an address now; it does so
                               within 30 seconds, and \`galleries\` shows how it went.
  galleries hide <gallery>     Hide a whole gallery (product, or its id as \`galleries\` lists it), or
  galleries show <gallery>     show it again; hidden stays hidden across fetches and updates.
  servers [list]               The other Tilee servers this one knows (SERVERS=on): what each says of
                               its build, how many tiles are shared or offered between the two, its
                               key's id, and which are shut out or in doubt. First this server's
                               own name and key's id, for another operator to compare.
  servers trust <server>       Take over the key a server shows now in place of the one it had, after
                               you asked its operator whether it is theirs: compare the key's id.
  servers block <server>       Shut a server out: every share with it ends, and nothing it says is
                               heard. \`servers unblock <server>\` lets it in again; what ended stays
                               ended.
  servers new-key              Make this server a new key, which the old one vouches for, when
                               somebody else may have the old one. Restart the hub after it.
  event-account <handle>       What an account is called in the events that a monitoring program
                               reads (docs/events.md), or, given that name (acc_...), whose it is.
  site-host [<handle> <name> <host> | --remove <host>]
                               Give a public site of an account (sites/<name>/ of its workspace) a host
                               name of its own: the hub then answers that host with the site and
                               nothing else, while its tile is on the account's page. The proxy needs
                               a rule for the host (docker/README.md). Without arguments, list them.
  workspaces                   Every workspace that sleeps or has slept: its state (awake,
                               falling_asleep, asleep, waking), since when, why it last woke, how
                               often it woke in the last day, a wake that failed, and whether its
                               account switched sleeping off.
  sleep <handle> [--anyway]    Put the workspace to sleep now, as the hub does after SLEEP_AFTER:
                               only when nothing runs in it and no page of its account is open (the
                               reasons are printed otherwise, exit code 3). Waits up to 90 seconds.
                               An account that switched sleeping off is refused unless --anyway.
  wake <handle>                Wake the workspace now. Waits up to 90 seconds; exit code 0 once its
                               runner is connected, 1 otherwise.
  load                         What the running hub wrote of its load in the last 10 seconds: its main
                               loop's delay over the last 10 minutes, open streams, runners, triggers
                               waiting, the index's and the mail's waiting work, and its workers' tasks.
                               Exit code 1 when the hub has not written it for 30 seconds.
  export-account <handle> [--with-tokens] [--with-logins]
                               The account's rows of its workspace's content as hub.json on standard
                               output (scripts/export-workspace runs it).
  import-account <handle> [--replace] [--check-only] [--keep-since <time>]
                               hub.json from standard input, checked as hostile, into <handle>
                               (scripts/import-workspace runs it). --check-only makes every check
                               and changes nothing.
  archive-target <handle>      What the account is, as JSON, for the two scripts.
  hold <handle> --owner <word> [--minutes <n>] [--renew] | --release [--owner <word>] | --check
                               Keeps the hub from starting or stopping the workspace while its archive
                               is written or read (the two scripts do it themselves); --renew renews
                               only a hold the owner has now.
  gc-snapshots                 Removes from the store of snapshot files every file no board uses any
                               more, and what interrupted uploads left that is older than 10 minutes,
                               and says whether boards can share files here. The hub does this itself
                               every hour, and shares new files then; safe to run while it runs. It
                               never removes a file a board uses.

Reads DATA_DIR, PUBLIC_ORIGIN, MAX_PAGE_ACCOUNTS, MAX_WORKSPACES, REGISTRATION, PROVISIONER_SOCKET, PASSKEYS, PASSKEY_ALGORITHMS, SERVERS and the mail settings like the hub. Exit codes: 0 ok, 1 failed, 2 usage error.`;

/**
 * How to run admin `command` where this hub runs, for its start lines. With the hub's sources here
 * (pnpm dev, pnpm start in a checkout, also in a dev container) it is the repository script. Without
 * them, inside a container, it is the hub image, which has only the built hub and no pnpm: the built
 * CLI inside the container, which compose.yaml names board-hub (docker/README.md). Anywhere else, the
 * built CLI by its path. `hubDir` is the hub package's folder, the parent of the running main's own.
 */
export function adminCommandHint(
  command: string,
  { hubDir, cwd = process.cwd(), exists = fs.existsSync }: { hubDir: string; cwd?: string; exists?: (file: string) => boolean },
): string {
  if (exists(path.join(hubDir, 'src', 'admin.ts'))) return `pnpm hub:admin ${command}`;
  const built = path.join(hubDir, 'dist', 'admin.js');
  const relative = path.relative(cwd, built);
  const cli = relative.startsWith('..') || path.isAbsolute(relative) ? built : relative;
  if (exists('/.dockerenv')) return `docker exec board-hub node ${cli} ${command}`;
  return `node ${cli} ${command}`;
}

interface AdminIo {
  out(line: string): void;
  err(line: string): void;
  in?(): string;
  /** Standard input as bytes, at most `max` of them (the import of an archive). */
  inBytes?(max: number): Buffer;
}

class UsageError extends Error {}

function formatTime(iso: string | null): string {
  if (!iso) return 'never';
  return iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

/** Runs one admin command. Returns the exit code. */
export function runAdmin(args: readonly string[], config: HubConfig, io: AdminIo, now: () => number = Date.now): number {
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    (command ? io.out : io.err)(ADMIN_USAGE);
    return command ? 0 : 2;
  }
  let db;
  try {
    db = openHubDb(config.dataDir);
  } catch (error) {
    io.err(`Cannot open the account database in ${config.dataDir}: ${(error as Error).message}`);
    return 1;
  }
  try {
    // With the key of the retired handles, so that a retired handle counts as taken here too.
    const accounts = new AccountStore(db, now, retiredHandleKey(loadOrCreateSecret(config.dataDir)));
    switch (command) {
      case 'invite': {
        // invite [--handle <handle> [--take-listed]] [--note <text>]
        const options = new Map<string, string>();
        let takeListed = false;
        for (let i = 0; i < rest.length; i += 2) {
          const flag = rest[i] ?? '';
          if (flag === '--take-listed' && !takeListed) {
            takeListed = true;
            i -= 1;
            continue;
          }
          const value = rest[i + 1];
          if ((flag !== '--handle' && flag !== '--note') || value === undefined || options.has(flag)) {
            throw new UsageError('invite takes no arguments, or --handle <handle> (with --take-listed) and --note <text>');
          }
          options.set(flag, value);
        }
        const handle = options.has('--handle') ? normalizeHandle(options.get('--handle') ?? '') : null;
        if (takeListed && handle === null) throw new UsageError('--take-listed goes with --handle <handle>');
        const note = checkInvitationNote(options.get('--note'));
        if (!note.ok) throw new UsageError(`--note: ${note.message}`);
        const made = accounts.createInvitation({ handle, note: note.note, madeBy: null, total: config.maxWorkspaces, registration: config.registration, takeListed });
        if (!made.ok) {
          if (made.reason === 'registration_closed') throw new Error('invitations are switched off on this server (REGISTRATION=closed)');
          if (made.reason === 'no_places_left') {
            const places = accounts.places(config.maxWorkspaces);
            throw new Error(
              `no place is left: MAX_WORKSPACES is ${config.maxWorkspaces}, ${places.used} ${places.used === 1 ? 'is' : 'are'} used and ${places.held} held by open invitations. Withdraw an invitation in the page, or raise MAX_WORKSPACES`,
            );
          }
          throw new Error(takenMessage(accounts, handle ?? '', made.reason));
        }
        io.out(`${config.publicOrigin}/invite/${made.code}`);
        io.err(`One-time invite${handle ? ` for the handle "${handle}"` : ''}, valid for 7 days. Send the link to the person.`);
        return 0;
      }
      case 'provision': {
        // Does what the page's retry path does. The running hub sees the
        // new job within seconds and gives it to the provisioner.
        const handle = singleHandle(rest, 'provision');
        const user = accountOf(accounts, handle);
        if (!config.provisionerSocket) throw new Error(`this server has no provisioner (PROVISIONER_SOCKET is not set): make the workspace with scripts/add-workspace ${handle}`);
        const result = queueRetry(db, accounts, user.id, new Date(now()).toISOString());
        if (!result.ok) {
          throw new Error(`the last try to make the workspace of "${handle}" has not failed: it is still going, it ended well, or there was none (see: jobs)`);
        }
        io.out(result.job);
        io.err(`Queued the workspace of "${handle}" again. The hub gives the job to the provisioner within seconds; follow it with: jobs`);
        return 0;
      }
      case 'provisioner-token': {
        // Printed once, only its hash is kept; the machine's earlier one stops working.
        if (rest.length > 1) throw new UsageError('provisioner-token takes at most one machine name');
        const machine = rest[0] ?? DEFAULT_MACHINE;
        if (!MACHINE_PATTERN.test(machine)) throw new UsageError(`"${machine}" is not a machine's name: 1 to 40 lowercase letters, digits, "_" and "-"`);
        io.out(makeProvisionerToken(db, machine, new Date(now()).toISOString()));
        io.err(`New provisioner token for the machine "${machine}". It is shown only this once; the machine's earlier token no longer works.`);
        io.err("Give it to the provisioner as its token file (PROVISION_TOKEN_FILE); the hub takes it on PROVISIONER_SOCKET only.");
        return 0;
      }
      case 'forget-inventory': {
        // Without this, a gone machine's last report would keep "Removed" refused and its handles
        // taken for good.
        if (rest.length !== 1 || !rest[0]) throw new UsageError('forget-inventory needs exactly one machine name');
        const machine = rest[0];
        if (!MACHINE_PATTERN.test(machine)) throw new UsageError(`"${machine}" is not a machine's name: 1 to 40 lowercase letters, digits, "_" and "-"`);
        const forgot = forgetInventory(db, machine, now());
        if (!forgot.ok) {
          if (forgot.reason === 'unknown') throw new Error(`no provisioner of the machine "${machine}" has a token here (see: jobs)`);
          if (forgot.reason === 'nothing') throw new Error(`the machine "${machine}" holds no inventory: nothing to forget`);
          throw new Error(
            `the provisioner of the machine "${machine}" reported ${formatTime(forgot.reportedAt)}, so it counts as connected: stop it first, and try again once 15 minutes have passed without a report`,
          );
        }
        io.err(
          `Forgot the last inventory of the machine "${machine}" (reported ${formatTime(forgot.reportedAt)}, ${forgot.workspaces} ${forgot.workspaces === 1 ? 'workspace' : 'workspaces'}). The handles it named are free of it, and "Removed" is no longer refused for them. If its provisioner connects again, its next report names them again.`,
        );
        return 0;
      }
      case 'jobs': {
        if (rest.length > 0) throw new UsageError('jobs takes no arguments');
        const { open, ended } = listJobs(db);
        printJobs(io, 'Open jobs', open, 'No job is open.');
        printJobs(io, `The last ${ENDED_JOBS_SHOWN} that ended`, ended, 'No job has ended yet.');
        const machines = listProvisioners(db);
        if (machines.length === 0) io.out('No provisioner has a token yet: provisioner-token');
        for (const machine of machines) io.out(provisionerLine(machine));
        return 0;
      }
      case 'users': {
        if (rest.length > 0) throw new UsageError('users takes no arguments');
        const users = accounts.users();
        if (users.length === 0) {
          io.err('No users yet. Create an invite with: invite');
          return 0;
        }
        // The number is the name of the account's folders in the hub's data.
        const rows = [['HANDLE', 'NAME', 'TOKEN', 'RUNNER LAST SEEN', 'CREATED', 'NUMBER']];
        // A page account is marked after its name.
        for (const u of users) {
          // An account being deleted is listed until its row goes, marked so.
          const marks = [u.kind === 'page' ? '[page account]' : '', accounts.beingDeleted(u.id) ? '[being deleted]' : accounts.suspended(u.id) ? '[suspended]' : ''].filter(Boolean).join(' ');
          rows.push([u.handle, marks ? `${u.name} ${marks}` : u.name, u.hasToken ? 'yes' : 'no', formatTime(u.lastSeen), formatTime(u.createdAt), u.id]);
        }
        const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
        for (const row of rows) io.out(row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ').trimEnd());
        return 0;
      }
      case 'workspace-token': {
        // A token the administrator makes is for a workspace the server
        // runs: the account becomes managed, whatever it was, and a token the person made ends.
        const handle = singleHandle(rest, 'workspace-token');
        const user = accountOf(accounts, handle);
        const before = accounts.workspaceTokenInfo(user.id);
        io.out(accounts.createWorkspaceToken(user.id));
        // From the hub, the board is marked for the managed workspace to take over.
        accounts.moveWorkspace(user.id, 'provisioned');
        io.err(`New workspace token for "${handle}". It is shown only this once; the previous token no longer works.`);
        if (before.own) io.err(`It ends the token "${handle}" made for a workspace of their own; that workspace is disconnected within a few seconds.`);
        if (user.workspaceMode !== 'provisioned') io.err(`"${handle}" was ${user.workspaceMode === 'hub' ? 'a board on the hub' : 'an account with a workspace of its own'}; it is managed now, a workspace the server runs, and uses a place (MAX_WORKSPACES).`);
        // The runner of a workspace the server runs reads its token from its own file in the home
        // volume, which scripts/add-workspace writes; it refuses one in the container's environment.
        io.err(`Give it to its workspace on standard input: scripts/add-workspace ${handle} --recreate --token-stdin writes it into the runner's own file. scripts/add-workspace without --token-stdin makes a token itself and needs none from here.`);
        return 0;
      }
      case 'revoke-token': {
        const handle = singleHandle(rest, 'revoke-token');
        // The command of the administrators' list (scripts/remove-workspace)
        // revokes the token of an account that was deleted; its token ended with it.
        if (!accounts.byHandle(handle) && (accounts.handleRetired(handle) || accounts.workspaceRemovals().some((removal) => removal.handle === handle))) {
          io.err(`"${handle}" was deleted; its workspace token ended with it, nothing to revoke.`);
          return 0;
        }
        if (accounts.revokeWorkspaceToken(accountOf(accounts, handle).id)) {
          io.err(`Revoked the workspace token of "${handle}". A connected runner is disconnected within a few seconds.`);
        } else {
          io.err(`"${handle}" has no workspace token; nothing to revoke.`);
        }
        return 0;
      }
      case 'page-account': {
        // page-account <handle> --manager <user> [--name <name>]
        const [rawHandle, ...flags] = rest;
        const options = new Map<string, string>();
        let takeListed = false;
        for (let i = 0; i < flags.length; i += 2) {
          const flag = flags[i] ?? '';
          if (flag === '--take-listed' && !takeListed) {
            takeListed = true;
            i -= 1;
            continue;
          }
          const value = flags[i + 1];
          if ((flag !== '--manager' && flag !== '--name') || value === undefined || options.has(flag)) {
            throw new UsageError('page-account takes a handle, --manager <user> and optionally --name <name> and --take-listed');
          }
          options.set(flag, value);
        }
        const managerFlag = options.get('--manager');
        if (!rawHandle || rawHandle.startsWith('--') || !managerFlag) throw new UsageError('page-account needs a handle and --manager <user>');
        const handle = normalizeHandle(rawHandle);
        const manager = normalizeHandle(managerFlag);
        const person = accounts.byHandle(manager);
        if (person?.kind !== 'person') throw new Error(`there is no person "${manager}" (a manager signs in, so it cannot be a page account)`);
        const existing = accounts.byHandle(handle);
        if (existing) {
          if (existing.kind !== 'page') throw new Error(`"${handle}" is a person's account, not a page account`);
          const added = accounts.addManager(existing.id, person.id, config.maxPageAccounts);
          if (added === 'too_many') throw new Error(`"${manager}" manages ${config.maxPageAccounts} page accounts already (MAX_PAGE_ACCOUNTS)`);
          io.err(added === 'added' ? `"${manager}" now manages the page account "${handle}".` : `"${manager}" manages "${handle}" already.`);
          return 0;
        }
        // The rules of every display name.
        const named = checkDisplayName(options.get('--name') ?? handle);
        if (!named.ok) throw new UsageError(`--name: ${named.message}`);
        const name = named.name;
        const result = accounts.createPageAccount(handle, name, person.id, config.maxPageAccounts, undefined, { takeListed });
        if (!result.ok) {
          if (result.reason === 'too_many') throw new Error(`"${manager}" manages ${config.maxPageAccounts} page accounts already (MAX_PAGE_ACCOUNTS)`);
          if (result.reason === 'not_a_person') throw new Error(`"${manager}" is not a person`);
          if (result.reason === 'accounts_full') throw new Error('the server holds as many accounts as MAX_ACCOUNTS allows');
          // Not counted here: the administrator's CLI has no limit of the day.
          if (result.reason === 'too_many_today') throw new Error('too many page accounts today');
          throw new Error(takenMessage(accounts, handle, result.reason));
        }
        io.out(handle);
        io.err(`Created the page account "${handle}" (${name}), managed by "${manager}". It has no password: ${manager} switches into it in Settings, Page accounts.`);
        io.err(`Give it a workspace like any account: scripts/add-workspace ${handle}`);
        return 0;
      }
      case 'separate-users': {
        // The administrator's word that a workspace runs with
        // separate users; the runner's report alone counts for nothing.
        const reports = new SecretReports(db);
        if (rest.length === 0) {
          const marks = reports.marks();
          if (marks.length === 0) io.err('No workspace is marked as running with separate users.');
          for (const mark of marks) io.out(`${handleOf(db, mark.user)}  ${formatTime(mark.markedAt)}`);
          return 0;
        }
        const [rawHandle, value, ...extra] = rest;
        if (!rawHandle || (value !== 'on' && value !== 'off') || extra.length > 0) throw new UsageError('separate-users takes no arguments, or <handle> on|off');
        const handle = normalizeHandle(rawHandle);
        const changed = reports.setMarked(accountOf(accounts, handle).id, value === 'on');
        if (value === 'on') {
          io.err(
            changed
              ? `Marked the workspace of "${handle}" as running with separate users. Secrets, Connect and Check open once its runner reports the same.`
              : `The workspace of "${handle}" was marked already.`,
          );
        } else {
          io.err(changed ? `Took the mark away from the workspace of "${handle}": it offers no secrets, Connect or Check.` : `The workspace of "${handle}" was not marked.`);
        }
        return 0;
      }
      case 'event-account': {
        // Whoever reads the events knows accounts by these names alone (docs/events.md).
        const named = rest[0] ?? '';
        const inEvents = rest.length === 1 && named.startsWith('acc_');
        const handle = inEvents ? '' : singleHandle(rest, command);
        const events = readEvents(config.dataDir);
        if (!events) throw new Error('this server keeps no events (EVENTS_TOKEN_FILE; docs/events.md)');
        const whose = inEvents ? accounts.users().find((user) => events.account(user.id) === named) : accounts.byHandle(handle);
        if (!whose) throw new Error(inEvents ? `no account of this server is called ${named} in the events: it may have been deleted since` : `there is no user "${handle}"`);
        io.out(inEvents ? whose.handle : events.account(whose.id));
        return 0;
      }
      case 'library': {
        // What people offered and the starters, for an administrator.
        const [sub, id, ...more] = rest;
        const library = new LibraryStore({ db, gallery: new Gallery({ appName: config.appName, log: (line) => io.err(line) }), now });
        const galleries = new GalleryStore(db, config.galleries ?? DEFAULT_GALLERIES, now);
        if (sub === 'list') {
          if (id !== undefined) throw new UsageError('library list takes no arguments');
          const entries = library.allEntries();
          const starters = library.gallery.names();
          io.out(`${entries.length} ${entries.length === 1 ? 'entry' : 'entries'} of people, ${starters.length} starters:`);
          for (const e of entries) {
            const marks = [e.removedAt ? `REMOVED ${formatTime(e.removedAt)}` : '', e.hasScript ? `script, contacts ${e.contacts.join(' ') || 'nothing it names'}` : ''].filter(Boolean);
            // What an account wrote is printed with its control characters made visible.
            io.out(visibleText(`  ${e.id}  v${e.version}  "${e.title}" by ${e.ownerName} (${handleOf(db, e.user)}), offered ${formatTime(e.offeredAt)}, taken ${e.taken}${marks.length ? `  [${marks.join('; ')}]` : ''}`));
          }
          for (const name of starters) {
            const starter = library.gallery.get(name)!;
            io.out(`  st_${name}  v${starter.version}  "${starter.text.en.title}" (starter), taken ${library.starterTaken(name)}${library.starterHidden(name) ? '  [HIDDEN]' : ''}`);
          }
          // What another gallery's maker wrote is printed with its control characters made visible.
          for (const idea of galleries.all()) {
            const leftOut = idea.leftOut
              ? `LEFT OUT: its project ${idea.leftOut.project} ${idea.leftOut.why === 'hidden' ? 'is hidden' : idea.leftOut.why === 'failed' ? 'failed its check' : 'is not in its gallery'}`
              : '';
            const marks = [idea.hidden ? 'HIDDEN' : '', leftOut, idea.project ? `project ${idea.project}` : '', idea.hasScript ? `script, contacts ${idea.contacts.join(' ') || 'nothing it names'}` : ''].filter(Boolean);
            const by = idea.card?.credit ? ` by ${JSON.stringify(idea.card.credit)}` : '';
            io.out(visibleText(`  ${idea.id}  v${idea.version}  "${idea.card?.en.title ?? idea.name}"${by} (gallery ${idea.gallery}, ${idea.source}), taken ${idea.taken}${marks.length ? `  [${marks.join('; ')}]` : ''}`));
          }
          // What the hub did not take, apart.
          for (const refused of galleries.refusals()) {
            const marks = [refused.hidden ? 'HIDDEN' : '', refused.besideListed ? 'FAILED, an earlier version stays listed' : 'FAILED'].filter(Boolean);
            io.out(visibleText(`  ${refused.id}  v${refused.version}  "${refused.title}" (gallery ${refused.gallery}, ${refused.source})  [${marks.join('; ')}]`));
          }
          // The galleries' projects of packages, which their ideas name.
          for (const project of galleries.allProjects()) {
            const marks = [project.hidden ? 'HIDDEN, with every idea that names it' : '', `named by ${project.ideas.length ? project.ideas.join(', ') : 'no idea'}`].filter(Boolean);
            io.out(visibleText(`  ${project.id}  v${project.version}  package ${project.package}, hosts ${project.card.hosts.join(' ') || 'none'} (gallery ${project.gallery}, ${project.source})  [${marks.join('; ')}]`));
          }
          for (const refused of galleries.projectRefusals()) {
            io.out(`  ${refused.id}  v${refused.version}  (gallery ${refused.gallery}, ${refused.source})  [${refused.besideListed ? 'FAILED, an earlier version stays listed' : 'FAILED'}]`);
          }
          return 0;
        }
        if (sub === 'remove' || sub === 'restore') {
          if (!id || more.length > 0) throw new UsageError(`library ${sub} takes one id: le_..., st_<name>, gi_<gallery>_<name> or gj_<gallery>_<project>`);
          const project = GALLERY_PROJECT_ID_PATTERN.exec(id);
          if (project) {
            // A gallery's project is hidden as an idea is, and every idea that names it with it.
            if (!galleries.knownProject(project[1]!, project[2]!)) throw new Error(`this hub has no project "${id}" of a gallery`);
            if (sub === 'remove') {
              galleries.hideProject(project[1]!, project[2]!);
              noteTakedown(config, io, now, [{ kind: 'library', subject: id }]);
            } else {
              noteLifting(config, now, [{ kind: 'library', subject: id }]);
              galleries.showProject(project[1]!, project[2]!);
            }
            io.err(
              sub === 'remove'
                ? `Hid ${id}: it and every idea of its gallery that names it are gone from the gallery for every account now, and stay hidden across fetches and updates. Copies and projects people took stay with them.`
                : `Brought back ${id}: every account sees the ideas that name it again while its gallery lists them.`,
            );
            return 0;
          }
          if (!isLibraryId(id)) throw new Error(`"${id}" is no id of the library: an entry is le_ and 12 characters, a starter st_<name>, an idea of a gallery gi_<gallery>_<name>, a project of a gallery gj_<gallery>_<project>`);
          const idea = GALLERY_IDEA_ID_PATTERN.exec(id);
          if (idea) {
            // An idea of a gallery is hidden as a starter is.
            if (!galleries.known(idea[1]!, idea[2]!)) throw new Error(`this hub has no idea "${id}"`);
            if (sub === 'remove') {
              galleries.hide(idea[1]!, idea[2]!);
              noteTakedown(config, io, now, [{ kind: 'library', subject: id }]);
            } else {
              noteLifting(config, now, [{ kind: 'library', subject: id }]);
              galleries.show(idea[1]!, idea[2]!);
            }
            io.err(sub === 'remove' ? `Hid ${id}: it is gone from the gallery for every account now, and stays hidden across fetches and updates. Copies people took stay with them.` : `Brought back ${id}: every account sees it again while its gallery lists it.`);
            return 0;
          }
          if (sub === 'restore' && (STARTER_ID_PATTERN.test(id) ? library.gallery.get(id) : library.entry(id))) noteLifting(config, now, [{ kind: 'library', subject: id }]);
          const done = sub === 'remove' ? library.remove(id) : library.restore(id);
          if (!done) throw new Error(`there is no ${STARTER_ID_PATTERN.test(id) ? 'starter' : 'entry'} "${id}"`);
          if (sub === 'remove') noteTakedown(config, io, now, [{ kind: 'library', subject: id }]);
          io.err(
            sub === 'remove'
              ? `${STARTER_ID_PATTERN.test(id) ? 'Hid' : 'Removed'} ${id}: it is gone from the library for every account now. Copies people took stay with them.`
              : `Brought back ${id}: every account sees it in the library again.`,
          );
          return 0;
        }
        throw new UsageError('library needs list, remove <id> or restore <id>');
      }
      case 'mirror': {
        // The hub's totals of a tile's libraries against its bounds, and taking a file down. (Not
        // `library`, which is the library of tiles people offered.)
        const [sub = 'list', target, ...more] = rest;
        const dir = path.join(config.dataDir, 'tile-libraries');
        if (sub === 'list') {
          if (target !== undefined) throw new UsageError('mirror list takes no arguments');
          if (config.tileLibraries === 'direct') io.err('TILE_LIBRARIES=direct: this hub keeps and serves no files of code hosts; what is listed was kept while TILE_LIBRARIES was hub.');
          const report = libraryReport(db, now());
          const of = (n: number, bound: number) => `${n} of ${bound} (${Math.round((n / bound) * 100)}%)`;
          const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
          const ofBytes = (n: number, bound: number) => `${mb(n)} of ${mb(bound)} (${Math.round((n / bound) * 100)}%)`;
          const { bounds } = report;
          io.out(`Kept: ${of(report.kept.files, bounds.hubFiles)} files, ${ofBytes(report.kept.bytes, bounds.hubBytes)}.`);
          io.out(`Fetched today (UTC): ${of(report.today.fetches, bounds.hubDayFetches)} fetches, ${ofBytes(report.today.bytes, bounds.hubDayBytes)}.`);
          io.out(`The last ${Math.round(HUB_RESERVE * 100)}% of each is open only to accounts below ${Math.round(SMALL_ACCOUNT * 1000) / 10}% of their own bound.`);
          // What an account's previews keep, beside what its tiles keep.
          io.out(`Holding the most (own tiles: bound ${bounds.accountFiles} files, ${mb(bounds.accountBytes)}; previews: bound ${bounds.previewFiles} files, ${mb(bounds.previewBytes)}):`);
          if (report.holders.length === 0) io.out('  nobody');
          for (const h of report.holders) {
            const marks = [h.cut ? "its tiles' names reach more than their bound" : '', h.preview.cut ? "its previews' names reach more than their bound" : ''].filter(Boolean);
            io.out(`  ${handleOf(db, h.user)}  ${h.files} files, ${mb(h.bytes)}; previews ${h.preview.files} files, ${mb(h.preview.bytes)}${marks.length ? `  [${marks.join('; ')}]` : ''}`);
          }
          io.out(`Fetched the most today (own tiles: bound ${bounds.dayFetches} fetches, ${mb(bounds.dayBytes)}; previews: bound ${bounds.previewDayFetches} fetches, ${mb(bounds.previewDayBytes)}):`);
          if (report.fetchers.length === 0) io.out('  nobody');
          for (const f of report.fetchers) io.out(`  ${handleOf(db, f.user)}  ${f.fetches} fetches, ${mb(f.bytes)}; previews ${f.shownFetches} fetches, ${mb(f.shownBytes)}`);
          io.out(report.blocked.length === 0 ? 'Blocked: nothing.' : `Blocked (${report.blocked.length}):`);
          for (const blocked of report.blocked) io.out(`  ${blocked}`);
          return 0;
        }
        if (sub === 'block' || sub === 'unblock') {
          if (!target || more.length > 0) throw new UsageError(`mirror ${sub} takes one path: /npm/..., /gh/... or /ajax/libs/...`);
          if (sub === 'block') {
            const done = blockLibraryFile(db, dir, target, now());
            noteTakedown(config, io, now, [target, ...done.also].map((p) => ({ kind: 'mirror', subject: p, sha: mirrorSha(db, p) })));
            io.err(
              `Blocked ${target}${done.was === 'kept' ? (done.bytesRemoved ? ': its bytes are removed' : ': its bytes stay, another kept path has the same') : done.was === 'blocked' ? ': it was blocked already' : ''}. The hub answers 404 for it and fetches it no more; a tile that names it says so on its board.`,
            );
            // The same bytes under other paths are blocked with it.
            if (done.also.length > 0) io.err(`Blocked with it, for having the same bytes: ${done.also.join(', ')}.`);
            if (done.was === 'kept') io.err('The hub keeps these bytes under no other path either: a path fetched later with them is blocked too.');
          } else {
            noteLifting(config, now, mirrorUnblocks(db, target).map((p) => ({ kind: 'mirror', subject: p })));
            const lifted = unblockLibraryFile(db, target);
            if (lifted.length === 0) throw new Error(`"${target}" is not blocked`);
            io.err(`Unblocked ${lifted.join(', ')}: fetched again for whoever names ${lifted.length === 1 ? 'it' : 'them'}.`);
          }
          return 0;
        }
        throw new UsageError('mirror needs list, block <path> or unblock <path>');
      }
      case 'galleries': {
        // What the hub follows, how its last rounds went, and hiding.
        const [sub, id, ...more] = rest;
        const galleries = new GalleryStore(db, config.galleries ?? DEFAULT_GALLERIES, now);
        if (sub === undefined) {
          // The App at the gallery's host, as the hub last heard of it: never its key or a token.
          const account = config.galleryAccount;
          if (!account) io.out("No App at the gallery's host (compose.gallery.yaml): people share a tile with everyone by a download.");
          else {
            const row = db.prepare('SELECT login, checked_at, failure FROM gallery_account WHERE id = 1').get() as { login: string | null; checked_at: string | null; failure: string | null } | undefined;
            const counts = db.prepare('SELECT state, COUNT(*) AS n FROM gallery_proposals GROUP BY state ORDER BY state').all() as { state: string; n: number }[];
            io.out(visibleText(`Proposing tiles to ${account.owner}/${account.repo} through the gallery's GitHub App ${account.appId} (GALLERY_APP_ID): ${row?.login ? `it acts as ${row.login}` : 'the name it acts under is not known yet'}${row?.checked_at ? `, as the host said ${formatTime(row.checked_at)}` : ''}.`));
            const failure = row?.failure ? (JSON.parse(row.failure) as { code: string; status: number | null; detail: string }) : null;
            if (failure) io.out(visibleText(`  It does not work now: ${failure.code}${failure.status ? ` ${failure.status}` : ''}${failure.detail ? `, ${failure.detail}` : ''}.`));
            io.out(`  proposals: ${counts.length ? counts.map((c) => `${c.n} ${c.state}`).join(', ') : 'none'}`);
          }
          if (galleries.settings.length === 0) {
            io.out('This hub follows no gallery (GALLERIES=none): no idea of any gallery is shown, the build\'s included.');
            return 0;
          }
          for (const state of galleries.states()) {
            const where = state.id === 'product' ? `the product's own gallery, ${state.url ?? 'from the build only (PRODUCT_GALLERY_URL is not set)'}` : state.url!;
            io.out(`${state.id}  ${where}${state.hidden ? '  [HIDDEN]' : ''}`);
            io.out(`  ideas: ${state.listed} listed, ${state.failed} failed`);
            if (state.url) {
              io.out(`  asked ${formatTime(state.askedAt)}, last answered ${formatTime(state.answeredAt)}${state.requestedAt ? `, a round asked for ${formatTime(state.requestedAt)}` : ''}`);
              if (state.failure) io.out(visibleText(`  ${state.answeredAt && state.failedAt && state.answeredAt >= state.failedAt ? 'answered partly' : 'failed'} ${formatTime(state.failedAt)}: ${state.failure}`));
            }
          }
          const failed = galleries.refusals();
          if (failed.length > 0) io.out(`\n${failed.length} ${failed.length === 1 ? 'idea was' : 'ideas were'} not taken:`);
          for (const idea of failed) {
            io.out(`  ${idea.id} (${idea.source}${idea.version ? `, v${idea.version}` : ''}), judged ${formatTime(idea.judgedAt)}${idea.besideListed ? '; an earlier version stays listed' : ''}${idea.hidden ? '  [HIDDEN]' : ''}:`);
            for (const p of idea.problems.slice(0, 20)) io.out(visibleText(`    ${problemLine(idea.name, p)}`));
          }
          const failedProjects = galleries.projectRefusals();
          if (failedProjects.length > 0) io.out(`\n${failedProjects.length} ${failedProjects.length === 1 ? 'project was' : 'projects were'} not taken:`);
          for (const project of failedProjects) {
            io.out(`  ${project.id} (${project.source}${project.version ? `, v${project.version}` : ''}), judged ${formatTime(project.judgedAt)}${project.besideListed ? '; an earlier version stays listed' : ''}:`);
            for (const p of project.problems.slice(0, 20)) io.out(visibleText(`    ${problemLine(`projects/${project.name}`, p)}`));
          }
          // Ideas left out for their project: hidden, failed or not in the gallery.
          const leftOut = galleries.all().filter((idea) => idea.leftOut);
          if (leftOut.length > 0) io.out(`\n${leftOut.length} ${leftOut.length === 1 ? 'idea is' : 'ideas are'} left out for their project:`);
          for (const idea of leftOut) io.out(`  ${idea.id} (${idea.source}, v${idea.version}): its project ${idea.leftOut!.project} ${idea.leftOut!.why === 'hidden' ? 'is hidden' : idea.leftOut!.why === 'failed' ? 'failed its check' : 'is not in its gallery'}`);
          return 0;
        }
        if (sub === 'fetch') {
          if (id !== undefined) throw new UsageError('galleries fetch takes no arguments');
          const asked = galleries.request();
          io.err(asked > 0 ? `Asked for a round of ${asked} ${asked === 1 ? 'gallery' : 'galleries'}: the hub fetches within 30 seconds; \`galleries\` shows how it went.` : 'No gallery this hub follows has an address to fetch from: there is nothing to ask for.');
          return 0;
        }
        if (sub === 'hide' || sub === 'show') {
          if (!id || more.length > 0 || !GALLERY_ID_PATTERN.test(id)) throw new UsageError(`galleries ${sub} takes one gallery's id: product, or g and ten hexadecimal digits as \`galleries\` lists it`);
          if (!galleries.setting(id)) throw new Error(`this hub does not follow a gallery "${id}" (GALLERIES)`);
          if (sub === 'hide') {
            galleries.hide(id, '');
            noteTakedown(config, io, now, [{ kind: 'gallery', subject: id }]);
          } else {
            noteLifting(config, now, [{ kind: 'gallery', subject: id }]);
            galleries.show(id, '');
          }
          io.err(sub === 'hide' ? `Hid the gallery ${id}: none of its ideas is shown to anyone now, across fetches and updates.` : `Showed the gallery ${id} again.`);
          return 0;
        }
        throw new UsageError('galleries takes nothing, fetch, hide <gallery> or show <gallery>');
      }
      case 'remove-address': {
        // The page cannot remove an address; the administrator can.
        const handle = singleHandle(rest, 'remove-address');
        if (accounts.removeAddress(accountOf(accounts, handle).id)) io.err(`Removed the e-mail address of "${handle}". It signs in with its handle; a new password comes from reset-password.`);
        else io.err(`"${handle}" has no e-mail address; nothing to remove.`);
        return 0;
      }
      case 'mail-status': {
        // What the hub last wrote, without addresses.
        if (rest.length > 0) throw new UsageError('mail-status takes no arguments');
        if (!config.mail) io.out('Mail is not set up on this hub (MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE).');
        else io.out(`Relay ${config.mail.host}:${config.mail.port} (${config.mail.tls}), as ${config.mail.user}, from ${config.mail.from.address.display}; at most ${config.mail.perHour} mails an hour.`);
        const status = readMailStatus(config.dataDir);
        if (!status) {
          io.out('The hub has not checked the relay or sent a mail since it was started with mail set up.');
          return 0;
        }
        io.out(status.check ? `Last check: ${formatTime(status.check.at)}, ${status.check.ok ? 'ready' : `unreachable (${status.check.result})`}` : 'Last check: none');
        io.out(status.downUntil ? `Mail counts as down until ${formatTime(status.downUntil)}: codes are refused with mail_unavailable.` : 'Mail is up.');
        io.out(status.sends.length ? `The last ${status.sends.length} sends, newest first:` : 'No mail sent yet.');
        for (const send of status.sends) io.out(`  ${formatTime(send.at)}  ${send.kind.padEnd(18)} ref=${send.ref}  try ${send.try}  ${send.ok ? 'sent' : 'failed'}  ${send.result}`);
        return 0;
      }
      case 'mail-test':
        throw new UsageError('mail-test runs on its own: node hub/dist/admin.js mail-test <address>');
      case 'site-host':
        // A host name of a public site's own, kept in DATA_DIR.
        return siteHostCommand(rest, { dataDir: config.dataDir, widgetOrigin: config.widgetOrigin, publicOrigin: config.publicOrigin, idOf: (handle) => accounts.byHandle(handle)?.id ?? null, handleOf: (user) => handleOf(db, user) }, io, now);
      case 'workspaces': {
        // From the database the running hub keeps.
        if (rest.length > 0) throw new UsageError('workspaces takes no arguments');
        const listed = sleepListing(db, now());
        if (listed.length === 0) {
          io.out('No workspace has slept yet (or the server has no sleeping: PROVISIONER_SOCKET, SLEEP_AFTER, the provisioner\'s PROVISION_SLEEP).');
          return 0;
        }
        for (const w of listed) {
          const woke = w.wokeFor ? `woke for ${w.wokeFor} at ${formatTime(w.wokeAt)}` : 'never woken';
          const extra = [w.failed ? `last wake failed (${w.failed})` : null, w.allowed ? null : 'sleeping switched off by its account'].filter(Boolean).join(', ');
          io.out(`${w.handle.padEnd(20)} ${w.state.padEnd(15)} since ${formatTime(w.since)}  ${woke}; ${w.wakesToday} ${w.wakesToday === 1 ? 'wake' : 'wakes'} in the last day${extra ? `; ${extra}` : ''}`);
        }
        return 0;
      }
      case 'sleep':
      case 'wake': {
        // Asked of the running hub, which looks every few seconds; the answer is waited for by
        // runSleepCommand (admin.ts). `sleep --anyway` also for an account that switched sleeping off.
        const { handle, anyway } = sleepArgs(rest, command);
        askSleep(db, accountOf(accounts, handle).id, command === 'wake' ? 'wake' : anyway ? 'sleep-anyway' : 'sleep', now());
        io.err(`Asked the running hub to ${command === 'sleep' ? 'put' : 'wake'} the workspace of ${handle}${command === 'sleep' ? ' to sleep' : ''}.`);
        return 0;
      }
      case 'load':
        // What the running hub wrote last; counts and times, no account.
        if (rest.length > 0) throw new UsageError('load takes no arguments');
        return printLoad(config.dataDir, io.out, now());
      case 'passkeys': {
        // What an account holds, and whether each signs in here now.
        if (rest.length > 1) throw new UsageError('passkeys takes at most one handle');
        const store = new PasskeyStore(db, now);
        const rpId = new URL(config.publicOrigin).hostname;
        const algorithms = (config.passkeys?.algorithms ?? DEFAULT_PASSKEY_ALGORITHMS).map((name) => PASSKEY_ALGORITHMS[name]);
        if (!config.passkeys) io.err('Passkeys are off on this server (PASSKEYS): none of them signs in now.');
        if (rest.length === 0) {
          const summary = store.summary();
          if (summary.length === 0) io.err('No account has a passkey.');
          for (const row of summary) io.out(`${handleOf(db, row.userId)}  ${row.passkeys} ${row.passkeys === 1 ? 'passkey' : 'passkeys'}  last used ${formatTime(row.lastUsedAt)}`);
          for (const group of store.otherAddresses(rpId)) io.out(`made for ${group.rpId}, not ${rpId}: ${group.passkeys} ${group.passkeys === 1 ? 'passkey' : 'passkeys'} of ${group.accounts} ${group.accounts === 1 ? 'account' : 'accounts'}, which no longer sign in`);
          return 0;
        }
        const handle = singleHandle(rest, 'passkeys');
        const own = store.forUser(accountOf(accounts, handle).id);
        if (own.length === 0) {
          io.err(`"${handle}" has no passkey.`);
          return 0;
        }
        const rows = [['ID', 'NAME', 'MADE', 'LAST USED', 'FOR', 'ALGORITHM', 'SYNCED', 'SIGNS IN']];
        for (const passkey of own) {
          const info = passkeyInfo(passkey, rpId, algorithms);
          const state = !config.passkeys ? 'no: passkeys are off' : info.problem === 'address' ? `no: made for ${info.madeFor}` : info.problem === 'algorithm' ? `no: ${info.algorithm} is not in PASSKEY_ALGORITHMS` : 'yes';
          rows.push([info.id, cleanJobMessage(info.name), formatTime(info.createdAt), formatTime(info.lastUsedAt), info.madeFor, info.algorithm, info.synced ? 'yes' : 'no', state]);
        }
        const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => [...(r[i] ?? '')].length)));
        for (const row of rows) io.out(row.map((cell, i) => cell + ' '.repeat(Math.max(0, (widths[i] ?? 0) - [...cell].length))).join('  ').trimEnd());
        return 0;
      }
      case 'suspend':
      case 'unsuspend': {
        // The running hub follows within seconds (its runner's stream
        // looks at the token every few seconds; every request looks at the session).
        const handle = singleHandle(rest, command);
        const user = accountOf(accounts, handle);
        if (command === 'unsuspend') noteLifting(config, now, [{ kind: 'account', subject: user.id }]);
        const changed = accounts.setSuspended(user.id, command === 'suspend');
        if (command === 'suspend') {
          noteTakedown(config, io, now, [{ kind: 'account', subject: user.id }]);
          io.err(
            changed
              ? `Suspended "${handle}": it cannot sign in, its sessions ended, its page, links and sites answer as if they did not exist, its runner is disconnected within seconds, and it gets no mail. Nothing was deleted; unsuspend ${handle} undoes it.`
              : `"${handle}" was suspended already.`,
          );
        } else {
          io.err(changed ? `Lifted the suspension of "${handle}": everything is as it was before.` : `"${handle}" is not suspended.`);
        }
        return 0;
      }
      case 'sign-out-everyone': {
        // The running hub follows within seconds: every request looks at its session or token, and
        // every stream at each keepalive.
        if (rest.length > 0) throw new UsageError('sign-out-everyone takes no arguments');
        const ended = accounts.endAllSessions();
        io.err(
          `Signed everyone out: ended ${ended.sessions} ${ended.sessions === 1 ? 'session' : 'sessions'}, the notifications of ${ended.devices} ${ended.devices === 1 ? 'device' : 'devices'}, ${ended.resets} ${ended.resets === 1 ? 'link' : 'links'} for a new password, the access of ${ended.apps} ${ended.apps === 1 ? 'app' : 'apps'} and the tokens of ${ended.connectors} ${ended.connectors === 1 ? 'connector' : 'connectors'}. Everybody signs in again, allows notifications again, lets their apps in again (Settings, Apps with access) and makes their connectors a new token. The workspaces' tokens stay.`,
        );
        return 0;
      }
      case 'reset-password': {
        const handle = singleHandle(rest, 'reset-password');
        const user = accountOf(accounts, handle);
        if (user.kind === 'page') throw new Error(`"${handle}" is a page account: it has no password, and nobody signs in to it`);
        const code = accounts.createPasswordReset(user.id);
        io.out(`${config.publicOrigin}/reset/${code}`);
        io.err(`One-time link for "${handle}" to set a new password, valid for ${RESET_TTL_MS / 3_600_000} hours. Earlier links stop working.`);
        return 0;
      }
      case 'archive-mac': {
        // This server's MAC of an archive's manifest (its exact bytes on
        // standard input), under a key drawn from the hub's secret for this alone; JSON on standard output.
        if (rest.length > 0) throw new UsageError('archive-mac takes no arguments; the manifest comes on standard input');
        const manifest = readInput(io, MANIFEST_MAX_BYTES);
        io.out(JSON.stringify({ algorithm: ARCHIVE_MAC_ALGORITHM, key: ARCHIVE_MAC_KEY, mac: archiveMac(config.dataDir, manifest) }));
        return 0;
      }
      case 'hold': {
        // hold <handle> --owner <word> [--minutes <n>] [--why export|import]
        //                       hold <handle> --renew --owner <word> ...   only a hold the owner has now
        //                       hold <handle> --release --owner <word>
        //                       hold <handle> --check [--owner <word>]   exit code 3 while another holds it
        let rawHandle = '';
        let release = false;
        let check = false;
        let renew = false;
        let minutes = 10;
        let why = 'export';
        let owner: string | null = null;
        for (let i = 0; i < rest.length; i++) {
          const arg = rest[i]!;
          if (arg === '--release') release = true;
          else if (arg === '--check') check = true;
          else if (arg === '--renew') renew = true;
          else if (arg === '--minutes' && rest[i + 1] !== undefined) minutes = Number(rest[++i]);
          else if (arg === '--why' && rest[i + 1] !== undefined) why = String(rest[++i]);
          else if (arg === '--owner' && rest[i + 1] !== undefined) owner = String(rest[++i]);
          else if (arg.startsWith('-')) throw new UsageError(`hold: unknown option "${arg}"`);
          else if (!rawHandle) rawHandle = arg;
          else throw new UsageError('hold takes one handle');
        }
        if (!rawHandle) throw new UsageError('hold needs a handle');
        const handle = normalizeHandle(rawHandle);
        const user = accounts.byHandle(handle);
        if (check) {
          const hold = user && heldNow(config.dataDir, user.id, now());
          if (hold && hold.owner !== owner) {
            io.err(`the workspace of "${handle}" is not to be touched now: ${holdReason(hold)}`);
            return 3;
          }
          io.out(hold ? `Held by you until ${hold.until}.` : `The workspace of "${handle}" is not held.`);
          return 0;
        }
        if (release) {
          io.out(user && releaseWorkspace(config.dataDir, user.id, owner) ? `Released the workspace of "${handle}".` : `The workspace of "${handle}" was not held${owner ? ' by you' : ''}.`);
          return 0;
        }
        if (!owner) throw new UsageError('hold needs --owner <word>: the script that holds renews and releases it with the same word');
        if (why !== 'export' && why !== 'import') throw new UsageError('--why is export or import');
        if (!Number.isFinite(minutes) || minutes <= 0 || minutes > HOLD_MAX_MS / 60_000) throw new UsageError(`--minutes is more than 0 and at most ${HOLD_MAX_MS / 60_000}`);
        if (!user) throw new Error(`there is no account "${handle}"`);
        // A job of the provisioner under way for it (a create, a start, a removal) ends first.
        const open = heldNow(config.dataDir, user.id, now())
          ? undefined
          : (db.prepare("SELECT type, state FROM workspace_jobs WHERE handle = ? AND state IN ('sent', 'accepted', 'held')").get(handle) as { type: string; state: string } | undefined);
        if (open) throw new Error(`a ${open.type} of the provisioner is under way for "${handle}" (${open.state}); try again when it has ended`);
        const taken = holdWorkspace(config.dataDir, user.id, why, minutes * 60_000, owner, now(), { renew });
        if (!taken.ok) {
          io.err(taken.hold ? `the workspace of "${handle}" is held already: ${holdReason(taken.hold)}` : `the workspace of "${handle}" is not held by you any more (released, or ended); not renewed`);
          return 3;
        }
        io.out(`Held the workspace of "${handle}" until ${taken.hold.until}: the hub neither starts nor stops it, gives the provisioner no job for it, and the scripts that would change it refuse.`);
        return 0;
      }
      default:
        throw new UsageError(`unknown command "${command}"`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\n\n${ADMIN_USAGE}`);
      return 2;
    }
    io.err(`Failed: ${(error as Error).message}`);
    return 1;
  } finally {
    db.close();
  }
}

/**
 * Runs any command and gives its exit code. Some talk to the mail relay, wait for the running hub's answer or
 * read the accounts' files; the rest is done at once (runAdmin).
 */
export async function runCommand(args: readonly string[], config: HubConfig, io: AdminIo, now: () => number = Date.now): Promise<number> {
  const rest = args.slice(1);
  switch (args[0]) {
    case 'mail-test':
      return runMailTest(rest, config, io, { now });
    case 'remove-passkeys':
      return runRemovePasskeys(rest, config, io, { now });
    case 'sleep':
    case 'wake':
      return runSleepCommand(args, config, io, { now });
    case 'end-handover':
      return runEndHandover(rest, config, io, now);
    case 'gc-snapshots':
      return runGcSnapshotsCommand(rest, config, io);
    case 'delete-account':
      return runDeleteAccount(rest, config, io, { now });
    case 'servers':
      return runServersCommand(rest, config, io);
    case 'busy':
    case 'agents':
    case 'export-account':
    case 'archive-target':
    case 'import-account':
      return runFileCommand(args, config, io, now);
    default:
      return runAdmin(args, config, io, now);
  }
}

/** Runs a command that reads or writes the accounts' files (account-files.ts): what is in use and what the agents reported (busy.ts), or one on an account's archive (workspace-archive.ts). */
async function runFileCommand(args: readonly string[], config: HubConfig, io: AdminIo, now: () => number = Date.now): Promise<number> {
  const [command, ...rest] = args;
  let db;
  try {
    db = openHubDb(config.dataDir);
  } catch (error) {
    io.err(`Cannot open the account database in ${config.dataDir}: ${(error as Error).message}`);
    return 1;
  }
  const accounts = new AccountStore(db, now);
  const files = new AccountFiles(config.dataDir, { limitBytes: config.dataLimitBytes, now });
  try {
    switch (command) {
      case 'busy': {
        // For scripts/update-workspaces: from the database, the accounts' files and what the running hub
        // wrote of what is in progress in its memory.
        const records = new AccountRecords(files);
        if (rest.length > 0) {
          const { id } = accountOf(accounts, singleHandle(rest, command));
          const reasons = (await busyNow(records, config.dataDir, now(), id))(id);
          for (const reason of reasons) io.out(reason);
          return reasons.length > 0 ? 3 : 0;
        }
        const busy = await busyNow(records, config.dataDir, now());
        for (const user of accounts.users()) {
          const reasons = busy(user.id);
          if (reasons.length > 0) io.out(`${user.handle}: ${reasons.join('; ')}`);
        }
        return 0;
      }
      case 'agents': {
        const { id } = accountOf(accounts, singleHandle(rest, command));
        for (const line of agentLines(await new AccountRecords(files).of(id), now)) io.out(line);
        return 0;
      }
      case 'export-account': {
        // The account's rows as hub.json on standard output; a line
        // of JSON with its counts on standard error. Tokens only with --with-tokens (an encrypted
        // archive), the agents' sessions and a sign-in's end only with --with-logins.
        const flags = new Set(rest.filter((a) => a.startsWith('-')));
        for (const flag of flags) if (flag !== '--with-tokens' && flag !== '--with-logins') throw new UsageError(`export-account: unknown option "${flag}"`);
        const handle = singleHandle(rest.filter((a) => !a.startsWith('-')), 'export-account');
        const { archive: rows, checked: archive } = await exportAccountArchive(db, files, config.dataDir, accountOf(accounts, handle).id, { withTokens: flags.has('--with-tokens'), withLogins: flags.has('--with-logins'), now });
        io.out(JSON.stringify(rows));
        io.err(
          JSON.stringify({
            summary: {
              handle,
              accountCreatedAt: archive.account.createdAt,
              server: archive.server,
              exportedAt: archive.exportedAt,
              counts: archiveCounts(archive),
              secrets: archive.secrets.names.map((n) => n.name),
              loginsEnded: loginsEnded(archive, now()),
              kept: keptOnServer(db, await new AccountRecords(files).of(archive.account.id)),
            },
          }),
        );
        return 0;
      }
      case 'archive-target': {
        // What an account here is, as JSON, for scripts/export-workspace and
        // scripts/import-workspace to show and judge.
        const handle = singleHandle(rest, 'archive-target');
        const target = await archiveTarget(db, files, config.dataDir, accountOf(accounts, handle).id);
        io.out(JSON.stringify({ ...target, hubJsonMaxBytes: hubJsonMaxBytes(target.dataLimitBytes) }));
        return 0;
      }
      case 'import-account': {
        // hub.json from standard input, checked as hostile, for
        // one account. With --framed the input is the manifest's exact bytes and this server's MAC of
        // them (when the archive has one) before hub.json, so that the hub itself judges a restore;
        // --opened-encrypted says that the script opened an encrypted archive. --check-only makes
        // every check of the import and changes nothing; both print what the import does (JSON).
        let rawHandle = '';
        let replace = false;
        let checkOnly = false;
        let framed = false;
        let openedEncrypted = false;
        let keepSince: string | null = null;
        for (let i = 0; i < rest.length; i++) {
          const arg = rest[i]!;
          if (arg === '--replace') replace = true;
          else if (arg === '--check-only') checkOnly = true;
          else if (arg === '--framed') framed = true;
          else if (arg === '--opened-encrypted') openedEncrypted = true;
          else if (arg === '--keep-since' && rest[i + 1] !== undefined) {
            keepSince = String(rest[++i]);
            if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(keepSince)) throw new UsageError('--keep-since is a time such as 2026-12-03T10:00:00.000Z');
          } else if (arg.startsWith('-')) throw new UsageError(`import-account: unknown option "${arg}"`);
          else if (!rawHandle) rawHandle = arg;
          else throw new UsageError('import-account takes one handle, and --replace, --check-only, --framed, --opened-encrypted, --keep-since <time>');
        }
        if (!rawHandle) throw new UsageError('import-account needs a handle');
        const handle = normalizeHandle(rawHandle);
        const limit = hubJsonMaxBytes(config.dataLimitBytes);
        const input = readInput(io, limit + MANIFEST_MAX_BYTES + 256);
        const { manifest, mac, hubJson } = framed ? unframe(input) : { manifest: null, mac: null, hubJson: input };
        if (hubJson.length > limit) throw new Error(`hub.json has ${hubJson.length} bytes; this server reads at most ${limit} (twice the data limit and 256 MB for the chat, within what one text can hold)`);
        let parsed: unknown;
        try {
          parsed = JSON.parse(hubJson.toString('utf8'));
        } catch {
          throw new Error('hub.json is not JSON');
        }
        const evidence = { manifest, mac, hubJson: framed ? hubJson : null, openedEncrypted };
        if (checkOnly) {
          io.out(JSON.stringify((await planAccountImport(db, files, config.dataDir, accountOf(accounts, handle).id, parsed, { replace, evidence })).plan));
          return 0;
        }
        const result = await importAccountArchive(db, files, config.dataDir, accountOf(accounts, handle).id, parsed, { replace, keepSince, now, evidence });
        io.out(JSON.stringify({ ...result.plan, keptNewer: result.keptNewer }));
        return 0;
      }
      default:
        throw new UsageError(`unknown command "${command}"`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\n\n${ADMIN_USAGE}`);
      return 2;
    }
    io.err(`Failed: ${(error as Error).message}`);
    return 1;
  } finally {
    await files.close();
    db.close();
  }
}

/** A table of jobs (`jobs`), each with its message below it: for the administrators only. */
function printJobs(io: AdminIo, title: string, jobs: readonly JobRow[], none: string): void {
  io.out(`${title}:`);
  if (jobs.length === 0) {
    io.out(`  ${none}`);
    return;
  }
  const state = (job: JobRow): string => {
    if (job.state === 'done' && job.type === 'create') return job.ready_at ? 'done, ready' : 'done, waiting for its runner';
    if (job.state === 'queued' && job.held_until) return `queued until ${formatTime(job.held_until)}`;
    if (job.state === 'held') return `held until ${job.held_until ? formatTime(job.held_until) : 'released'}`;
    return job.state;
  };
  const rows = [['ID', 'TYPE', 'HANDLE', 'STATE', 'STEP', 'CODE', 'FAILED', 'SINCE', 'MACHINE']];
  for (const job of jobs) rows.push([job.id, job.type, job.handle, state(job), job.step ?? '-', job.code ?? '-', String(job.attempts), formatTime(job.updated_at), job.machine ?? '-']);
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  const line = (row: string[]) => `  ${row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ')}`.trimEnd();
  io.out(line(rows[0]!));
  jobs.forEach((job, i) => {
    io.out(line(rows[i + 1]!));
    // What the provisioner wrote, made safe for a terminal again.
    const message = job.message ? cleanJobMessage(job.message) : '';
    if (message) io.out(`      ${message}`);
  });
}

/**
 * Why a handle cannot be had, for the admin CLI: where only a provisioner's report lists a workspace
 * of that name, which machine, when it reported, and the flag that takes it.
 */
function takenMessage(accounts: AccountStore, handle: string, problem: HandleProblem): string {
  const listed = problem === 'taken' ? accounts.listedOnly(handle) : null;
  if (!listed) return handleProblemMessage(handle, problem);
  return `the handle "${handle}" is taken: the provisioner of the machine "${listed.machine}" lists a workspace of that name (its last report ${formatTime(listed.reportedAt)}). If that workspace is this person's (the hub's data was restored from a backup older than it), give --take-listed; if the machine is gone for good, forget its report with forget-inventory ${listed.machine}`;
}

function provisionerLine(row: ProvisionerRow): string {
  let report = '';
  try {
    const inventory = row.inventory ? (JSON.parse(row.inventory) as { capacity?: { workspaces?: unknown; maxWorkspaces?: unknown; memoryCommitted?: unknown; memoryBudget?: unknown } }) : null;
    const capacity = inventory?.capacity;
    if (capacity) report = `: ${String(capacity.workspaces)} of ${String(capacity.maxWorkspaces)} workspaces, memory ${String(capacity.memoryCommitted)} of ${String(capacity.memoryBudget)}`;
  } catch {
    // A damaged record: only the times.
  }
  return `Provisioner ${row.machine}: token made ${formatTime(row.created_at)}, last inventory ${formatTime(row.reported_at)}${report}`;
}

/**
 * Notes a takedown in the record outside the database (takedowns.ts), once it is made. A failure is
 * said and not fatal: the takedown is in force, and the hub's next start notes what the database has
 * taken down.
 */
function noteTakedown(config: HubConfig, io: AdminIo, now: () => number, subjects: readonly Omit<Takedown, 'down' | 'at'>[]): void {
  const at = new Date(now()).toISOString();
  try {
    noteTakedowns(config.dataDir, subjects.map((s) => ({ ...s, down: true, at })));
  } catch (error) {
    io.err(`Could not note it in ${config.dataDir}/${TAKEDOWNS_FILE} (${(error as Error).message}); the hub notes it at its next start, and a backup restored before then brings it back.`);
  }
}

/**
 * Notes the lifting of a takedown, before it is made: when that fails, it is not made, since the
 * hub's start would take it down again after a restore.
 */
function noteLifting(config: HubConfig, now: () => number, subjects: readonly Omit<Takedown, 'down' | 'at'>[]): void {
  const at = new Date(now()).toISOString();
  try {
    noteTakedowns(config.dataDir, subjects.map((s) => ({ ...s, down: false, at })));
  } catch (error) {
    throw new Error(`could not note it in ${config.dataDir}/${TAKEDOWNS_FILE} (${(error as Error).message}), so nothing was lifted. ${TAKEDOWNS_REMEDY} Then lift it again.`);
  }
}

function singleHandle(rest: readonly string[], command: string): string {
  if (rest.length !== 1 || !rest[0]) throw new UsageError(`${command} needs exactly one handle`);
  return normalizeHandle(rest[0]);
}

/** The account with this handle; an error that says so when there is none. */
function accountOf(accounts: AccountStore, handle: string): UserRecord {
  const user = accounts.byHandle(handle);
  if (!user) throw new Error(`there is no user "${handle}"`);
  return user;
}

/**
 * `end-handover <handle>`: ends an account's hand-over mark, as the
 * hub ends it when its workspace holds the board. The views stay as they are, so the board is the one
 * the hub held until the workspace's next upload, which is then taken as it is. Every file of that
 * board is kept for the person for 30 days (`by: administrator`), so that nothing of it is lost when the
 * workspace's board takes its place. Works while the hub runs, and while it is stopped.
 */
export async function runEndHandover(args: readonly string[], config: HubConfig, io: AdminIo, now: () => number = Date.now): Promise<number> {
  if (args.length !== 1 || !args[0]) {
    io.err(`end-handover needs exactly one handle\n\n${ADMIN_USAGE}`);
    return 2;
  }
  const handle = normalizeHandle(args[0]);
  let db;
  try {
    db = openHubDb(config.dataDir);
  } catch (error) {
    io.err(`Cannot open the account database in ${config.dataDir}: ${(error as Error).message}`);
    return 1;
  }
  try {
    const accounts = new AccountStore(db, now);
    const user = accounts.byHandle(handle)?.id;
    if (user === undefined) {
      io.err(`Error: there is no user "${handle}"`);
      return 1;
    }
    const mark = accounts.boardHandover(user);
    if (mark === null) {
      io.err(`"${handle}" has no board that waits for its workspace; nothing to end.`);
      return 0;
    }
    const files = await heldBoard(config.dataDir, user);
    if (!accounts.boardHandedOver(user, mark)) {
      io.err(`The hand-over of "${handle}" ended meanwhile; nothing to end.`);
      return 0;
    }
    io.err(`Ended the hand-over of "${handle}": its workspace's next upload is taken as it is, and its board takes the place of the one the hub held.`);
    if (files.length === 0) {
      io.err('The hub held no board for it, so nothing is kept.');
      return 0;
    }
    try {
      const left = await new HandoverState(config.dataDir, now).keepLeft(user, { id: mark, by: 'administrator', files });
      io.err(`The board the hub held (${files.length} files) is kept for "${handle}" until ${formatTime(left.until)}: Settings, Workspace downloads it.`);
      return 0;
    } catch (error) {
      io.err(`Error: the board the hub held could not be kept for "${handle}" (${(error as Error).message}); its files stay in the hub's views until the workspace's next upload.`);
      return 1;
    }
  } finally {
    db.close();
  }
}

/**
 * The files of the board the hub holds for `user`: its published view, the draft's when there is none.
 * Read from the view's folder as it is, without the store's recovery, which would touch what a running
 * hub may be writing that moment.
 */
async function heldBoard(dataDir: string, user: string): Promise<LeftFile[]> {
  for (const view of ['published', 'draft'] as const) {
    const root = await realRoot(path.join(dataDir, 'users', user, 'snapshots', view));
    if (!root || !(await readInside(root, '.snapshot.json')).ok) continue;
    const entries = await fs.promises.readdir(path.join(root, 'widgets'), { withFileTypes: true }).catch(() => []);
    const names = entries.filter((e) => e.isDirectory() && WIDGET_NAME_PATTERN.test(e.name)).map((e) => e.name).sort();
    const files: LeftFile[] = [];
    for (const rel of ['board.json', 'theme.json', ...names.flatMap((name) => [`widgets/${name}/index.html`, `widgets/${name}/widget.json`])]) {
      const file = await readInside(root, rel);
      if (file.ok) files.push({ path: rel, reason: 'the hand-over was ended by the person who runs this server', text: file.text });
    }
    return files;
  }
  return [];
}

/** `sleep <handle> [--anyway]` and `wake <handle>`. */
function sleepArgs(rest: readonly string[], command: string): { handle: string; anyway: boolean } {
  const anyway = command === 'sleep' && rest.includes('--anyway');
  return { handle: singleHandle(anyway ? rest.filter((arg) => arg !== '--anyway') : rest, command), anyway };
}

/**
 * `sleep <handle>` and `wake <handle>`: asked of the running hub (runAdmin
 * writes the request), then waited for, at most `waitMs`, by looking at what the hub answered.
 * Exit code 0 when it is done, 3 when the hub refused (it says why), 1 when no answer came in time.
 */
export async function runSleepCommand(args: readonly string[], config: HubConfig, io: AdminIo, options: { waitMs?: number; pollMs?: number; now?: () => number } = {}): Promise<number> {
  const asked = runAdmin(args, config, io, options.now);
  if (asked !== 0) return asked;
  const { handle } = sleepArgs(args.slice(1), args[0] ?? '');
  const deadline = Date.now() + (options.waitMs ?? 90_000);
  for (;;) {
    const db = openHubDb(config.dataDir);
    let found: ReturnType<typeof askedAnswer>;
    try {
      found = askedAnswer(db, idOf(db, handle));
    } finally {
      db.close();
    }
    if (found.answer) {
      // It may carry what a runner said; made safe for a terminal again, as a job's message.
      io.out(cleanJobMessage(found.answer));
      return found.answer === 'asleep' || found.answer === 'awake' ? 0 : 3;
    }
    if (Date.now() > deadline) {
      io.out(`No answer from the hub within ${Math.round((options.waitMs ?? 90_000) / 1000)} seconds; the workspace is ${found.state ?? 'awake'} now. Is the hub running? hub admin workspaces shows the state.`);
      return 1;
    }
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 1000));
  }
}

/**
 * `mail-test <address>`: one test mail through the relay of the
 * settings, straight from this process, and the relay's answer. The administrator typed the address,
 * so the relay's whole answer is printed, also on a failure.
 */
export async function runMailTest(args: readonly string[], config: HubConfig, io: AdminIo, options: { ca?: string | Buffer | (string | Buffer)[]; now?: () => number } = {}): Promise<number> {
  if (args.length !== 1) {
    io.err(`mail-test needs exactly one address\n\n${ADMIN_USAGE}`);
    return 2;
  }
  const address = parseAddress(args[0]);
  if (!address) {
    io.err(`"${args[0]}" is not an e-mail address`);
    return 2;
  }
  const mail = config.mail;
  if (!mail) {
    io.err('Mail is not set up on this hub: MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE must all be set (compose.mail.yaml).');
    return 1;
  }
  const text = adminMail('test', { app: config.appName });
  const message = buildMessage({
    from: { name: mail.from.name, address: mail.from.address.display },
    to: address.display,
    subject: text.subject,
    text: text.text,
    date: new Date((options.now ?? Date.now)()),
    id: randomBytes(12).toString('base64url'),
  });
  io.err(`Sending a test mail through ${mail.host}:${mail.port} (${mail.tls}) as ${mail.user}, from ${mail.from.address.display}…`);
  try {
    const reply = await sendMessage(smtpSettings(mail, config.publicOrigin, { ca: options.ca }), { from: mail.from.address.display, to: address.display }, message);
    io.out(`Sent. The relay answered: ${reply.lines.join(' | ')}`);
    return 0;
  } catch (error) {
    if (error instanceof SmtpError) {
      io.out(`Not sent: the ${error.stage} step failed. ${error.reply ? `The relay answered: ${error.reply.lines.join(' | ')}` : `Reason: ${error.reason}`}`);
    } else {
      io.out(`Not sent: ${(error as Error).message}`);
    }
    return 1;
  }
}

/** One line of standard input (the handle typed again), at most 200 characters; empty at its end. */
function readLine(io: AdminIo): string {
  if (io.in) return (io.in().split('\n')[0] ?? '').trim();
  const bytes: number[] = [];
  const one = Buffer.alloc(1);
  while (bytes.length < 200) {
    let n: number;
    try {
      n = fs.readSync(0, one, 0, 1, null);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EAGAIN') {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        continue;
      }
      if (code === 'EOF') break;
      throw error;
    }
    if (n === 0 || one[0] === 0x0a) break;
    bytes.push(one[0]!);
  }
  return Buffer.from(bytes).toString('utf8').trim();
}

/**
 * `delete-account <handle> [--with-page-accounts]`: asks for the handle again, marks the account as
 * being deleted as the page does, without the password, and waits for the running hub to carry out
 * the deletion's steps. Without a hub they are done at the hub's next start.
 */
export async function runDeleteAccount(args: readonly string[], config: HubConfig, io: AdminIo, options: { waitMs?: number; pollMs?: number; now?: () => number } = {}): Promise<number> {
  const withPages = args.includes('--with-page-accounts');
  const rest = args.filter((a) => a !== '--with-page-accounts');
  if (rest.length !== 1 || rest[0]!.startsWith('-')) {
    io.err(`delete-account needs a handle, and optionally --with-page-accounts\n\n${ADMIN_USAGE}`);
    return 2;
  }
  const handle = normalizeHandle(rest[0]!);
  let db;
  try {
    db = openHubDb(config.dataDir);
  } catch (error) {
    io.err(`Cannot open the account database in ${config.dataDir}: ${(error as Error).message}`);
    return 1;
  }
  let going: string[];
  // The persons among them whose workspace the server made: it keeps its place until it is removed.
  let workspaces: string[] = [];
  try {
    const accounts = new AccountStore(db, options.now, retiredHandleKey(loadOrCreateSecret(config.dataDir)));
    // The same refusals, in the same words, as the administrators' page (Settings, Accounts).
    const check = adminDeletionCheck(accounts, config.admins, handle);
    if (!check.ok) {
      io.err(check.message);
      return 1;
    }
    const { user, pageAccounts: last } = check;
    if (last.length > 0 && !withPages) {
      io.err(lastManagerWords(handle, last));
      return 1;
    }
    const what = last.length > 0 ? `the account "${handle}" and its page accounts ${last.join(', ')}` : `the ${user.kind === 'page' ? 'page account' : 'account'} "${handle}"`;
    io.err(`This deletes ${what} and everything in them, for good. Type the handle again to go on:`);
    const typed = normalizeHandle(readLine(io));
    if (typed !== handle) {
      io.err(HANDLE_MISMATCH_WORDS);
      return 1;
    }
    // The page accounts that were shown, so that a change meanwhile refuses.
    const result = accounts.beginDeletion(user.id, { by: 'admin', pageAccounts: last });
    if (!result.ok) {
      io.err(result.reason === 'last_manager' ? pageAccountsChangedWords(result.pageAccounts) : `Failed: ${result.reason}`);
      return 1;
    }
    const marks = accounts.deletions().filter((mark) => result.accounts.includes(mark.user));
    going = result.accounts.map((id) => marks.find((mark) => mark.user === id)!.handle);
    workspaces = marks.filter((mark) => mark.kind === 'person' && mark.workspace === 'provisioned').map((mark) => mark.handle);
    try {
      syncRetiredHandles(config.dataDir, accounts);
    } catch (error) {
      // The running hub writes the copy again at its next deletion and at its start.
      io.err(`Could not write ${config.dataDir}/retired-handles (${(error as Error).message}); the hub writes it at its next start.`);
    }
  } finally {
    db.close();
  }
  // The account's place is free at once; a workspace the server made keeps its place in MAX_WORKSPACES
  // until it is removed, so the line says so apart.
  const marked = `Marked ${going.map((a) => `"${a}"`).join(', ')} as being deleted: nobody signs in to it any more, and its place in MAX_ACCOUNTS is free`;
  io.out(workspaces.length === 0 ? `${marked}.` : `${marked}; a workspace the server made for ${workspaces.map((a) => `"${a}"`).join(', ')} keeps its place in MAX_WORKSPACES until it is removed.`);
  // The deletion's steps are the running hub's: it finds the mark within seconds.
  const deadline = Date.now() + (options.waitMs ?? 60_000);
  const memory = DELETION_STEPS.indexOf('memory');
  for (;;) {
    const check = openHubDb(config.dataDir);
    let open: string[];
    try {
      const rows = check.prepare('SELECT handle, step FROM account_deletions').all() as { handle: string; step: string }[];
      open = rows.filter((r) => going.includes(r.handle) && DELETION_STEPS.indexOf(r.step as (typeof DELETION_STEPS)[number]) < memory).map((r) => r.handle);
    } finally {
      check.close();
    }
    if (open.length === 0) {
      io.out(`Deleted ${going.map((a) => `"${a}"`).join(', ')}. A workspace the server made is removed by the provisioner, or waits for you in the administrators' list (Settings, Accounts).`);
      return 0;
    }
    if (Date.now() > deadline) {
      io.out(`The hub has not finished deleting ${open.map((a) => `"${a}"`).join(', ')} yet. Is it running? It goes on by itself, also at its next start; users shows it as [being deleted] until then.`);
      return 0;
    }
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 1000));
  }
}

/** An archive's manifest is at most this (scripts/archive-tool.py, MANIFEST_MAX). */
const MANIFEST_MAX_BYTES = 1024 * 1024;

/** Standard input as bytes, refused beyond `max` before more is kept. */
function readInput(io: AdminIo, max: number): Buffer {
  if (io.inBytes) return io.inBytes(max);
  if (io.in) {
    const text = Buffer.from(io.in(), 'utf8');
    if (text.length > max) throw new Error(`standard input has more than ${max} bytes`);
    return text;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const buffer = Buffer.alloc(1 << 20);
  for (;;) {
    let n: number;
    try {
      n = fs.readSync(0, buffer, 0, buffer.length, null);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EAGAIN') continue;
      if ((error as NodeJS.ErrnoException).code === 'EOF') break;
      throw error;
    }
    if (n === 0) break;
    total += n;
    if (total > max) throw new Error(`standard input has more than ${max} bytes`);
    chunks.push(Buffer.from(buffer.subarray(0, n)));
  }
  return Buffer.concat(chunks, total);
}

/**
 * `import-account --framed`: "board-archive-import 1\n", "mac <64 hex>\n" or "mac none\n",
 * "manifest <bytes>\n", the manifest's exact bytes, "\n", then hub.json.
 */
function unframe(input: Buffer): { manifest: Buffer; mac: string | null; hubJson: Buffer } {
  const line = (from: number): [string, number] => {
    const end = input.indexOf(10, from);
    if (end < 0 || end - from > 200) throw new Error('the framed input is not what scripts/import-workspace sends');
    return [input.subarray(from, end).toString('latin1'), end + 1];
  };
  let at = 0;
  let text: string;
  [text, at] = line(at);
  if (text !== 'board-archive-import 1') throw new Error('the framed input is not what scripts/import-workspace sends');
  [text, at] = line(at);
  const mac = /^mac ([0-9a-f]{64})$/.exec(text)?.[1] ?? (text === 'mac none' ? null : undefined);
  if (mac === undefined) throw new Error('the framed input names no MAC');
  [text, at] = line(at);
  const size = /^manifest (\d{1,8})$/.exec(text);
  if (!size || Number(size[1]) > MANIFEST_MAX_BYTES || at + Number(size[1]) + 1 > input.length) throw new Error('the framed input holds no manifest');
  const manifest = input.subarray(at, at + Number(size[1]));
  at += Number(size[1]);
  if (input[at] !== 10) throw new Error('the framed input is not what scripts/import-workspace sends');
  return { manifest, mac, hubJson: input.subarray(at + 1) };
}

/**
 * `gc-snapshots`: the collector of the snapshot store, once, from this process. It removes only names in
 * the store that no view links (a link count of 1) and leftovers older than 10 minutes, so it is
 * safe beside the running hub, whose uploads may link the same files at that moment.
 */
export async function runGcSnapshotsCommand(args: readonly string[], config: HubConfig, io: AdminIo): Promise<number> {
  if (args.length !== 0) {
    io.err(`gc-snapshots takes no arguments\n\n${ADMIN_USAGE}`);
    return 2;
  }
  try {
    const store = new SnapshotStore(config.dataDir, { log: (line) => io.err(line) });
    const result = await store.collect();
    io.out(
      `store: ${result.kept} files kept; removed ${result.removed} that no board uses (${result.removedBytes} bytes) and ${result.leftovers} leftovers of interrupted uploads`,
    );
    io.out(result.cannotShare === null ? 'sharing: on' : `sharing: off (${result.cannotShare}): every board keeps its own copies on this disk`);
    return 0;
  } catch (error) {
    io.err(`gc-snapshots failed: ${(error as Error).message}`);
    return 1;
  }
}

/**
 * `servers`: the other Tilee servers, in the file the running hub works with, which follows within a
 * minute. A new key counts from the hub's next start.
 */
export async function runServersCommand(args: readonly string[], config: HubConfig, io: AdminIo): Promise<number> {
  const [command = 'list', named, ...more] = args;
  const takesServer = ['trust', 'block', 'unblock'].includes(command);
  const server = parseServerName(named ?? '');
  if (more.length > 0 || !(takesServer ? server : named === undefined && ['list', 'new-key'].includes(command))) {
    io.err(`servers takes list, trust <server>, block <server>, unblock <server> or new-key\n\n${ADMIN_USAGE}`);
    return 2;
  }
  if (!config.servers) {
    io.err('This server shares nothing with other ones: SERVERS is off.');
    return 1;
  }
  try {
    const servers = native.Servers.open(config.dataDir, serverName(config), config.ownBuild ?? null);
    switch (command) {
      case 'list': {
        const known = await servers.known();
        io.err(`This server is ${serverName(config)}, its key ${await servers.keyId()}.${known.length === 0 ? ' It knows no other one yet.' : ''}`);
        for (const one of known) {
          const state = one.blockedAt !== null ? 'shut out' : one.doubted !== null ? `IN DOUBT: it shows the key ${one.doubted}` : (one.standing ?? 'unknown');
          io.out(`${one.server.padEnd(30)} ${state}  ${one.shares} ${one.shares === 1 ? 'share' : 'shares'}  key ${one.key ?? 'unknown'}  met ${formatTime(one.metAt === null ? null : new Date(one.metAt).toISOString())}`);
        }
        return 0;
      }
      case 'trust':
        if (await servers.trust(server!)) io.err(`The key that ${server} shows now is its key from here on.`);
        else throw new Error(`${server} shows no other key than the one it had`);
        return 0;
      case 'block':
        await servers.block(server!);
        io.err(`${server} is shut out: every share with it ended, and nothing it says is heard. \`servers unblock ${server}\` lets it in again.`);
        return 0;
      case 'unblock':
        io.err((await servers.unblock(server!)) ? `${server} may take part again. What was shared before stays ended.` : `${server} was not shut out.`);
        return 0;
      default:
        io.out(await servers.renewKey());
        io.err('This is the id of the new key. Restart the hub: it speaks with the old one until then.');
        return 0;
    }
  } catch (error) {
    io.err(`servers ${command} failed: ${(error as Error).message}`);
    return 1;
  }
}

/**
 * `remove-passkeys <handle> [<passkey id>]`: removes every
 * passkey of the account, or one, in the database, which the running hub reads at every sign-in. The
 * person is mailed straight from this process, as `mail-test` sends, when mail is set up and the
 * account has an address; whether that worked is printed, and the removal stands either way.
 */
export async function runRemovePasskeys(args: readonly string[], config: HubConfig, io: AdminIo, options: { ca?: string | Buffer | (string | Buffer)[]; now?: () => number } = {}): Promise<number> {
  const [rawHandle, id, ...extra] = args;
  if (!rawHandle || extra.length > 0 || (id !== undefined && !PASSKEY_ID.test(id))) {
    io.err(`remove-passkeys needs a handle, and optionally one passkey's id (pk_ and 16 characters)\n\n${ADMIN_USAGE}`);
    return 2;
  }
  const handle = normalizeHandle(rawHandle);
  let db;
  try {
    db = openHubDb(config.dataDir);
  } catch (error) {
    io.err(`Cannot open the account database in ${config.dataDir}: ${(error as Error).message}`);
    return 1;
  }
  let address;
  let language;
  let suspended = false;
  let kind: NoticeKind;
  try {
    const accounts = new AccountStore(db, options.now);
    const user = accounts.byHandle(handle);
    if (!user) {
      io.err(`Failed: there is no user "${handle}"`);
      return 1;
    }
    const store = new PasskeyStore(db, options.now);
    if (id !== undefined) {
      if (!store.remove(user.id, id)) {
        io.err(`Failed: "${handle}" has no passkey ${id}`);
        return 1;
      }
      io.out(`Removed the passkey ${id} of "${handle}".`);
      kind = 'passkey-removed';
    } else {
      const removed = store.removeAll(user.id);
      if (removed === 0) {
        io.err(`"${handle}" has no passkey; nothing to remove.`);
        return 0;
      }
      io.out(`Removed ${removed} ${removed === 1 ? 'passkey' : 'passkeys'} of "${handle}". The account signs in with its password.`);
      kind = 'passkeys-removed-admin';
    }
    // Removing passkeys ends no session: the reset link does both.
    io.err(`The account's sessions stay as they are. To end them too, give the person a link from reset-password ${handle}: a new password ends every session and removes every passkey and every sign-in with another service.`);
    // A suspended account gets no mail.
    suspended = accounts.suspended(user.id);
    address = accounts.address(user.id);
    language = accounts.language(user.id) ?? 'en';
  } finally {
    db.close();
  }
  const mail = config.mail;
  if (!mail || !address || suspended) {
    io.err(!mail ? 'Mail is not set up on this hub: tell the person yourself.' : suspended ? `"${handle}" is suspended, and a suspended account gets no mail.` : `"${handle}" has no e-mail address: tell the person yourself.`);
    return 0;
  }
  const text = noticeMail(kind, language, { app: config.appName, origin: config.publicOrigin, handle });
  const message = buildMessage({
    from: { name: mail.from.name, address: mail.from.address.display },
    to: address.display,
    subject: text.subject,
    text: text.text,
    date: new Date((options.now ?? Date.now)()),
    id: randomBytes(12).toString('base64url'),
  });
  try {
    await sendMessage(smtpSettings(mail, config.publicOrigin, { ca: options.ca }), { from: mail.from.address.display, to: address.display }, message);
    io.err(`Told ${maskAddress(address.display)} by mail.`);
  } catch (error) {
    io.err(`The mail to ${maskAddress(address.display)} was not sent (${error instanceof SmtpError ? `the ${error.stage} step failed` : (error as Error).message}): tell the person yourself.`);
  }
  return 0;
}
