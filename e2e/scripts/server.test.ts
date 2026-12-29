// The ready server's program (scripts/server), run for real with bash on a machine of stand-ins: what it asks,
// what it writes into .env for each way to be reached, and that it changes nothing or goes back when something
// is not as it should be. That a Tilee really comes up from it, with real images and a browser, is a journey
// (e2e/journeys/tests/ready.spec.ts).

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, ROOT } from './support/docker.ts';
import { flowing, Machine } from './support/machine.ts';

afterEach(() => cleanupTmp());

const lines = (machine: Machine) => machine.calls().map(({ name, args }) => [name, ...args].join(' '));
/** At home, only in the home network, as ann. */
const HOME = ['1', '3', '', 'ann', ''];

// It reads the machine's memory from /proc, and runs in a container, which is always Linux.
describe.skipIf(process.platform !== 'linux')('scripts/server', () => {
  describe('the container somebody starts', () => {
    it('makes the volume and starts itself again: on the machine\'s network, the volume at its own path, and the settings with it', () => {
      const machine = new Machine();
      const { code, out } = machine.run(['invite', 'bob'], [], { TILEE_IMAGES: 'here' }, true);
      expect(code, out).toBe(0);
      const calls = machine.calls();
      expect(calls.map(({ args }) => args.join(' '))).toContain('volume create --label board.role=server tilee');
      const run = calls.at(-1)!.args;
      const text = run.join(' ');
      expect(text).toContain('--network host');
      expect(text).toContain('--volume /var/lib/docker/volumes/tilee/_data:/var/lib/docker/volumes/tilee/_data');
      expect(text).toContain('--volume /run/user/1000/docker.sock:/var/run/docker.sock');
      expect(text).toContain('--env BOARD_DOCKER_SOCKET=/run/user/1000/docker.sock');
      expect(text).toContain('--env TILEE_IMAGES=here');
      expect(text).toContain('--env TILEE_LANGUAGE=en');
      expect(run.slice(-3)).toEqual([`sha256:${'5'.repeat(64)}`, 'invite', 'bob']);
      // It has what it needs and no more: Docker's socket is power enough.
      expect(text).not.toMatch(/--privileged|--pid|--cap-add/);
    });

    it('hands a backup its folder of the machine, and wants its whole path', () => {
      const machine = new Machine({ volume: 'server' });
      expect(machine.run(['backup', '/srv/backups'], [], {}, true).code).toBe(0);
      expect(lines(machine).at(-1)).toContain('--volume /srv/backups:/srv/backups');
      const { code, out } = machine.run(['backup', 'backups'], [], {}, true);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('A folder for backups is a full path of this machine');
    });

    it.each([
      ['no Docker', { docker: '' }, 'Docker of this machine cannot be reached'],
      ['an old Docker', { docker: '24.0.7' }, 'Tilee needs Docker 26 or later, and this machine has 24.0.7'],
      ['a Docker that limits no memory', { memoryLimit: false }, 'cgroup_enable=memory'],
      ['somebody else\'s volume of that name', { volume: '' }, 'is not this program\'s. Nothing was changed.'],
    ])('stops before anything changes: %s', (_, state, words) => {
      const machine = new Machine(state);
      const { code, out } = machine.run([], [], {}, true);
      expect(code).toBe(1);
      expect(flowing(out)).toContain(words);
      expect(lines(machine).filter((call) => /docker (run|volume create)/.test(call))).toEqual([]);
    });

    it('updates with the newest release\'s own program, once its signature is good', () => {
      const machine = new Machine({ volume: 'server' });
      expect(machine.run(['update'], [], {}, true).code).toBe(0);
      const calls = lines(machine);
      expect(calls).toContain('official-build get --version 9.9.9 server');
      expect(calls.at(-1)).toMatch(/ board-server:latest update$/);
      machine.change({ faults: ['signature'] });
      const { code, out } = machine.run(['update'], [], {}, true);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('The newest release was not taken (see above). Nothing was changed.');
      expect(lines(machine).filter((call) => call.startsWith('docker run'))).toEqual([]);
    });
  });

  describe('setting up', () => {
    it('asks for the language when nobody named one, and remembers it', () => {
      const machine = new Machine();
      const first = machine.run([], ['2', ...HOME], { TILEE_LANGUAGE: '' });
      expect(first.code, first.out).toBe(0);
      expect(first.out).toContain('Wo steht dieser Rechner?');
      expect(first.out).not.toContain('Where is this machine?');
      expect(machine.run([], ['9'], { TILEE_LANGUAGE: '' }).out).toContain('Was möchtest du?');
    });

    // [what is typed after "At home" or "At a provider", what .env then says]
    const WAYS = {
      'the home network alone': {
        typed: ['1', '3', '', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml', BIND_ADDRESS: '0.0.0.0', PUBLIC_ORIGIN: 'http://192.168.1.20:4400', WIDGET_ORIGIN: 'http://192.168.1.20:4401' },
      },
      'this machine alone': {
        typed: ['1', '3', 'localhost', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml', BIND_ADDRESS: '127.0.0.1', PUBLIC_ORIGIN: 'http://localhost:4400', WIDGET_ORIGIN: 'http://localhost:4401' },
      },
      'a name of the router\'s': {
        typed: ['1', '2', 'https://Abc.MyFritz.example/', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose.proxy.yaml:compose.one-name.yaml', BOARD_HOST: 'abc.myfritz.example', WIDGET_HOST: 'abc.myfritz.example:8443' },
      },
      'a server with one name': {
        typed: ['2', '1', 'tilee.example.org', '', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose.proxy.yaml:compose.one-name.yaml', BOARD_HOST: 'tilee.example.org', WIDGET_HOST: 'tilee.example.org:8443' },
      },
      'a server with two names': {
        typed: ['2', '1', 'tilee.example.org', 'tiles.example.net', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose.proxy.yaml', BOARD_HOST: 'tilee.example.org', WIDGET_HOST: 'tiles.example.net' },
      },
      'a server without a name': {
        typed: ['2', '2', '10.0.0.7', '8.8.4.4', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose.proxy.yaml:compose.one-name.yaml:compose.address.yaml', BOARD_HOST: '8.8.4.4', WIDGET_HOST: '8.8.4.4:8443' },
      },
      'Tailscale\'s tunnel': {
        typed: ['1', '1', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose.tailscale.yaml', BOARD_HOST: 'tilee.example.ts.net', WIDGET_HOST: 'tilee.example.ts.net:8443' },
      },
    };
    const NAMES = { 'tilee.example.ts.net': ['203.0.113.1'], 'abc.myfritz.example': ['8.8.8.8'], 'tilee.example.org': ['8.8.8.8'] };
    it.each(Object.entries(WAYS).flatMap(([way, wanted]) => (['en', 'de'] as const).map((language) => ({ way, language, ...wanted }))))('$way, in $language', ({ typed, env, language }) => {
      const machine = new Machine({ names: NAMES });
      const { code, out } = machine.run([], typed, { TILEE_LANGUAGE: language });
      expect(code, out).toBe(0);
      const { COMPOSE_FILE, BIND_ADDRESS, PUBLIC_ORIGIN, WIDGET_ORIGIN, BOARD_HOST, WIDGET_HOST, ...others } = machine.settings();
      expect({ COMPOSE_FILE, BIND_ADDRESS, PUBLIC_ORIGIN, WIDGET_ORIGIN, BOARD_HOST, WIDGET_HOST }).toEqual({ BIND_ADDRESS: undefined, PUBLIC_ORIGIN: undefined, WIDGET_ORIGIN: undefined, BOARD_HOST: undefined, WIDGET_HOST: undefined, ...env });
      // Workspaces are made by themselves, sleep, and go with their account.
      expect(others).toMatchObject({ ADMINS: 'ann', PROVISIONER_SOCKET: '/run/board-provision/hub.sock', PROVISION_SLEEP: 'on', PROVISION_REMOVE: 'on' });
      expect(others.PROVISION_MEMORY_BUDGET).toMatch(/^\d+m$/);
      // Every file it names is one the release has.
      for (const file of env.COMPOSE_FILE.split(':')) expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true);
      expect(fs.statSync(path.join(machine.folder, '.env')).mode & 0o777).toBe(0o600);
      expect(out).toContain('https://tilee.example.org/join#made-up');
      expect(out).toContain('[a picture]');
      expect(flowing(out)).toContain(language === 'de' ? 'Tilee läuft. Dieser Link ist dein eigener Zugang' : 'Tilee runs. This link is your own way in');
      const calls = lines(machine);
      expect(calls.indexOf('official-build get hub provisioner workspace')).toBeLessThan(calls.indexOf('up --no-build'));
      expect(calls).toContain('docker exec board-hub tilee-hub admin invite --handle ann');
    });

    it('through the tunnel: waits for the sign-in and the leave for it, and asks that the way in never ends', () => {
      const machine = new Machine({ tunnel: { running: false, name: 'tilee.example.ts.net', expiry: '2027-06-26T10:00:00Z', open: [], refuses: 1 } });
      const { code, out } = machine.run([], ['1', '1', 'ann', '', 'y', '']);
      expect(code, out).toBe(0);
      expect(out).toContain('https://login.example.org/f/1');
      expect(flowing(out)).toContain('choose "Disable key expiry"');
      expect(flowing(out)).toContain('! The way in ends on 2027-06-26.');
      const calls = lines(machine);
      expect(calls).toContain('docker exec board-tailscale tailscale funnel --bg --yes --https=443 http://hub:4400');
      expect(calls).toContain('docker exec board-tailscale tailscale funnel --bg --yes --https=8443 http://hub:4401');
      expect(machine.state.tunnel.open).toEqual(['443', '8443']);
    });

    it('through the tunnel: tries each computer that the name leads to, and says when only some of them let people in', () => {
      const all = new Machine().run([], ['1', '1', 'ann', '']);
      expect(flowing(all.out)).toContain('✓ Tilee is reachable from everywhere: https://tilee.example.ts.net');

      const machine = new Machine({ hangUp: ['203.0.113.2'] });
      const some = machine.run([], ['1', '1', 'ann', '']);
      expect(some.code, some.out).toBe(0);
      expect(flowing(some.out)).toContain("! Tilee is reachable at https://tilee.example.ts.net, but not through each of Tailscale's entrances yet.");
      expect(some.out).not.toContain('from everywhere: ');
      expect(some.out).toContain('https://tilee.example.org/join#made-up');
      const tried = lines(machine).filter((line) => line.startsWith('curl ') && line.includes('--resolve'));
      for (const at of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) expect(tried.some((line) => line.includes(`tilee.example.ts.net:443:${at} `)), at).toBe(true);
      for (const there of ['https://tilee.example.ts.net/api/health', 'https://tilee.example.ts.net:8443/']) expect(tried.some((line) => line.endsWith(there)), there).toBe(true);

      const none = new Machine({ hangUp: ['203.0.113.1', '203.0.113.2', '203.0.113.3'] }).run([], ['1', '1', 'ann', '']);
      expect(none.code).toBe(1);
      expect(flowing(none.out)).toContain('✗ https://tilee.example.ts.net cannot be reached yet.');
    });

    it('says where a name leads when that is not here, and takes it only on a yes', () => {
      const machine = new Machine({ address: '8.8.4.4', names: { 'old.example.org': ['8.8.8.8'], 'tilee.example.org': ['8.8.4.4'] } });
      const { code, out } = machine.run([], ['', '1', 'no name', 'new.example.org', 'n', 'old.example.org', '', 'tilee.example.org', '', 'ann', '']);
      expect(code, out).toBe(0);
      expect(out).toContain('That is no such name.');
      expect(out).toContain('new.example.org leads nowhere yet: it needs an entry (A) with 8.8.4.4.');
      expect(out).toContain('old.example.org leads to 8.8.8.8, and this machine is 8.8.4.4.');
      expect(machine.settings().BOARD_HOST).toBe('tilee.example.org');
    });

    it('takes only a user name that the server takes too', () => {
      const machine = new Machine();
      const { code, out } = machine.run([], ['1', '3', '', 'Ann Example', '-ann', 'local', 'ANN', '']);
      expect(code, out).toBe(0);
      expect(out.match(/Only a to z/g)).toHaveLength(3);
      expect(machine.settings().ADMINS).toBe('ann');
    });

    it('leaves networks alone that the machine is in already', () => {
      const machine = new Machine({ routes: ['192.168.240.0/20', '10.0.0.0/9'], subnets: ['172.28.0.0/24'] });
      expect(machine.run([], HOME).code).toBe(0);
      const { HUB_NETWORK_SUBNET, CADDY_ADDRESS, PROVISION_SUBNETS } = machine.settings();
      expect(HUB_NETWORK_SUBNET).toBe('10.213.0.0/24');
      expect(CADDY_ADDRESS).toBe('10.213.0.250');
      expect(PROVISION_SUBNETS).toBe('10.128.0.0/16');
    });

    it.each([
      ['a port that is taken', { listening: [443], names: NAMES }, ['2', '1', 'tilee.example.org', '', 'ann', ''], 'Another program on this machine uses port 443'],
      ['a Tilee set up from a checkout', { hub: '/home/ann/tilee' }, HOME, 'A Tilee runs on this machine already, set up from /home/ann/tilee.'],
      ['a signature that is not good', { faults: ['signature'] }, HOME, 'Fetching Tilee and checking its signature … that did not work:'],
      ['nobody who answers', {}, ['1'], 'There is nobody to answer. Start it with docker run -it'],
    ])('starts nothing: %s', (_, state, typed, words) => {
      const machine = new Machine(state);
      const { code, out } = machine.run([], typed);
      expect(code).toBe(1);
      expect(flowing(out)).toContain(words);
      expect(lines(machine)).not.toContain('up --no-build');
      expect(fs.existsSync(path.join(machine.folder, '.ready'))).toBe(false);
    });

    it('starts from the first question again after a start that failed', () => {
      const machine = new Machine({ faults: ['up'] });
      const failed = machine.run([], HOME);
      expect(failed.code).toBe(1);
      expect(failed.out).toContain('the hub does not start');
      machine.change({ faults: [] });
      const { code, out } = machine.run([], HOME);
      expect(code, out).toBe(0);
      expect(out).toContain('Where is this machine?');
    });
  });

  /** A machine on which a Tilee is set up in the home network. */
  const setUp = (state = {}) => {
    const machine = new Machine(state);
    const { code, out } = machine.run([], HOME);
    expect(code, out).toBe(0);
    machine.change({ accounts: ['ann'] });
    machine.calls();
    return machine;
  };

  describe('changing how people get to it', () => {
    const NAME = ['2', '1', 'tilee.example.org', '', ''];
    const names = { 'tilee.example.org': ['8.8.8.8'] };

    it('stops the old way, starts the new one, and keeps what the operator added', () => {
      const machine = setUp({ names });
      fs.appendFileSync(path.join(machine.folder, '.env'), 'PASSKEYS=on\n');
      fs.writeFileSync(path.join(machine.folder, '.env'), machine.read('.env').replace(/^COMPOSE_FILE=.*$/m, 'COMPOSE_FILE=compose.yaml:compose.mail.yaml'));
      const { code, out } = machine.run(['setup'], NAME);
      expect(code, out).toBe(0);
      expect(machine.settings()).toMatchObject({ COMPOSE_FILE: 'compose.yaml:compose.proxy.yaml:compose.one-name.yaml:compose.mail.yaml', BOARD_HOST: 'tilee.example.org', PASSKEYS: 'on', ADMINS: 'ann' });
      expect(machine.settings().PUBLIC_ORIGIN).toBeUndefined();
      const calls = lines(machine);
      expect(calls.indexOf('docker compose --env-file .env.before down')).toBeLessThan(calls.indexOf('up --no-build'));
      expect(flowing(out)).toContain('People find it at https://tilee.example.org from now on (before: http://192.168.1.20:4400).');
      // Nobody is asked who they are, and nobody is invited.
      expect(calls.join('\n')).not.toContain('admin invite');
    });

    it('changes nothing when Compose does not take the new way with a file of the operator\'s', () => {
      const machine = setUp({ names });
      const before = machine.read('.env');
      machine.change({ faults: ['compose'] });
      const { code, out } = machine.run(['setup'], NAME);
      expect(code).toBe(1);
      expect(out).toContain('service "extra" depends on undefined service');
      expect(flowing(out)).toContain('Nothing was changed.');
      expect(machine.read('.env')).toBe(before);
      expect(machine.state.hub).toBe(machine.folder);
    });

    it('goes back to how it was when the new way does not get up', () => {
      const machine = setUp({ names });
      const before = machine.read('.env');
      machine.change({ faults: ['up'] });
      const { code, out } = machine.run(['setup'], NAME);
      expect(code).toBe(1);
      expect(out).toContain('Going back to how it was');
      expect(machine.read('.env')).toBe(before);
      expect(lines(machine).filter((call) => call === 'up --no-build')).toHaveLength(2);
    });
  });

  describe('looking after it', () => {
    it('wants to be set up first', () => {
      const { code, out } = new Machine().run(['check']);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('Tilee is not set up on this machine yet.');
    });

    it('check: all is well, and a newer version is there', () => {
      const { code, out } = setUp().run(['check']);
      expect(code, out).toBe(0);
      expect(out).toContain('✓ The server runs (0.7.0)');
      expect(out).toContain('✓ Workspaces are made by themselves');
      expect(out).toContain('✓ Tilee answers at http://192.168.1.20:4400');
      expect(out).toContain('! Version 9.9.9 is out: you get it with the command update');
    });

    it('check: says why there is no certificate, in the certificate authority\'s words', () => {
      const machine = new Machine({ names: { 'tilee.example.org': ['8.8.8.8'] } });
      expect(machine.run([], ['2', '1', 'tilee.example.org', '', 'ann', '']).code).toBe(0);
      const log = [
        { level: 'info', msg: 'serving' },
        { level: 'error', error: 'HTTP 400', problem: { detail: '203.0.113.10: Timeout during connect\u001b[31m (likely firewall problem)' } },
      ];
      machine.change({ inside: false, caddy: true, log: log.map((entry) => JSON.stringify(entry)).join('\n') });
      const { code, out } = machine.run(['check'], [], { TILEE_LANGUAGE: 'de' });
      expect(code).toBe(1);
      expect(flowing(out)).toContain('✗ Für https://tilee.example.org gibt es noch kein Zertifikat, also kommt niemand herein.');
      expect(out).toContain('203.0.113.10: Timeout during connect');
      // Words from outside do nothing to the terminal.
      expect(out).not.toContain('\u001b');
    });

    it('invitations and passwords, as a link and as a picture', () => {
      const machine = setUp();
      const invited = machine.run(['invite', 'bob']);
      expect(invited.code, invited.out).toBe(0);
      expect(invited.out).toContain('/join#made-up');
      expect(invited.out).toContain('[a picture]');
      expect(machine.run(['password', 'ann']).out).toContain('/reset#made-up');
      expect(lines(machine)).toEqual(expect.arrayContaining(['docker exec board-hub tilee-hub admin invite --handle bob', 'docker exec board-hub tilee-hub admin reset-password ann']));
      expect(machine.run(['password', 'nobody']).code).toBe(1);
      expect(machine.run(['invite', 'Bob; id']).code).toBe(1);
    });

    it('ai: gives a person\'s OpenCode a key, and has the workspace take notice unless it is at work', () => {
      const machine = setUp();
      const { code, out } = machine.run(['ai', 'ann'], ['', 'sk or', 'sk-or-made-up']);
      expect(code, out).toBe(0);
      const calls = lines(machine);
      // The key is on no command line, where every program of the machine could read it.
      expect(calls.filter((call) => call.startsWith('ws '))).toEqual([expect.stringMatching(/^ws ann --as opencode python3 -I -c [^]* openrouter$/)]);
      expect(calls.join('\n')).not.toContain('sk-or-made-up');
      expect(machine.state.typed).toBe('sk-or-made-up\n');
      expect(calls).toContain('docker restart board-ws-ann');
      expect(flowing(out)).toContain('OpenCode is connected for ann.');
      machine.change({ busy: true });
      // What a provider wants beside a key OpenCode asks itself.
      expect(flowing(machine.run(['ai', 'ann'], ['6']).out)).toContain('The workspace is at work just now');
      const more = lines(machine);
      expect(more).toContain('ws ann --as opencode opencode auth login');
      expect(more).not.toContain('docker restart board-ws-ann');
    });

    it('backup: into the folder somebody names, with everyone\'s files', () => {
      const machine = setUp();
      const target = path.join(machine.folder, '../disk');
      expect(machine.run(['backup', target]).code).toBe(0);
      expect(flowing(machine.run(['backup']).out)).toContain('on the same disk as Tilee');
      expect(lines(machine).filter((call) => call.startsWith('backup'))).toEqual([`backup ${target} --files`, `backup ${machine.folder}/backups --files`]);
    });

    it('the menu does the same as the commands', () => {
      const machine = setUp();
      const { code, out } = machine.run([], ['3', 'ann']);
      expect(code, out).toBe(0);
      expect(out).toContain('Your Tilee 0.7.0 is at http://192.168.1.20:4400.');
      expect(out).toContain('/reset#made-up');
      expect(machine.run([], ['9']).code).toBe(0);
    });

    it('knows no other commands, and names its own', () => {
      const { code, out } = setUp().run(['remove']);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('The commands: setup, check, invite, password, ai, update, backup, shell.');
    });
  });

  // With TILEE_TALK=1, for the installer's window (crates/installer).
  describe('speaking with a program', () => {
    interface Said { type: string; text?: string; kind?: string; default?: string; answers?: string[]; url?: string; picture?: string }
    const said = (out: string) => out.trim().split('\n').map((line) => JSON.parse(line) as Said);
    const talking = { TILEE_TALK: '1' };

    it('says everything as lines of JSON, and takes the same answers', () => {
      const machine = new Machine();
      const { code, out } = machine.run([], ['1', '1', 'ann', '', ''], { ...talking, TILEE_LANGUAGE: 'de' });
      expect(code, out).toBe(0);
      const events = said(out);
      const questions = events.filter((event) => event.type === 'question');
      expect(questions[0]).toEqual({ type: 'question', kind: 'choose', text: 'Wo steht dieser Rechner?', default: '1', answers: [expect.stringMatching(/^Zu Hause/), expect.stringMatching(/^Bei einem Anbieter/)] });
      expect(questions.map((question) => question.kind)).toEqual(['choose', 'choose', 'text', 'yes']);
      // Tailscale's own words are left out, but for its link.
      expect(events.filter((event) => event.type === 'link')).toEqual([
        { type: 'link', url: 'https://login.example.org/a/1', picture: '[a picture]' },
        { type: 'link', url: 'https://tilee.example.org/join#made-up', picture: '[a picture]' },
      ]);
      const steps = events.filter((event) => ['step', 'done', 'failed'].includes(event.type));
      expect(steps.map((event) => event.type).join(' ')).toMatch(/^(step done ?)+$/);
      // A window has no commands to type.
      const words = events.map((event) => event.text ?? '').join('\n');
      expect(words).toContain('Gib ihm deinen mit „Für jemanden eine KI verbinden“.');
      expect(words).not.toMatch(/Befehl|shell|docker run/);
      expect(machine.settings().BOARD_HOST).toBe('tilee.example.ts.net');
    });

    it('a step that fails ends with the last words of its program, and every character stays harmless', () => {
      const machine = new Machine({ faults: ['up'] });
      const { code, out } = machine.run([], ['1', '3', '', 'ann', ''], talking);
      expect(code).toBe(1);
      const events = said(out);
      expect(events.at(-1)?.type).toBe('failed');
      expect(events.at(-1)?.text).toContain('the hub does not start');
      machine.change({ faults: [], hub: machine.folder, log: 'a "quoted" \\ word\u001b[31m\ttoo' });
      fs.writeFileSync(path.join(machine.folder, '.ready'), '');
      machine.change({ faults: ['unhealthy'] });
      const words = said(machine.run(['check'], [], talking).out);
      expect(words.find((event) => event.type === 'output')?.text?.trim()).toBe('a "quoted" \\ word[31m too');
    });

    it('the menu has no shell, and the end of the answers is the end', () => {
      const machine = setUp();
      const { code, out } = machine.run([], [], talking);
      expect(code).toBe(1);
      const [menu] = said(out);
      expect(menu).toMatchObject({ kind: 'choose', text: 'Your Tilee 0.7.0 is at http://192.168.1.20:4400. What next?' });
      expect(menu?.answers).toHaveLength(7);
      const connected = said(machine.run([], ['4', 'ann', '6', 'No such', 'groq', 'gsk-made-up'], talking).out);
      expect(connected.filter((event) => event.kind === 'secret')).toHaveLength(1);
      expect(lines(machine).filter((call) => call.startsWith('ws '))).toEqual([expect.stringMatching(/ groq$/)]);
    });

    it('a backup is for the program to take, and does not stay in the volume', () => {
      const machine = setUp();
      const { code, out } = machine.run(['backup'], ['/home/ann/Tilee Backups/1.tar'], talking);
      expect(code, out).toBe(0);
      expect(said(out).find((event) => event.kind === 'take')?.text).toBe('backup-to-take');
      expect(lines(machine)).toContain(`backup ${machine.folder}/backup-to-take --files`);
      expect(out).toContain('The backup is in /home/ann/Tilee Backups/1.tar.');
      expect(fs.existsSync(path.join(machine.folder, 'backup-to-take'))).toBe(false);
      expect(machine.run(['backup'], [''], talking).code).toBe(1);
    });

    it('takes the address in the home network from somebody who knows it', () => {
      const machine = new Machine({ desktop: true });
      const { out } = machine.run([], ['1', '3'], { ...talking, TILEE_ADDRESS: '192.168.1.77' });
      expect(said(out).filter((event) => event.type === 'question').at(-1)?.default).toBe('192.168.1.77');
      const nonsense = machine.run([], ['1', '3'], { ...talking, TILEE_ADDRESS: '1; id' });
      expect(said(nonsense.out).filter((event) => event.type === 'question').at(-1)?.default).toBe('localhost');
    });
  });

  describe('an update', () => {
    it('backs up, checks the signature, and only then changes the server\'s files', () => {
      const machine = setUp();
      machine.release('0.8.0');
      fs.writeFileSync(path.join(machine.folder, 'smtp-password'), 'made up');
      const { code, out } = machine.run(['update']);
      expect(code, out).toBe(0);
      const steps = lines(machine).filter((call) => /^(backup|official-build|up|update-workspaces)\b/.test(call));
      expect(steps).toEqual([`backup ${machine.folder}/before-update.new`, 'official-build get hub provisioner workspace', 'up --no-build', 'update-workspaces']);
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.8.0');
      expect(machine.read('smtp-password')).toBe('made up');
      expect(fs.existsSync(path.join(machine.folder, 'before-update'))).toBe(true);
    });

    it('leaves everything as it is without a good signature', () => {
      const machine = setUp();
      machine.release('0.8.0');
      machine.change({ faults: ['signature'] });
      expect(machine.run(['update']).code).toBe(1);
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.7.0');
      expect(lines(machine)).not.toContain('up --no-build');
    });

    it('has nothing to do on the newest version, but finishes one that was broken off', () => {
      const machine = setUp();
      expect(flowing(machine.run(['update']).out)).toContain('This is the newest version already: 0.7.0.');
      machine.release('0.8.0');
      machine.change({ faults: ['up'] });
      expect(machine.run(['update']).code).toBe(1);
      machine.change({ faults: [] });
      machine.calls();
      expect(machine.run(['update']).code).toBe(0);
      expect(lines(machine)).toContain('up --no-build');
      expect(flowing(machine.run(['update']).out)).toContain('This is the newest version already: 0.8.0.');
    });

    it('never goes back to an older version, however well that is signed', () => {
      const machine = setUp();
      machine.release('0.7.0-rc.2');
      expect(flowing(machine.run(['update']).out)).toContain('what was fetched is older: 0.7.0-rc.2.');
      machine.release('0.6.9');
      const { code, out } = machine.run(['update']);
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('This server has version 0.7.0, and what was fetched is older: 0.6.9. Nothing was changed.');
      expect(lines(machine).filter((call) => /^(backup|official-build|up)\b/.test(call))).toEqual([]);
      machine.release('0.10.0-rc.1');
      expect(machine.run(['update']).out).toContain('From version 0.7.0 to 0.10.0-rc.1.');
      machine.release('0.10.0');
      expect(machine.run(['update']).out).toContain('From version 0.10.0-rc.1 to 0.10.0.');
    });

    it('says which workspaces are left for later', () => {
      const machine = setUp();
      machine.release('0.8.0');
      machine.change({ faults: ['in-use'] });
      const { code, out } = machine.run(['update'], [], { TILEE_LANGUAGE: 'de' });
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('Einige Arbeitsbereiche wurden gerade benutzt und blieben, wie sie sind.');
    });
  });
});
