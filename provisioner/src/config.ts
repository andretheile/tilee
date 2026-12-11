// The provisioner's settings, from its own environment and never from the hub. Every value is
// checked at start: a wrong one stops the provisioner with a message instead of reaching a docker
// command line.

import fs from 'node:fs';
import path from 'node:path';
import { MACHINE_PATTERN } from './checks.ts';

/**
 * The mark of a provisioner built for tests. Only `docker build --build-arg
 * BOARD_TEST_BUILD=1` writes it into the image (docker/provisioner.Dockerfile), in a root-owned folder
 * of a read-only root file system; the image scripts/start-provisioner builds for a server has none.
 * Without it the provisioner never honours the settings that weaken its bounds on stops.
 */
const TEST_BUILD_MARK = '/opt/board-provisioner/TEST-BUILD';

/** The settings that only a provisioner built for tests honours. */
const TEST_BUILD_SETTINGS = ['PROVISION_TEST_SLEEP_YOUNG_SECONDS', 'PROVISION_TEST_SLEEP_STOPS_PER_HOUR'] as const;

export interface Settings {
  socket: string;
  tokenFile: string;
  machine: string;
  image: string;
  /**
   * PROVISION_RUNTIME, one of RUNTIMES or empty; namedRuntime says what the provisioner names to
   * the script (BOARD_WS_RUNTIME): nothing for Docker's default, runc.
   */
  runtime: string;
  /** Handed to scripts/add-workspace as BOARD_WS_MEMORY, BOARD_WS_CPUS, BOARD_WS_PIDS, BOARD_WS_ALLOWANCE, as given. */
  memory: string;
  cpus: string;
  pids: string;
  allowance: string;
  /** PROVISION_MEMORY in bytes, for the budget. */
  memoryBytes: number;
  maxWorkspaces: number;
  memoryBudget: string;
  memoryBudgetBytes: number;
  createsPerDay: number;
  removesPerDay: number;
  graceDays: number;
  /** Whether `remove` jobs are taken at all (PROVISION_REMOVE=on); off by default. */
  removeEnabled: boolean;
  /** Whether `start` and `stop` jobs are taken at all (PROVISION_SLEEP=on); off by default. */
  sleepEnabled: boolean;
  /**
   * The bounds on stops: no stop of a container younger than this, at most this many stops of
   * one workspace an hour. 2 minutes and 6; smaller only in a provisioner built for tests (testBuild),
   * with PROVISION_TEST_SLEEP_YOUNG_SECONDS and PROVISION_TEST_SLEEP_STOPS_PER_HOUR.
   */
  sleepYoungMs: number;
  sleepStopsPerHour: number;
  /** Whether this provisioner was built for tests (TEST_BUILD_MARK in its image). */
  testBuild: boolean;
  /** The settings of TEST_BUILD_SETTINGS that were given and not honoured, because it was not built for tests. */
  testSettingsIgnored: string[];
  /** The hub's container (scripts/lib.sh's BOARD_HUB_CONTAINER): what `hub_missing` looks at, and what joins every workspace network. */
  hubContainer: string;
  /** The range a new workspace network takes its subnet from, and the size of a subnet, handed to the script as BOARD_WS_SUBNETS and BOARD_WS_SUBNET_SIZE. */
  subnets: string;
  subnetSize: string;
  /**
   * What scripts/start-provisioner found when it read the host's routes at this start, handed to
   * the script as BOARD_WS_ROUTES_CHECKED: the range it checked, `left-out` on Docker Desktop, or
   * empty for a provisioner started some other way, whose creates are then refused.
   */
  routesChecked: string;
  /** Not for operators: where the state lives, the scripts and the docker program. The image fixes them; tests point them elsewhere. */
  stateDir: string;
  scriptsDir: string;
  docker: string;
}

/**
 * The runtimes the provisioner takes, a fixed list and not any name Docker knows, since a runtime
 * can give a container more than it should have. Only those known to keep the workspace image's
 * separations are on it; scripts/start-provisioner has the same list.
 */
export const RUNTIMES = ['runc'] as const;

/** Docker's default runtime, the name it writes on a container made without one. */
export const DEFAULT_RUNTIME = 'runc';

/**
 * The runtime the provisioner names to the script, which is nothing for Docker's default, so that
 * PROVISION_RUNTIME=runc and no setting are the same. A workspace an administrator moved to another
 * runtime by hand then keeps it when the provisioner makes its container again, as
 * scripts/add-workspace keeps it on any recreate.
 */
export function namedRuntime(s: Pick<Settings, 'runtime'>): string {
  return s.runtime === DEFAULT_RUNTIME ? '' : s.runtime;
}

