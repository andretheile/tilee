// Starts the runner and keeps it running until SIGTERM or SIGINT.

import net from 'node:net';
import path from 'node:path';
import { ADAPTERS } from './agents/index.ts';
import { loadConfig } from './config.ts';
import { Connector, RESTART_CODE } from './connector.ts';
import { DatabaseLink, NO_DATABASE, pipeTo, type Database } from './db.ts';
import { containerExec, plainExec, readUserIds, type Exec } from './exec.ts';
import { Git } from './git.ts';
import { HubClient } from './hub.ts';
import { HandoverStopped } from './handover.ts';
import { prepareWorkspace, type HandoverTaken } from './init.ts';
import { createLogger, errorText, type Logger } from './log.ts';
import { ScriptSlot, UNSEPARATED_FOR_TESTS, createLauncher, oneAtATime, withoutRunnerKeys } from './process.ts';
import { Runner, type RunnerTimings } from './runner.ts';
import { DEFAULT_ALLOWANCE, isMounted, parseAllowance } from './usage.ts';

interface AppOptions {
  env?: NodeJS.ProcessEnv;
  getuid?: () => number;
  log?: Logger;
  /** Resolves when the runner should stop. Defaults to the first SIGTERM or SIGINT. */
  stopSignal?: Promise<unknown>;
  timings?: Partial<RunnerTimings>;
}

function signalled(log: Logger): Promise<NodeJS.Signals> {
  return new Promise((resolve) => {
    const on = (signal: NodeJS.Signals) => {
      log.info('runner.signal', { signal });
      process.off('SIGTERM', on);
      process.off('SIGINT', on);
      resolve(signal);
    };
    process.on('SIGTERM', on);
    process.on('SIGINT', on);
  });
}

export { UNSEPARATED_FOR_TESTS } from './process.ts';

/** Why a runner without the image's start program does not start. */
export const UNSEPARATED_REFUSAL =
  'the runner starts only inside the workspace image, whose start program keeps the agents, the scripts and the runner apart as users of their own (BOARD_EXEC_DIR); run on its own, everything it starts would run as you, with your files, keys and logins in reach. Start the workspace with compose.workspace.yaml instead (docker/README.md, "A workspace on your own computer")';

