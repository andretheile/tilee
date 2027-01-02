// A machine of the tests' for the ready server's program (crates/ready): the release's folder, stand-ins for every
// other program it calls (fake-machine.cjs), and the volume it keeps the server in. The program is the real one.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, tmpDir } from './docker.ts';

const READY = path.join(ROOT, 'target/release/tilee-ready');
const PROGRAMS = ['curl', 'docker', 'getent', 'ip', 'qrencode', 'ss'];
const SCRIPTS = ['add-workspace', 'backup', 'copies', 'official-build', 'restore', 'server-data', 'up', 'update-workspaces', 'ws'];

const FRESH = {
  docker: '28.5.2',
  memoryLimit: true,
  desktop: false,
  /** The volume "tilee": its role, or null without one. */
  volume: null as string | null,
  /** Where Docker's socket is on the machine. */
  socket: '/run/user/1000/docker.sock',
  address: '192.168.1.20',
  routes: ['192.168.1.0/24'],
  subnets: ['172.17.0.0/16'],
  listening: [] as number[],
  /** Where names lead. */
  names: { 'tilee.example.ts.net': ['203.0.113.1', '203.0.113.2', '203.0.113.3'] } as Record<string, string[]>,
  /** Whether somebody outside gets in, and whether it answers on the machine itself with a good certificate. */
  outside: true,
  /** Which of the computers that a name leads to hang up on everybody. */
  hangUp: [] as string[],
  inside: true,
  /** How the container that looks at that goes about it: `slowly`, and then `done` once it has gone. */
  looks: '',
  /** The folder the running hub was set up from; null while none runs. */
  hub: null as string | null,
  /** Whether somebody stopped it, and which containers of workspaces sleep. */
  stopped: false,
  asleep: [] as string[],
  caddy: false,
  accounts: [] as string[],
  suspended: [] as string[],
  /** The models the hub says there are; null from one that cannot say it. */
  models: null as { name: string | null; on: string }[] | null,
  /** Whom an invitation is for that nobody has used. */
  invited: [] as string[],
  signedIn: false,
  busy: false,
  /** What a program in the workspace was given as its input. */
  typed: '',
  link: 'https://tilee.example.org',
  log: '',
  /** Which version the hub has that runs, and what each finds when it tries itself; one from before 0.7.2 cannot say. */
  runs: '0.7.0',
  finds: {} as Record<string, string[] | 'cannot say'>,
  newest: '9.9.9',
  tunnel: { running: false, name: 'tilee.example.ts.net', expiry: null as string | null, open: [] as string[], refuses: 0 },
  /** What Docker has beside the server's own containers: containers, volumes, networks and images, each by its name with its labels. */
  objects: { container: {}, volume: {}, network: {}, image: {} } as Record<'container' | 'volume' | 'network' | 'image', Record<string, Record<string, string>>>,
  /** The computers that have an AI model for the server, one on each line: what it says the first time, and so on. The last stays. */
  computers: [''],
  /** What scripts/copies was given on its standard input, and the copies that are at the place. */
  given: '',
  copies: [] as string[],
  /** Who has an account in the backup that is brought back; null for the same people. */
  backedUp: null as string[] | null,
  /**
   * What goes wrong: no-place, backup, not restored, not all restored, restore broken off, up, signature, in-use, compose, pull, unhealthy, --json; `up of 0.8.0`, a version that does not start;
   * `server-data keep`; and `power cut at up --no-build`, or at any other call.
   */
  faults: [] as string[],
};
type State = typeof FRESH;
export interface Call {
  name: string;
  args: string[];
  env: Record<string, string>;
}

type Event = Record<string, unknown>;
/** What a line has in it, whatever it says: each name with the kind of its value, and what it is by itself. */
const formOf = (event: Event) =>
  JSON.stringify(
    Object.entries(event)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, value]) => [name, name === 'type' || name === 'kind' || (name === 'text' && event.kind === 'ai') ? value : Array.isArray(value) ? value.length > 0 && value.map((one) => typeof one)[0] : typeof value]),
  );
