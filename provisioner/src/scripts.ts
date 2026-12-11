// How a job becomes a run of one of the repository's scripts: the handle is the only argument taken
// from a job, the token the only input, on standard input. Every other argument is fixed here, and
// the limits and the image come from the provisioner's own settings, handed over in an environment
// built from scratch.

import path from 'node:path';
import { HANDLE_PATTERN, MACHINE_PATTERN, WORKSPACE_TOKEN_PATTERN, redact } from './checks.ts';
import { baseEnvironment, runProgram, type BaseEnvironment, type RunResult } from './run.ts';
import { namedRuntime, type Settings } from './config.ts';
import { CONTAINER_ID_PATTERN } from './state.ts';

export const STEPS = ['network', 'volumes', 'prepare', 'start'] as const;
export type Step = (typeof STEPS)[number];

/** scripts/add-workspace with --managed: an object of the workspace's name exists without this provisioner's label. */
export const EXIT_EXISTS_UNMANAGED = 3;

interface ScriptRun {
  result: RunResult;
  /** The last `progress` step the script printed, if any. */
  lastStep: Step | null;
}

export interface ScriptOptions {
  settings: Settings;
  base: BaseEnvironment;
  /** The bash that runs the scripts; the image's /bin/bash. */
  bash: string;
  createTimeoutMs?: number;
  removeTimeoutMs?: number;
}

/** What the scripts get from the provisioner's settings, and nothing else. */
export function scriptEnvironment(opts: ScriptOptions): Record<string, string> {
  const s = opts.settings;
  return baseEnvironment(opts.base, {
    BOARD_HUB_CONTAINER: s.hubContainer,
    BOARD_WORKSPACE_IMAGE: s.image,
    BOARD_WS_MEMORY: s.memory,
    BOARD_WS_CPUS: s.cpus,
    BOARD_WS_PIDS: s.pids,
    BOARD_WS_ALLOWANCE: s.allowance,
    BOARD_WS_SUBNETS: s.subnets,
    BOARD_WS_SUBNET_SIZE: s.subnetSize,
    // Only a runtime the provisioner names itself; never Docker's default.
    ...(namedRuntime(s) ? { BOARD_WS_RUNTIME: namedRuntime(s) } : {}),
    // A create runs in a container without network and reads no route itself.
    ...(s.routesChecked ? { BOARD_WS_ROUTES_CHECKED: s.routesChecked } : {}),
  });
}

function checked(handle: string, machine: string): void {
  // Checked again where the argument array is made, whatever checked it before.
  if (!HANDLE_PATTERN.test(handle)) throw new Error('not a handle');
  if (!MACHINE_PATTERN.test(machine)) throw new Error('not a machine name');
}

/** The argument array of a create: the handle is the only part that comes from the job. */
export function createArgs(scriptsDir: string, handle: string, machine: string): string[] {
  checked(handle, machine);
  return [path.join(scriptsDir, 'add-workspace'), handle, '--token-stdin', '--managed', machine, '--no-mark', '--no-wait', '--progress'];
}

/**
 * The argument array of a remove. For a workspace this provisioner made, also
 * `--managed <machine>`: the script then looks at the label of the container and the network
 * itself, at the moment it acts on them. An adopted workspace carries no label: for it `--container-id <id>`, and
 * the script acts on that container alone.
 */
export function removeArgs(scriptsDir: string, handle: string, managed: string | null = null, containerId: string | null = null): string[] {
  checked(handle, managed ?? 'main');
  if (containerId !== null && !CONTAINER_ID_PATTERN.test(containerId)) throw new Error('not a container id');
  return [path.join(scriptsDir, 'remove-workspace'), handle, '--no-revoke', ...(managed ? ['--managed', managed] : []), ...(containerId ? ['--container-id', containerId] : [])];
}

export async function runCreate(opts: ScriptOptions, handle: string, token: string, onStep: (step: Step) => void): Promise<ScriptRun> {
  if (!WORKSPACE_TOKEN_PATTERN.test(token)) throw new Error('not a workspace token');
  let lastStep: Step | null = null;
  const result = await runProgram(opts.bash, createArgs(opts.settings.scriptsDir, handle, opts.settings.machine), {
    env: scriptEnvironment(opts),
    input: `${token}\n`,
    timeoutMs: opts.createTimeoutMs ?? 8 * 60_000,
    onLine: (line) => {
      const match = /^progress (network|volumes|prepare|start)$/.exec(line);
      if (!match) return;
      lastStep = match[1] as Step;
      onStep(lastStep);
    },
  });
  return { result, lastStep };
}

export async function runRemove(opts: ScriptOptions, handle: string, labelled: boolean, containerId: string | null = null): Promise<ScriptRun> {
  const result = await runProgram(opts.bash, removeArgs(opts.settings.scriptsDir, handle, labelled ? opts.settings.machine : null, containerId), {
    env: scriptEnvironment(opts),
    timeoutMs: opts.removeTimeoutMs ?? 4 * 60_000,
  });
  return { result, lastStep: null };
}

/** The end of what a script said on standard error, for the administrator: never a token, at most `max` characters. */
export function scriptTail(result: RunResult, max = 360): string {
  const text = redact(`${result.error ?? ''}\n${result.stderr}`)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-4)
    .join(' / ');
  return text.length > max ? `…${text.slice(text.length - max)}` : text;
}
