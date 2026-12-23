// What the scripts on another machine ask of the hub. On the hub's own machine they run the admin CLI in
// the hub's container; a machine without a hub asks through its provisioner's connection instead
// (scripts/lib.sh, hub_admin), and gets the same words and exit codes from the same commands.
//
// It may use the few commands below, and those only for the workspaces the hub had made there. The hub
// goes by its own record of who made a workspace, never by the machine's inventory: that is the
// machine's word, and with it a machine could ask for the token of anybody's workspace.

import { runAdmin, runSleepCommand } from './admin-commands.ts';
import type { HubConfig } from './config.ts';

/** Each command that is about one workspace, whose handle comes right after it. */
const OF_ONE = new Set(['agents', 'busy', 'hold', 'wake', 'workspace-token', 'revoke-token', 'separate-users']);
/** Each command that, without a handle, lists workspaces, one a line that begins with the handle. */
const LISTS = new Set(['busy', 'workspaces']);

export interface AdminAnswer {
  code: number;
  out: string[];
  err: string[];
}

/** Runs an admin command for a machine; `madeThere` says whether the hub had a workspace made on it. */
export async function adminForMachine(args: readonly string[], config: HubConfig, madeThere: (handle: string) => boolean, now?: () => number): Promise<AdminAnswer> {
  const answer: AdminAnswer = { code: 0, out: [], err: [] };
  const io = { out: (line: string) => void answer.out.push(line), err: (line: string) => void answer.err.push(line) };
  const [command = '', handle] = args;
  if (handle === undefined && LISTS.has(command)) {
    answer.code = runAdmin(args, config, io, now);
    answer.out = answer.out.filter((line) => madeThere(/^[a-z0-9_-]+/.exec(line)?.[0] ?? ''));
  } else if (handle === undefined || !OF_ONE.has(command)) {
    io.err(`"${command}" cannot be asked from another machine; run it on the hub's own`);
    answer.code = 2;
  } else if (!madeThere(handle)) {
    io.err(`the hub had no workspace of "${handle}" made on this machine`);
    answer.code = 1;
  } else {
    answer.code = command === 'wake' ? await runSleepCommand(args, config, io, { now }) : runAdmin(args, config, io, now);
  }
  return answer;
}
