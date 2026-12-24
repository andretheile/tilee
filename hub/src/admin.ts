// Entry point of the admin CLI: `node hub/dist/admin.js <command>`, or `pnpm hub:admin <command>`.

import { runCommand } from './admin-commands.ts';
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
process.exitCode = await runCommand(args, config, io);