const FORMS = new Set((JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/test-vectors/setup.json'), 'utf8')) as { events: Event[] }).events.map(formOf));
/** The installer reads each line as crates/setup has it, so nothing else may be said to it. */
function expectForms(out: string): void {
  for (const line of out.split('\n').filter(Boolean)) if (!FORMS.has(formOf(JSON.parse(line) as Event))) throw new Error(`docs/test-vectors/setup.json has no such line: ${line}`);
}

export class Machine {
  readonly #dir = tmpDir('bp-machine-');
  readonly #release = path.join(this.#dir, 'release');
  /** The volume "tilee", where the server is. */
  readonly folder = path.join(this.#dir, 'volume');

  constructor(state: Partial<State> = {}, version = '0.7.0') {
    fs.mkdirSync(path.join(this.#dir, 'bin'));
    fs.mkdirSync(this.folder);
    fs.mkdirSync(path.join(this.#release, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(this.#release, 'compose'));
    fs.copyFileSync(path.join(ROOT, 'compose/ipv6.yaml'), path.join(this.#release, 'compose/ipv6.yaml'));
    const standIn = (file: string) =>
      fs.writeFileSync(file, `#!${process.execPath}\nrequire(${JSON.stringify(path.join(import.meta.dirname, 'fake-machine.cjs'))})(${JSON.stringify(path.basename(file))}, ${JSON.stringify(this.#dir)});\n`, { mode: 0o755 });
    for (const program of PROGRAMS) standIn(path.join(this.#dir, 'bin', program));
    for (const script of SCRIPTS) standIn(path.join(this.#release, 'scripts', script));
    this.release(version);
    this.change({ ...FRESH, ...state });
  }

  /** The image holds this version's files from now on. */
  release(version: string): void {
    fs.writeFileSync(path.join(this.#release, 'package.json'), `${JSON.stringify({ name: 'tilee', version, private: true }, null, 2)}\n`);
  }

  get state(): State {
    return JSON.parse(fs.readFileSync(path.join(this.#dir, 'state.json'), 'utf8')) as State;
  }
  change(state: Partial<State>): void {
    const before = fs.existsSync(path.join(this.#dir, 'state.json')) ? this.state : {};
    fs.writeFileSync(path.join(this.#dir, 'state.json'), JSON.stringify({ ...before, ...state }));
  }

  /** The calls of the other programs since the last look. */
  calls(): Call[] {
    const file = path.join(this.#dir, 'calls.jsonl');
    if (!fs.existsSync(file)) return [];
    const calls = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Call);
    fs.rmSync(file);
    return calls;
  }

  read(file: string): string {
    return fs.readFileSync(path.join(this.folder, file), 'utf8');
  }
  /** What stands in .env. */
  settings(): Record<string, string> {
    return Object.fromEntries(this.read('.env').split('\n').filter((line) => /^[A-Z]/.test(line)).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  }

  /**
   * The program with these answers typed, one line each: in the container that works, unless `first` is set. Whoever types
   * is gone after the last one, or `stays` for so many seconds.
   */
  run(args: string[], answers: string[] = [], env: Record<string, string> = {}, first = false, stays = 0): { code: number | null; out: string } {
    const [program, typed] = stays > 0 ? ['/bin/sh', ['-c', `{ cat; sleep ${stays}; } | "$0" "$@"`, READY]] : [READY, []];
    const r = spawnSync(program, [...typed, ...args], {
      encoding: 'utf8',
      input: answers.map((answer) => `${answer}\n`).join(''),
      timeout: 60_000,
      env: {
        PATH: `${path.join(this.#dir, 'bin')}:/usr/bin:/bin`,
        HOME: this.#dir,
        LANG: 'C.UTF-8',
        TILEE_LANGUAGE: 'en',
        TILEE_RELEASE: this.#release,
        ...(first ? {} : { TILEE_FOLDER: this.folder, TILEE_MOUNTED: this.folder, TILEE_IMAGE: 'sha256:5', TILEE_PATIENCE: '0', BOARD_HOST_NETWORK: '1', BOARD_DOCKER_SOCKET: '/var/run/docker.sock' }),
        ...env,
      },
    });
    if (env.TILEE_TALK) expectForms(r.stdout);
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }
}
/** What it said without the line breaks of the terminal's width. */
export const flowing = (text: string) => text.replace(/\s+/g, ' ');