/** Returns the process exit code. */
export async function runApp(opts: AppOptions = {}): Promise<number> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? createLogger();
  const uid = opts.getuid ? opts.getuid() : process.getuid?.();
  if (uid === 0) {
    log.error('runner.refused', { reason: 'refusing to run as root; run the runner as its own user (uid 1001, "runner")' });
    return 1;
  }
  const config = loadConfig(env);
  if ('error' in config) {
    log.error('runner.config', { error: config.error });
    return 1;
  }
  const stop = opts.stopSignal ?? signalled(log);

  // In a workspace container the start program names the folder of the exec services,
  // and every program runs as its own user through them.
  let exec: Exec = plainExec(config.homeDir);
  let gone: () => void = () => {};
  const serviceGone = new Promise<string>((resolve) => {
    gone = () => resolve('service-gone');
  });
  const execDir = env.BOARD_EXEC_DIR?.trim();
  // A runner runs only where its users are kept apart, which the image's start
  // program sets up and names here. Without it every program the runner starts (an agent, a widget's
  // script, a tile someone else made) would run as whoever started the runner, with all of that
  // user's files in reach; so it does not start. Only the test suite starts a runner without
  // separate users, and says so with BOARD_UNSEPARATED_FOR_TESTS=1, which no image, compose file or
  // published command sets.
  if (!execDir && env[UNSEPARATED_FOR_TESTS] !== '1') {
    log.error('runner.refused', { reason: UNSEPARATED_REFUSAL });
    return 1;
  }
  // The start program started the database's supervisor and handed the runner its end of
  // their socket pair. When the server ends after it was ready, the runner exits and the container
  // restarts, as for an exec service; a database that could not start leaves the workspace running.
  let database: Database = NO_DATABASE;
  const dbFd = env.BOARD_DB_FD?.trim();
  if (execDir && dbFd && /^\d+$/.test(dbFd)) {
    try {
      const channel = new net.Socket({ fd: Number(dbFd), readable: true, writable: true });
      const link = new DatabaseLink({ channel, open: pipeTo(path.join(execDir, 'db', '.s.PGSQL.5432')), log });
      link.onEnded(() => gone());
      database = link;
    } catch (error) {
      log.error('db.unavailable', { reason: `the runner cannot hear the database's supervisor (${errorText(error)})` });
    }
  }
  // The runner, once it is made, for a service of a project's user or command user gone.
  let projectGone: (slot: number, user: string) => void = () => {};
  if (execDir) {
    let ids;
    try {
      ids = readUserIds();
    } catch (error) {
      log.error('runner.config', { error: errorText(error) });
      return 1;
    }
    if (uid !== ids.runner) {
      log.error('runner.refused', { reason: `in a workspace container the runner runs as the user runner (uid ${ids.runner}), not as uid ${uid}` });
      return 1;
    }
    exec = containerExec({
      dir: execDir,
      ids,
      // A project's services have a keeper that starts them again (board-start); what goes
      // meanwhile fails that project, not the workspace.
      onProjectGone: (slot, user, message) => {
        log.error('exec.project-service-gone', { user, message, effect: 'the project fails until its service is back; the runner goes on' });
        projectGone(slot, user);
      },
      onIntakeGone: (message) => log.error('exec.intake-service-gone', { message, effect: 'no tile reads a file by itself until its service is back; the runner goes on' }),
      // Nothing in the container can start any other service again: the container restarts instead.
      onUnreachable: (user, message) => {
        log.error('exec.service-gone', { user, message, effect: 'the runner stops, and the container restarts' });
        gone();
      },
      // A run's, a script's and a job's database sessions end with their processes.
      endSessions: (user) => database.endSessions(user),
    });
  }

  // A connector (board-start --connector) runs its tiles' scripts and nothing of a workspace.
  if (env.BOARD_ROLE === 'connector') return runConnector({ env, log, exec, execDir: execDir ?? null, config, stop, serviceGone });

  const hub = new HubClient(config.hubUrl, config.token);
  const git = new Git(config.workspaceDir, env, exec.ids ? exec.spawner('work') : undefined, exec.git);
  // The start prepares the workspace (runner.prepare) once the agents' time limits are in force: it
  // waits for the hub's answer about the board it held, and a stop ends the waiting.
  const stopping = new AbortController();
  void stop.then(() => stopping.abort());
  const prepare = async (): Promise<HandoverTaken | null> => {
    const prepared = await prepareWorkspace({
      dir: config.workspaceDir,
      templateDir: config.templateDir,
      hubUrl: config.hubUrl,
      git,
      log,
      groups: exec.ids ? { repo: exec.ids.repoGroup, memory: exec.ids.memoryGroup, runner: exec.ids.runner } : undefined,
      fetchHandover: () => hub.fetchHandover(),
      signal: stopping.signal,
    });
    hub.handover = prepared.handover;
    return prepared.taken;
  };

  // No process the runner starts gets a token. bin/board reaches the hub through the
  // runner's socket (BOARD_SOCKET), which knows a run or a script by its processes. Secrets are
  // never in this environment: a refresh or connect script gets the ones its widget declares when it
  // starts, and no agent process gets any.
  const baseEnv = withoutRunnerKeys(env);
  // The allowance for the file space and the database together (scripts/add-workspace
  // sets it; 8 GB without it), and the file space, a volume of its own at BOARD_FILES (/files).
  const allowanceText = env.BOARD_ALLOWANCE?.trim();
  const limit = parseAllowance(allowanceText) ?? DEFAULT_ALLOWANCE;
  if (allowanceText && parseAllowance(allowanceText) === null) log.warn('usage.allowance-unreadable', { value: allowanceText.slice(0, 40), using: limit });
  const filesDir = env.BOARD_FILES?.trim() || null;
  const filesState = !execDir ? 'missing' : env.BOARD_FILES_STATE?.trim() || (filesDir && isMounted(filesDir) ? 'ready' : 'missing');
  if (execDir && filesState !== 'ready') log.warn('files.unavailable', { state: filesState, fix: 'scripts/add-workspace <handle> --recreate adds and prepares the file space' });
  // Refresh and connect scripts share one turn of `script`.
  const scriptSlot = new ScriptSlot(() => exec.endAll('script'));
  const runner = new Runner({
    dir: config.workspaceDir,
    git,
    hub,
    log,
    launch: oneAtATime(createLauncher(baseEnv, 3000, exec.spawner('script'), (user) => exec.spawner(user)), scriptSlot),
    scriptSlot,
    timings: opts.timings,
    agents: { adapters: ADAPTERS, runEnv: baseEnv, cliEnv: baseEnv, home: config.homeDir, stateDir: config.stateDir, accessFile: config.accessFile },
    secretsFile: config.secretsFile,
    scriptEnv: baseEnv,
    exec,
    socket: execDir
      ? { listen: path.join(execDir, 'runner', 'board.sock'), inner: path.join(config.stateDir, 'bin-board.sock'), listenFd: process.env.BOARD_FRONT_FD ? Number(process.env.BOARD_FRONT_FD) : null }
      : undefined,
    secretsOutDir: execDir ? path.join(execDir, 'script-out') : undefined,
    jobsOutDir: execDir ? path.join(execDir, 'job-out') : undefined,
    database,
    allowance: execDir ? { limit, filesDir: filesState === 'ready' ? filesDir : null, filesState } : undefined,
    prepare,
    projects: { stateFile: path.join(config.stateDir, 'projects-slots.json'), ...(execDir ? { secretsOutRoot: path.join(execDir, 'project-out') } : {}), ...projectTestSettings(env, log) },
    mail: { file: path.join(config.homeDir, '.board', 'mail.json'), ...mailTestSettings(env, log) },
  });
  projectGone = (slot, user) => runner.projectServiceGone(slot, user);
  try {
    await runner.start();
  } catch (error) {
    // Stopped while it waited for the hub: a sign-out that is going finishes, nothing else started.
    if (error instanceof HandoverStopped) {
      await runner.stop();
      return 0;
    }
    log.error('runner.start-failed', { error: errorText(error) });
    await runner.stop().catch(() => {});
    return 1;
  }
  const why = await Promise.race([stop, serviceGone]);
  await runner.stop();
  return why === 'service-gone' ? 1 : 0;
}