export const DEFAULTS = {
  PROVISION_SOCKET: '/run/board-provision/hub.sock',
  PROVISION_TOKEN_FILE: '/run/secrets/provisioner-token',
  PROVISION_MACHINE: 'main',
  PROVISION_IMAGE: 'board-workspace:latest',
  PROVISION_RUNTIME: '',
  PROVISION_MEMORY: '1536m',
  PROVISION_CPUS: '2',
  PROVISION_PIDS: '1024',
  PROVISION_ALLOWANCE: '8g',
  PROVISION_MAX_WORKSPACES: '8',
  PROVISION_MEMORY_BUDGET: '12g',
  PROVISION_CREATES_PER_DAY: '10',
  PROVISION_REMOVES_PER_DAY: '2',
  PROVISION_GRACE_DAYS: '7',
  PROVISION_REMOVE: 'off',
  PROVISION_SLEEP: 'off',
  // The bounds on stops, two minutes and six stops an hour, smaller only in a provisioner built for tests.
  PROVISION_TEST_SLEEP_YOUNG_SECONDS: '120',
  PROVISION_TEST_SLEEP_STOPS_PER_HOUR: '6',
  PROVISION_HUB_CONTAINER: 'board-hub',
  PROVISION_SUBNETS: '10.84.0.0/16',
  PROVISION_SUBNET_SIZE: '28',
  PROVISION_ROUTES_CHECKED: '',
  PROVISION_STATE_DIR: '/var/lib/board-provisioner',
  PROVISION_SCRIPTS_DIR: '/opt/board/scripts',
  PROVISION_DOCKER: '/usr/local/bin/docker',
} as const;

type SettingName = keyof typeof DEFAULTS;

const UNITS: Record<string, number> = { '': 1, b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 };

/**
 * A size as Docker's --memory takes it and scripts/lib.sh's allowance_bytes reads it: a whole number
 * with an optional unit b, k, m, g (t for the allowance), 1024-based. Null for anything else.
 */
export function parseSize(text: string, allowT = false): number | null {
  const match = /^([0-9]{1,15})([bkmgt]?)$/i.exec(text);
  if (!match) return null;
  const unit = match[2]!.toLowerCase();
  if (unit === 't' && !allowT) return null;
  const value = Number(match[1]) * UNITS[unit]!;
  return Number.isSafeInteger(value) ? value : null;
}

export class SettingsError extends Error {}

/** An IPv4 network a.b.c.d/n whose host bits are 0, as scripts/subnets.sh's cidr_bounds takes it; null for anything else. */
function parseRange(text: string): { start: number; prefix: number } | null {
  const octet = '(0|[1-9][0-9]{0,2})';
  const match = new RegExp(`^${octet}\\.${octet}\\.${octet}\\.${octet}/(0|[1-9][0-9]?)$`).exec(text);
  if (!match) return null;
  const parts = match.slice(1, 5).map(Number);
  const prefix = Number(match[5]);
  if (parts.some((p) => p > 255) || prefix > 32) return null;
  const start = parts.reduce((n, p) => n * 256 + p, 0);
  const size = 2 ** (32 - prefix);
  return start % size === 0 ? { start, prefix } : null;
}

/**
 * `testBuild`: whether the provisioner was built for tests; by default, whether its image has the mark
 * (TEST_BUILD_MARK). The provisioner's own tests outside the image pass it.
 */
