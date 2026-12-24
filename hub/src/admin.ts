// Entry point of the admin CLI: `node hub/dist/admin.js <command>`, or `pnpm hub:admin <command>`.

import { ARCHIVE_COMMANDS, runAdmin, runArchiveCommand, runDeleteAccount, runEndHandover, runGcSnapshotsCommand, runMailTest, runRemovePasskeys, runServersCommand, runSleepCommand } from './admin-commands.ts';
import { loadConfig } from './config.ts';

let config;
try {
  config = loadConfig(process.env, []);
} catch (error) {
  console.error(`Configuration error: ${(error as Error).message}`);
  process.exit(1);
}
const args = process.argv.slice(2);
const io = {
  out: (line: string) => process.stdout.write(`${line}\n`),
  err: (line: string) => process.stderr.write(`${line}\n`),
};
// `mail-test` talks to the relay, so it waits, and so does `remove-passkeys`, which tells the person by
// mail. `sleep` and `wake` wait for the running hub's answer. `end-handover` reads the board the hub
// held from its files, and the commands on an archive wait for what the tiles hold. `delete-account` asks for the handle again and waits for the running hub to carry
// the deletion out.
process.exitCode =
  args[0] === 'mail-test'
    ? await runMailTest(args.slice(1), config, io)
    : args[0] === 'remove-passkeys'
      ? await runRemovePasskeys(args.slice(1), config, io)
      : args[0] === 'sleep' || args[0] === 'wake'
        ? await runSleepCommand(args, config, io)
        : args[0] === 'end-handover'
          ? await runEndHandover(args.slice(1), config, io)
          : args[0] === 'gc-snapshots'
            ? await runGcSnapshotsCommand(args.slice(1), config, io)
            : args[0] === 'delete-account'
              ? await runDeleteAccount(args.slice(1), config, io)
              : args[0] === 'servers'
                ? await runServersCommand(args.slice(1), config, io)
                : ARCHIVE_COMMANDS.includes(args[0] ?? '')
                  ? await runArchiveCommand(args, config, io)
                  : runAdmin(args, config, io);