/** The runner as a connector until a stop, a service gone (exit 1), or new rules (exit 75). */
async function runConnector(o: {
  env: NodeJS.ProcessEnv;
  log: Logger;
  exec: Exec;
  execDir: string | null;
  config: { hubUrl: string; token: string; workspaceDir: string; templateDir: string; homeDir: string };
  stop: Promise<unknown>;
  serviceGone: Promise<string>;
}): Promise<number> {
  let restart: () => void = () => {};
  const restarting = new Promise<string>((resolve) => {
    restart = () => resolve('restart');
  });
  const scriptEnv = withoutRunnerKeys(o.env);
  const connector = new Connector({
    hub: new HubClient(o.config.hubUrl, o.config.token),
    log: o.log,
    exec: o.exec,
    workspaceDir: o.config.workspaceDir,
    templateDir: o.config.templateDir,
    rulesFile: path.join(o.config.homeDir, '.board', 'home-rules.json'),
    secretsFile: path.join(o.config.homeDir, '.board', 'secrets.json'),
    socket: o.execDir ? { listen: path.join(o.execDir, 'runner', 'board.sock'), inner: path.join(o.config.homeDir, '.board-runner', 'bin-board.sock'), listenFd: o.env.BOARD_FRONT_FD ? Number(o.env.BOARD_FRONT_FD) : null } : undefined,
    scriptEnv,
    onRestart: () => restart(),
  });
  try {
    await connector.start();
  } catch (error) {
    o.log.error('connector.start-failed', { error: errorText(error) });
    await connector.stop().catch(() => {});
    return 1;
  }
  const why = await Promise.race([o.stop, o.serviceGone, restarting]);
  await connector.stop();
  return why === 'restart' ? RESTART_CODE : why === 'service-gone' ? 1 : 0;
}