export function loadSettings(env: NodeJS.ProcessEnv, options: { testBuild?: boolean } = {}): Settings {
  const testBuild = options.testBuild ?? fs.existsSync(TEST_BUILD_MARK);
  const problems: string[] = [];
  const get = (name: SettingName): string => {
    const value = env[name];
    return value === undefined || value === '' ? DEFAULTS[name] : value;
  };
  const absolute = (name: SettingName): string => {
    const value = get(name);
    if (!path.isAbsolute(value) || value.includes('\0') || /[\r\n]/.test(value)) problems.push(`${name} must be an absolute path`);
    return value;
  };
  const whole = (name: SettingName, min: number, max: number): number => {
    const value = get(name);
    if (!/^[0-9]{1,6}$/.test(value) || Number(value) < min || Number(value) > max) {
      problems.push(`${name} must be a whole number from ${min} to ${max}`);
      return min;
    }
    return Number(value);
  };
  const size = (name: SettingName, allowT = false): [string, number] => {
    const value = get(name);
    const bytes = parseSize(value, allowT);
    if (bytes === null || bytes <= 0) {
      problems.push(`${name} must be a size such as 1536m or 12g`);
      return [value, 0];
    }
    return [value, bytes];
  };

  const machine = get('PROVISION_MACHINE');
  if (!MACHINE_PATTERN.test(machine)) problems.push('PROVISION_MACHINE must be lower-case letters, digits, - and _, at most 40 characters, starting with a letter or digit');
  const image = get('PROVISION_IMAGE');
  // A reference as docker takes it; never one that could be read as an option.
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/.test(image)) problems.push('PROVISION_IMAGE must be an image reference such as board-workspace:latest');
  const runtime = get('PROVISION_RUNTIME');
  if (runtime !== '' && !(RUNTIMES as readonly string[]).includes(runtime)) {
    problems.push(`PROVISION_RUNTIME must be one of the runtimes the provisioner takes (${RUNTIMES.join(', ')}), or not set for Docker's default`);
  }
  const [memory, memoryBytes] = size('PROVISION_MEMORY');
  // At least 6 MiB, Docker's own lower bound for a container's memory.
  if (memoryBytes && memoryBytes < 6 * 1024 ** 2) problems.push('PROVISION_MEMORY must be at least 6m');
  const cpus = get('PROVISION_CPUS');
  if (!/^[0-9]{1,3}(\.[0-9]{1,3})?$/.test(cpus) || Number(cpus) <= 0) problems.push('PROVISION_CPUS must be a number of processors such as 2 or 1.5');
  const pids = String(whole('PROVISION_PIDS', 16, 1_000_000));
  const [allowance] = size('PROVISION_ALLOWANCE', true);
  const maxWorkspaces = whole('PROVISION_MAX_WORKSPACES', 0, 1000);
  const [memoryBudget, memoryBudgetBytes] = size('PROVISION_MEMORY_BUDGET', true);
  const createsPerDay = whole('PROVISION_CREATES_PER_DAY', 0, 1000);
  const removesPerDay = whole('PROVISION_REMOVES_PER_DAY', 0, 1000);
  const graceText = get('PROVISION_GRACE_DAYS');
  // Days, with a fraction for tests and for a server that wants hours.
  if (!/^[0-9]{1,4}(\.[0-9]{1,8})?$/.test(graceText) || Number(graceText) > 3650) problems.push('PROVISION_GRACE_DAYS must be a number of days from 0 to 3650');
  const remove = get('PROVISION_REMOVE');
  if (remove !== 'on' && remove !== 'off') problems.push('PROVISION_REMOVE must be on or off');
  const sleep = get('PROVISION_SLEEP');
  if (sleep !== 'on' && sleep !== 'off') problems.push('PROVISION_SLEEP must be on or off');
  const hubContainer = get('PROVISION_HUB_CONTAINER');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(hubContainer)) problems.push('PROVISION_HUB_CONTAINER must be a container name such as board-hub');
  // Checked as scripts/subnets.sh checks them, so that a wrong one stops the start and not each create.
  const subnets = get('PROVISION_SUBNETS');
  const range = parseRange(subnets);
  if (!range) problems.push('PROVISION_SUBNETS must be an IPv4 network written as a.b.c.d/n with its host bits 0, such as 10.84.0.0/16');
  const subnetSize = get('PROVISION_SUBNET_SIZE');
  if (!/^(0|[1-9][0-9]?)$/.test(subnetSize) || Number(subnetSize) > 29 || (range && Number(subnetSize) < range.prefix)) {
    problems.push(`PROVISION_SUBNET_SIZE must be a prefix length from the range's own${range ? ` (${range.prefix})` : ''} to 29, such as 28`);
  }
  // Only what scripts/start-provisioner writes; another value is not believed.
  const routesChecked = get('PROVISION_ROUTES_CHECKED');
  if (routesChecked !== '' && routesChecked !== 'left-out' && routesChecked !== subnets) {
    problems.push('PROVISION_ROUTES_CHECKED must be the range PROVISION_SUBNETS that scripts/start-provisioner checked at this start, or left-out: start the provisioner with scripts/start-provisioner');
  }

  const settings: Settings = {
    socket: absolute('PROVISION_SOCKET'),
    tokenFile: absolute('PROVISION_TOKEN_FILE'),
    machine,
    image,
    runtime,
    memory,
    cpus,
    pids,
    allowance,
    memoryBytes,
    maxWorkspaces,
    memoryBudget,
    memoryBudgetBytes,
    createsPerDay,
    removesPerDay,
    graceDays: Number(graceText) || 0,
    removeEnabled: remove === 'on',
    sleepEnabled: sleep === 'on',
    // The bounds on stops: the defaults, whatever the environment says, unless it was built for tests.
    sleepYoungMs: testBuild ? whole('PROVISION_TEST_SLEEP_YOUNG_SECONDS', 0, 3600) * 1000 : Number(DEFAULTS.PROVISION_TEST_SLEEP_YOUNG_SECONDS) * 1000,
    sleepStopsPerHour: testBuild ? whole('PROVISION_TEST_SLEEP_STOPS_PER_HOUR', 1, 1000) : Number(DEFAULTS.PROVISION_TEST_SLEEP_STOPS_PER_HOUR),
    testBuild,
    testSettingsIgnored: testBuild ? [] : TEST_BUILD_SETTINGS.filter((name) => env[name] !== undefined && env[name] !== ''),
    hubContainer,
    subnets,
    subnetSize,
    routesChecked,
    stateDir: absolute('PROVISION_STATE_DIR'),
    scriptsDir: absolute('PROVISION_SCRIPTS_DIR'),
    docker: absolute('PROVISION_DOCKER'),
  };
  if (problems.length > 0) throw new SettingsError(problems.join('; '));
  return settings;
}
