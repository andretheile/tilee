#!/usr/bin/env node
// board-provisioner. In its container:
//
//   board-provisioner run            the provisioner itself (the container's command)
//   board-provisioner <command>      one of the administrator's commands, through
//                                    `docker exec board-provisioner board-provisioner <command>`
//
// and, for scripts/start-provisioner only, `store-token` (the token from standard input into its
// file, mode 0400) and `token-check` (exit 0 when the file holds a token of the right form). Neither
// prints the token.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROVISIONER_TOKEN_PATTERN } from './checks.ts';
import { COMMAND_USAGE, parseCommand, sendCommand } from './commands.ts';
import { loadSettings, SettingsError, type Settings } from './config.ts';
import { HubClient, readToken } from './hub.ts';
import { createLogger, errorText } from './log.ts';
import { Provisioner, storedStatus } from './provisioner.ts';
import { StateError, StateStore, writeFileAtomically } from './state.ts';

/** The image's fixed folders: the search path every program gets, and an empty docker configuration. */
const IMAGE_PATH = '/usr/local/bin:/usr/bin:/bin';
const DOCKER_CONFIG = '/opt/board-provisioner/docker-config';

function settingsOrExit(): Settings {
  try {
    return loadSettings(process.env);
  } catch (error) {
    if (error instanceof SettingsError) {
      process.stderr.write(`board-provisioner: the settings are not right: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

async function run(): Promise<void> {
  const settings = settingsOrExit();
  const log = createLogger();
  if (process.getuid?.() === 0) {
    log.error('provisioner.refused', { reason: 'it does not run as root' });
    process.exit(1);
  }
  try {
    fs.mkdirSync(path.join(settings.stateDir, 'commands'), { recursive: true, mode: 0o700 });
    fs.accessSync(settings.stateDir, fs.constants.W_OK);
  } catch (error) {
    log.error('provisioner.refused', { reason: `its state folder ${settings.stateDir} is not writable: ${errorText(error)}` });
    process.exit(1);
  }
  let provisioner: Provisioner;
  try {
    provisioner = new Provisioner({ settings, log, base: { PATH: IMAGE_PATH, DOCKER_HOST: 'unix:///var/run/docker.sock', DOCKER_CONFIG }, bash: '/bin/bash' });
  } catch (error) {
    if (error instanceof StateError) {
      log.error('provisioner.refused', { reason: error.message });
      process.exit(1);
    }
    throw error;
  }
  try {
    readToken(settings.tokenFile);
  } catch (error) {
    // Not fatal: the stream retries, and a new token file is read at the next connection.
    log.warn('provisioner.no-token', { reason: errorText(error) });
  }
  provisioner.start();
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('provisioner.stopping', { signal });
    void provisioner.stop().finally(() => process.exit(0));
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

/** store-token: one line from standard input, checked, into the token file, readable by this user alone. */
function storeToken(settings: Settings): number {
  let input = '';
  try {
    input = fs.readFileSync(0, 'utf8');
  } catch {
    /* nothing */
  }
  const token = input.trim();
  if (!PROVISIONER_TOKEN_PATTERN.test(token)) {
    process.stderr.write('board-provisioner store-token: standard input holds no provisioner token (bp_ and 43 url-safe characters)\n');
    return 1;
  }
  const file = settings.tokenFile;
  const dir = path.dirname(file);
  const prefix = `.${path.basename(file)}.`;
  // What a run killed between the write and the rename left behind (in its short-lived container
  // the pid is always 1, so a name of the pid would refuse every later run): removed first.
  for (const entry of fs.readdirSync(dir)) if (entry.startsWith(prefix)) fs.rmSync(path.join(dir, entry), { force: true });
  // Synced before the rename and the folder after it, so that the token is on disk once this says so.
  writeFileAtomically(file, `${token}\n`, { mode: 0o400, tmpName: `${prefix}${crypto.randomBytes(8).toString('hex')}`, exclusive: true });
  process.stderr.write(`board-provisioner store-token: stored in ${file}\n`);
  return 0;
}

/**
 * hub-admin: the hub's admin CLI for the scripts of a machine without a hub (scripts/lib.sh, hub_admin),
 * through the hub's socket. It ends as the command did there.
 */
async function hubAdmin(args: string[]): Promise<number> {
  const settings = settingsOrExit();
  const answer = await new HubClient({ socket: settings.socket, tokenFile: settings.tokenFile }).admin(args);
  if (!answer) {
    process.stderr.write('board-provisioner hub-admin: the hub gave no answer to this; is it the same version?\n');
    return 1;
  }
  for (const line of answer.out) process.stdout.write(`${line}\n`);
  for (const line of answer.err) process.stderr.write(`${line}\n`);
  return answer.code;
}

async function command(words: string[]): Promise<number> {
  const parsed = parseCommand(words);
  if (typeof parsed === 'string') {
    process.stderr.write(`${parsed}\n`);
    return 2;
  }
  const settings = settingsOrExit();
  const answer = await sendCommand(settings.stateDir, parsed);
  if (!answer) {
    process.stderr.write('board-provisioner: the provisioner does not answer (is it running? docker logs board-provisioner)\n');
    if (parsed.command === 'status') {
      try {
        for (const line of storedStatus(new StateStore(settings.stateDir).load(), Date.now())) process.stdout.write(`${line}\n`);
      } catch (error) {
        process.stderr.write(`board-provisioner: its state cannot be read either: ${errorText(error)}\n`);
      }
    }
    return 1;
  }
  for (const line of answer.lines) (answer.ok ? process.stdout : process.stderr).write(`${line}\n`);
  return answer.ok ? 0 : 1;
}

async function main(argv: string[]): Promise<number | null> {
  const [first, ...rest] = argv;
  if (first === 'run' && rest.length === 0) {
    await run();
    return null;
  }
  if (first === 'store-token' && rest.length === 0) return storeToken(settingsOrExit());
  if (first === 'token-check' && rest.length === 0) {
    try {
      readToken(settingsOrExit().tokenFile);
      return 0;
    } catch (error) {
      process.stderr.write(`board-provisioner token-check: ${errorText(error)}\n`);
      return 1;
    }
  }
  if (first === 'hub-admin' && rest.length > 0) return hubAdmin(rest);
  if (!first || first === 'help' || first === '--help' || first === '-h') {
    process.stdout.write(`${COMMAND_USAGE}\n`);
    return first ? 0 : 2;
  }
  return command(argv);
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== null) process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`board-provisioner: ${errorText(error)}\n`);
    process.exitCode = 1;
  },
);