/** A list of stand-in hosts, `name=address:port,...`; an item of another form is left out. Undefined when the list is empty. */
function testHosts(list: string | undefined): Map<string, { address: string; port: number }> | undefined {
  const items = list?.trim();
  if (!items) return undefined;
  const out = new Map<string, { address: string; port: number }>();
  for (const item of items.split(',')) {
    const m = /^([a-z0-9.-]+)=([0-9.]+):(\d+)$/.exec(item.trim());
    if (m) out.set(m[1]!, { address: m[2]!, port: Number(m[3]) });
  }
  return out;
}

/**
 * For tests only: `BOARD_PROJECTS_TEST_HOSTS=githost.test=172.18.0.5:8443,...` lets a
 * project reach a stand-in host at a private address, `BOARD_PROJECTS_TEST_CA` names the stand-in's
 * certificate, `BOARD_PROJECTS_TEST_PYPI` its Python package index. They come from the
 * container's environment, which only the administrator sets, and are never passed on (RUNNER_KEYS);
 * the log says when they are on.
 */
function projectTestSettings(env: NodeJS.ProcessEnv, log: Logger): { testHosts?: Map<string, { address: string; port: number }>; ca?: string; pythonIndex?: string } {
  const out: { testHosts?: Map<string, { address: string; port: number }>; ca?: string; pythonIndex?: string } = {};
  const hosts = testHosts(env.BOARD_PROJECTS_TEST_HOSTS);
  if (hosts) out.testHosts = hosts;
  if (env.BOARD_PROJECTS_TEST_CA?.trim()) out.ca = env.BOARD_PROJECTS_TEST_CA.trim();
  if (env.BOARD_PROJECTS_TEST_PYPI?.trim()) out.pythonIndex = env.BOARD_PROJECTS_TEST_PYPI.trim();
  if (Object.keys(out).length) log.warn('projects.test-settings', { hosts: [...(out.testHosts?.keys() ?? [])].join(','), ca: Boolean(out.ca), note: 'settings for tests with a stand-in git host' });
  return out;
}

/**
 * For tests only: `BOARD_MAIL_TEST_HOSTS=imap.example.org=11.22.33.10:993,...` lets the mail helper
 * reach a stand-in server at an address the runner would not take (the packet filter still holds),
 * `BOARD_MAIL_TEST_CA` names the stand-in's authority. From the container's environment, which only
 * the administrator sets; never passed on (RUNNER_KEYS); the log says when they are on.
 */
function mailTestSettings(env: NodeJS.ProcessEnv, log: Logger): { testHosts?: Map<string, { address: string; port: number }>; ca?: string } {
  const out: { testHosts?: Map<string, { address: string; port: number }>; ca?: string } = {};
  const hosts = testHosts(env.BOARD_MAIL_TEST_HOSTS);
  if (hosts) out.testHosts = hosts;
  if (env.BOARD_MAIL_TEST_CA?.trim()) out.ca = env.BOARD_MAIL_TEST_CA.trim();
  if (Object.keys(out).length) log.warn('mail.test-settings', { hosts: [...(out.testHosts?.keys() ?? [])].join(','), ca: Boolean(out.ca), note: 'settings for tests with a stand-in mail server' });
  return out;
}
