// The ready server's program (crates/ready), run for real on a machine of stand-ins: what it asks,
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
/** Chat and boards, at home, only in the home network, as ann. */
const HOME = ['1', '1', '4', '', 'ann', ''];

// It reads the machine's memory from /proc, and runs in a container, which is always Linux.
describe.skipIf(process.platform !== 'linux')('the ready server', () => {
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
      expect(flowing(out)).toContain('A folder for backups needs its full path on this computer');
    });

    it.each([
      ['no Docker', { docker: '' }, 'Docker on this computer can\'t be reached'],
      ['an old Docker', { docker: '24.0.7' }, 'Tilee needs Docker 26 or later. This computer has 24.0.7'],
      ['a Docker that limits no memory', { memoryLimit: false }, 'cgroup_enable=memory'],
      ['somebody else\'s volume of that name', { volume: '' }, 'already exists and belongs to something else. Nothing was changed.'],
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
      expect(flowing(out)).toContain('The newest version wasn\'t installed (see above). Nothing was changed.');
      expect(lines(machine).filter((call) => call.startsWith('docker run'))).toEqual([]);
    });
  });

  describe('setting up', () => {
    it('asks for the language when nobody named one, and remembers it', () => {
      const machine = new Machine();
      const first = machine.run([], ['2', ...HOME], { TILEE_LANGUAGE: '' });
      expect(first.code, first.out).toBe(0);
      expect(first.out).toContain('Wo steht dieser Rechner?');
      expect(first.out).not.toContain('Where is this computer?');
      expect(machine.run([], ['9'], { TILEE_LANGUAGE: '' }).out).toContain('Was möchtest du?');
    });

    // [what is typed after "Chat and boards", what .env then says]
    const WAYS = {
      'the home network alone': {
        typed: ['1', '4', '', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml', BIND_ADDRESS: '0.0.0.0', PUBLIC_ORIGIN: 'http://192.168.1.20:4400', WIDGET_ORIGIN: 'http://192.168.1.20:4401' },
      },
      'the home network alone, encrypted': {
        typed: ['1', '3', '8.8.4.4', 'localhost', 'ann-pc.fritz.box', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose/proxy.yaml:compose/one-name.yaml:compose/own-authority.yaml', BOARD_HOST: 'ann-pc.fritz.box', WIDGET_HOST: 'ann-pc.fritz.box:8443' },
      },
      'this machine alone': {
        typed: ['1', '5', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml', BIND_ADDRESS: '127.0.0.1', PUBLIC_ORIGIN: 'http://localhost:4400', WIDGET_ORIGIN: 'http://localhost:4401' },
      },
      'a name of the router\'s': {
        typed: ['1', '2', 'https://Abc.MyFritz.example/', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose/proxy.yaml:compose/one-name.yaml', BOARD_HOST: 'abc.myfritz.example', WIDGET_HOST: 'abc.myfritz.example:8443' },
      },
      'a server with one name': {
        typed: ['2', '1', 'tilee.example.org', '', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose/proxy.yaml:compose/one-name.yaml', BOARD_HOST: 'tilee.example.org', WIDGET_HOST: 'tilee.example.org:8443' },
      },
      'a server with two names': {
        typed: ['2', '1', 'tilee.example.org', 'tiles.example.net', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose/proxy.yaml', BOARD_HOST: 'tilee.example.org', WIDGET_HOST: 'tiles.example.net' },
      },
      'a server without a name': {
        typed: ['2', '2', '10.0.0.7', '8.8.4.4', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose/proxy.yaml:compose/one-name.yaml:compose/address.yaml', BOARD_HOST: '8.8.4.4', WIDGET_HOST: '8.8.4.4:8443' },
      },
      'Tailscale\'s tunnel': {
        typed: ['1', '1', 'ann', ''],
        env: { COMPOSE_FILE: 'compose.yaml:compose/tailscale.yaml', BOARD_HOST: 'tilee.example.ts.net', WIDGET_HOST: 'tilee.example.ts.net:8443' },
      },
    };
    const NAMES = { 'tilee.example.ts.net': ['203.0.113.1'], 'abc.myfritz.example': ['8.8.8.8'], 'tilee.example.org': ['8.8.8.8'] };
    it.each(Object.entries(WAYS).flatMap(([way, wanted]) => (['en', 'de'] as const).map((language) => ({ way, language, ...wanted }))))('$way, in $language', ({ typed, env, language }) => {
      const machine = new Machine({ names: NAMES });
      const { code, out } = machine.run([], ['1', ...typed], { TILEE_LANGUAGE: language });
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
      expect(flowing(out)).toContain(language === 'de' ? 'Tilee läuft. Mit diesem Link legst du dein Konto an' : 'Tilee runs. This link makes your account');
      const calls = lines(machine);
      expect(calls.indexOf('official-build get hub provisioner workspace')).toBeLessThan(calls.indexOf('up --no-build'));
      expect(calls).toContain('docker exec board-hub tilee-hub admin invite --handle ann');
    });

    it('through the tunnel: waits for the sign-in and the leave for it, and says how the way in never ends', () => {
      const machine = new Machine({ tunnel: { running: false, name: 'tilee.example.ts.net', expiry: '2027-06-26T10:00:00Z', open: [], refuses: 1 } });
      const { code, out } = machine.run([], ['1', '1', '1', 'ann', '', 'y']);
      expect(code, out).toBe(0);
      expect(out).toContain('https://login.example.org/f/1');
      expect(flowing(out)).toContain('choose "Disable key expiry"');
      expect(flowing(out)).toContain('✓ Tilee can be reached from everywhere: https://tilee.example.ts.net');
      expect(flowing(out)).toContain('Your address is getting ready. That takes 10 to 20 minutes.');
      expect(out).toContain('✓ Tailscale\'s servers let people in: 3 of 3');
      const calls = lines(machine);
      expect(calls).toContain('docker exec board-tailscale tailscale funnel --bg --yes --https=443 http://hub:4400');
      expect(calls).toContain('docker exec board-tailscale tailscale funnel --bg --yes --https=8443 http://hub:4401');
      expect(machine.state.tunnel.open).toEqual(['443', '8443']);
      expect(flowing(machine.run(['check']).out)).toContain('! People can no longer get in after 2027-06-26.');
    });

    it('through the tunnel: tries each computer that the name leads to, and says when only some of them let people in', () => {
      const machine = new Machine({ hangUp: ['203.0.113.2'] });
      const some = machine.run([], ['1', '1', '1', 'ann', '']);
      expect(some.code, some.out).toBe(0);
      expect(flowing(some.out)).toContain("! Tilee can be reached at https://tilee.example.ts.net, but not through every server of Tailscale yet.");
      expect(some.out).not.toContain('from everywhere: ');
      expect(some.out).toContain('https://tilee.example.org/join#made-up');
      const tried = lines(machine).filter((line) => line.startsWith('curl ') && line.includes('--resolve'));
      for (const at of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) expect(tried.some((line) => line.includes(`tilee.example.ts.net:443:${at} `)), at).toBe(true);
      for (const there of ['https://tilee.example.ts.net/api/health', 'https://tilee.example.ts.net:8443/']) expect(tried.some((line) => line.endsWith(there)), there).toBe(true);

    });

    it('through the tunnel: says when none of its computers lets anybody in', () => {
      const none = new Machine({ hangUp: ['203.0.113.1', '203.0.113.2', '203.0.113.3'] }).run([], ['1', '1', '1', 'ann', '']);
      expect(none.code).toBe(1);
      expect(flowing(none.out)).toContain('✗ https://tilee.example.ts.net can\'t be reached yet.');
      expect(flowing(none.out)).toContain('Keep this link, it makes your account. It works as soon as that address does.');
    });

    it('through the tunnel: does not wait for a machine that was taken off the list at Tailscale', () => {
      const machine = new Machine();
      expect(machine.run([], ['1', '1', '1', 'ann', '']).code).toBe(0);
      machine.change({ hangUp: ['203.0.113.1', '203.0.113.2', '203.0.113.3'], tunnel: { ...machine.state.tunnel, running: false } });
      const { code, out } = machine.run(['check'], [], { TILEE_PATIENCE: '3600' });
      expect(code).toBe(1);
      expect(flowing(out)).toContain('✗ Tailscale no longer knows this computer, so nobody can open Tilee from outside. Sign it in again with the command setup.');
    });

    it('says where a name leads when that is not here, and takes it only on a yes', () => {
      const machine = new Machine({ address: '8.8.4.4', names: { 'old.example.org': ['8.8.8.8'], 'tilee.example.org': ['8.8.4.4'] } });
      const { code, out } = machine.run([], ['1', '', '1', 'no name', 'new.example.org', 'n', 'old.example.org', '', 'tilee.example.org', '', 'ann', '']);
      expect(code, out).toBe(0);
      expect(out).toContain('This isn\'t a name. It looks like tilee.example.org.');
      expect(out).toContain('new.example.org doesn\'t lead anywhere yet. It needs an entry (A) with 8.8.4.4.');
      expect(out).toContain('old.example.org leads to 8.8.8.8, but this computer is 8.8.4.4.');
      expect(machine.settings().BOARD_HOST).toBe('tilee.example.org');
    });

    it('takes only a user name that the server takes too', () => {
      const machine = new Machine();
      const { code, out } = machine.run([], ['1', '1', '4', '', 'Ann Example', '-ann', 'local', 'ANN', '']);
      expect(code, out).toBe(0);
      expect(out.match(/Use only a to z/g)).toHaveLength(3);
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
      ['a port that is taken', { listening: [443], names: NAMES }, ['1', '2', '1', 'tilee.example.org', '', 'ann', ''], 'Another program on this computer uses port 443'],
      ['a Tilee set up from a checkout', { hub: '/home/ann/tilee' }, HOME, 'is already running on this computer, from /home/ann/tilee.'],
      ['a signature that is not good', { faults: ['signature'] }, HOME, 'Downloading Tilee and checking its signature … that did not work:'],
      ['nobody who answers', {}, ['1'], 'Nobody is here to answer. Start it in a terminal, with docker run -it'],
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
      expect(out).toContain('Where is this computer?');
    });
  });

  /** A machine on which a Tilee is set up in the home network. */
  const setUp = (state = {}) => {
    const machine = new Machine(state);
    const { code, out } = machine.run([], HOME);
    expect(code, out).toBe(0);
    machine.change({ accounts: ['ann'], objects: { ...machine.state.objects, container: { 'board-ws-ann': { 'board.workspace': 'ann' } } } });
    machine.calls();
    return machine;
  };

  describe('changing how people get to it', () => {
    const NAME = ['2', '1', 'tilee.example.org', '', ''];
    const names = { 'tilee.example.org': ['8.8.8.8'] };

    it('stops the old way, starts the new one, and keeps what the operator added', () => {
      const machine = setUp({ names });
      fs.appendFileSync(path.join(machine.folder, '.env'), 'PASSKEYS=on\n');
      fs.writeFileSync(path.join(machine.folder, '.env'), machine.read('.env').replace(/^COMPOSE_FILE=.*$/m, 'COMPOSE_FILE=compose.yaml:compose/mail.yaml'));
      const { code, out } = machine.run(['setup'], NAME);
      expect(code, out).toBe(0);
      expect(machine.settings()).toMatchObject({ COMPOSE_FILE: 'compose.yaml:compose/proxy.yaml:compose/one-name.yaml:compose/mail.yaml', BOARD_HOST: 'tilee.example.org', PASSKEYS: 'on', ADMINS: 'ann' });
      expect(machine.settings().PUBLIC_ORIGIN).toBeUndefined();
      const calls = lines(machine);
      expect(calls.indexOf('docker compose --env-file .env.before down')).toBeLessThan(calls.indexOf('up --no-build'));
      expect(flowing(out)).toContain('Tilee is now at https://tilee.example.org (before: http://192.168.1.20:4400).');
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
      expect(flowing(out)).toContain('Tilee isn\'t set up on this computer yet.');
    });

    it('check: all is well, and a newer version is there', () => {
      const { code, out } = setUp().run(['check']);
      expect(code, out).toBe(0);
      expect(out).toContain('✓ The server runs (0.7.0)');
      expect(out).toContain('✓ New accounts get their workspace automatically');
      expect(out).toContain('✓ Tilee answers at http://192.168.1.20:4400');
      expect(out).toContain('! Version 9.9.9 is available. You get it with the command update');
    });

    it('check: says why there is no certificate, in the certificate authority\'s words', () => {
      const machine = new Machine({ names: { 'tilee.example.org': ['8.8.8.8'] } });
      expect(machine.run([], ['1', '2', '1', 'tilee.example.org', '', 'ann', '']).code).toBe(0);
      const log = [
        { level: 'info', msg: 'serving' },
        { level: 'error', error: 'HTTP 400', problem: { detail: '203.0.113.10: Timeout during connect\u001b[31m (likely firewall problem)' } },
      ];
      machine.change({ inside: false, caddy: true, log: log.map((entry) => JSON.stringify(entry)).join('\n') });
      const { code, out } = machine.run(['check'], [], { TILEE_LANGUAGE: 'de' });
      expect(code).toBe(1);
      expect(flowing(out)).toContain('✗ Für https://tilee.example.org gibt es noch kein Zertifikat, also kann niemand Tilee öffnen.');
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

    it('a link that was lost is made anew, for whoever set it up first of all', () => {
      const machine = setUp();
      expect(machine.run(['invite', 'bob']).code).toBe(0);
      const again = machine.run(['invite', 'bob']);
      expect(again.code, again.out).toBe(0);
      expect(lines(machine)).toContain('docker exec board-hub tilee-hub admin invite --handle bob --anew');
      expect(flowing(machine.run(['invite', 'ann']).out)).toContain('ann can\'t be invited. The name is taken');

      // Nobody has an account yet, and ann's own link, which the set-up showed, is gone.
      machine.change({ accounts: [], invited: ['ann'] });
      const { code, out } = machine.run([], ['1']);
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('is at http://192.168.1.20:4400. You have no account there yet. What next?');
      expect(out).toContain('Make my own account: ann');
      expect(flowing(out)).toContain('This link makes your account: open it and choose a password. Earlier links no longer work.');
      expect(out).toContain('/join#made-up');
      expect(machine.run([], ['1'], { TILEE_LANGUAGE: 'de' }).out).toContain('Mein eigenes Konto anlegen: ann');
      machine.change({ accounts: ['ann'] });
      expect(machine.run([], ['1']).out).not.toContain('Make my own account');
    });

    it('a server that cannot make a lost link anew yet is updated first', () => {
      const machine = setUp({ faults: ['anew'] });
      machine.change({ accounts: [], invited: ['ann'] });
      const stuck = machine.run([], ['1']);
      expect(stuck.code).toBe(1);
      expect(flowing(stuck.out)).toContain('Your link couldn\'t be made (see server.log). Try again.');
      machine.release('0.7.1');
      const { code, out } = machine.run([], ['2'], { TILEE_IMAGES: 'here' });
      expect(code, out).toBe(1);
      expect(flowing(out)).toContain('Your server needs an update first.');
      expect(flowing(out)).toContain('Updating from version 0.7.0 to 0.7.1.');
      machine.change({ faults: [] });
      const own = machine.run(['update'], [], { TILEE_IMAGES: 'here' });
      expect(own.code, own.out).toBe(0);
      expect(flowing(own.out)).toContain('This link makes your account');
    });

    it('ai: gives a person\'s OpenCode a key, and has the workspace take notice unless it is at work', () => {
      const machine = setUp();
      const { code, out } = machine.run(['ai', 'ann'], ['', 'sk or', 'sk-or-made-up']);
      expect(code, out).toBe(0);
      const calls = lines(machine);
      // The key is on no command line, where every program of the machine could read it.
      expect(calls.filter((call) => call.startsWith('ws '))).toEqual(['ws ann --as opencode /opt/board/runner/exec/board-opencode-login keep-key']);
      expect(calls.join('\n')).not.toContain('sk-or-made-up');
      expect(machine.state.typed).toBe('openrouter sk-or-made-up\n');
      expect(calls).toContain('docker restart board-ws-ann');
      expect(flowing(out)).toContain('OpenCode is connected for ann');
      machine.change({ busy: true });
      // What a provider wants beside a key OpenCode asks itself.
      expect(flowing(machine.run(['ai', 'ann'], ['6']).out)).toContain('The workspace is busy');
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

    describe('bringing a backup back', () => {
      /** With a backup that somebody made, the one before an update, and a part of one. */
      const backedUp = (state = {}) => {
        const machine = setUp();
        machine.change(state);
        for (const [folder, file] of [['backups/2026-12-30T020000Z', 'SHA256SUMS'], ['before-update/2026-12-31T101500Z', 'SHA256SUMS'], ['backups/2027-01-01T020000Z', 'board-hub-data.tar.gz']] as const) {
          fs.mkdirSync(path.join(machine.folder, folder), { recursive: true });
          fs.writeFileSync(path.join(machine.folder, folder, file), '');
        }
        lines(machine);
        return machine;
      };
      const steps = (machine: Machine) => lines(machine).filter((call) => /^(backup|copies|restore)\b/.test(call)).map((call) => call.replaceAll(`${machine.folder}/`, ''));

      it('asks which one, the newest first, and makes a backup of what is there before', () => {
        const machine = backedUp({ accounts: ['ann', 'dora'], backedUp: ['ann'] });
        const { code, out } = machine.run(['restore'], ['2', 'y']);
        expect(code, out).toBe(0);
        expect(flowing(out)).toContain('1 2026-12-31 10:15 UTC, before the last update 2 2026-12-30 02:00 UTC Number');
        expect(steps(machine)).toEqual(['backup before-restore.new --files', 'restore backups/2026-12-30T020000Z --yes']);
        expect(fs.existsSync(path.join(machine.folder, 'before-restore'))).toBe(true);
        expect(flowing(out)).toContain('These joined after the backup and have no account now: dora.');
        expect(flowing(out)).toContain('You can bring it back in the same way.');
      });

      it('changes nothing for who says no, and says so when it did not work', () => {
        const machine = backedUp();
        expect(machine.run(['restore'], ['1', '']).code).toBe(0);
        expect(steps(machine)).toEqual([]);
        machine.change({ faults: ['not restored'] });
        const { code, out } = machine.run(['restore'], ['1', 'y']);
        expect(code).toBe(1);
        expect(flowing(out)).toContain('Everything is as it was before.');
        expect(fs.readdirSync(machine.folder).filter((file) => file.startsWith('before-'))).toEqual(['before-update']);
        machine.change({ faults: ['restore broken off'] });
        expect(flowing(machine.run(['restore'], ['1', 'y']).out)).toContain('Bring it back again to finish.');
        machine.change({ faults: ['not all restored'] });
        expect(flowing(machine.run(['restore'], ['1', 'y']).out)).toContain('The backup is back, but not for everybody.');
      });

      it('goes on without a backup of what is there only for who says so', () => {
        const machine = backedUp({ faults: ['backup'] });
        expect(machine.run(['restore'], ['1', 'y', 'n']).code).toBe(0);
        expect(steps(machine)).toEqual([expect.stringMatching(/^backup /)]);
        const { code, out } = machine.run(['restore', '/mnt/usb/2026-12-30T020000Z'], ['y', 'y']);
        expect(code, out).toBe(0);
        expect(steps(machine).at(-1)).toBe('restore /mnt/usb/2026-12-30T020000Z --yes');
        expect(flowing(out)).not.toContain('What was there before is a backup now too');
      });

      it('takes a copy from another place as well', () => {
        const machine = setUp();
        expect(flowing(machine.run(['restore']).out)).toContain('There is no backup here yet.');
        machine.run(['copies'], ['1', '/mnt/usb/tilee', '', '']);
        machine.change({ copies: ['tilee-bbbbbb-2026-12-30T020000Z.tar.age'] });
        lines(machine);
        const { code, out } = machine.run(['restore'], ['1', 'y', 'its-key']);
        expect(code, out).toBe(0);
        expect(flowing(out)).toContain('1 2026-12-30 02:00 UTC, 5 MB, of another server, at /mnt/usb/tilee');
        expect(steps(machine)).toEqual(['copies list', 'copies fetch tilee-bbbbbb-2026-12-30T020000Z.tar.age backup-to-restore', 'backup before-restore.new --files', 'restore backup-to-restore --yes']);
        expect(machine.state.given).toBe('its-key\n');
        expect(fs.existsSync(path.join(machine.folder, 'backup-to-restore'))).toBe(false);
      });

      it('gives somebody who came after the backup their workspace again, when it is the same person', () => {
        const machine = setUp();
        machine.change({ objects: { container: { 'board-ws-dora': { 'board.workspace': 'dora' } }, volume: {}, network: {}, image: {} } });
        expect(machine.run(['invite', 'dora'], ['n']).code).toBe(1);
        const { code, out } = machine.run(['invite', 'dora'], ['y']);
        expect(code, out).toBe(0);
        expect(lines(machine)).toContain('docker exec board-hub tilee-hub admin invite --handle dora --take-listed');
      });
    });

    describe('copies in another place', () => {
      const nights = (machine: Machine) => lines(machine).filter((call) => call.startsWith('docker run --detach') && call.includes('--name board-copies '));

      it('a folder: tries it, shows the key, makes the first one, and has a container without a network make the rest', () => {
        const machine = setUp();
        const { code, out } = machine.run(['copies'], ['1', '/mnt/usb/tilee', '5', '']);
        expect(code, out).toBe(0);
        expect(out).toContain('made-up-key');
        const calls = lines(machine);
        expect(calls.filter((call) => call.startsWith('copies '))).toEqual(['copies set --folder /mnt/usb/tilee /mnt/usb/tilee --keep 5', 'copies now']);
        const run = calls.find((call) => call.includes('--name board-copies '))!;
        expect(run).toContain('--network none');
        expect(run).toContain('--restart unless-stopped');
        expect(run).toMatch(new RegExp(`--entrypoint ${machine.folder}/scripts/copies sha256:5 nightly$`));
        // The next release's program takes it over.
        machine.release('0.7.1');
        expect(machine.run(['update'], [], { TILEE_IMAGES: 'here' }).code).toBe(0);
        expect(nights(machine)).toHaveLength(1);
      });

      it('makes them also for whoever leaves the window at the key', () => {
        const machine = setUp();
        expect(machine.run(['copies'], ['1', '/mnt/usb/tilee', '5'], { TILEE_TALK: '1' }).code).toBe(1);
        expect(nights(machine)).toHaveLength(1);
      });

      it('on Docker Desktop for Windows a folder is where that has the drives', () => {
        const machine = setUp();
        machine.change({ desktop: true });
        machine.run(['copies'], ['1', 'D:\\Tilee copies', '', '']);
        expect(lines(machine)).toContain('copies set --folder /run/desktop/mnt/host/d/Tilee copies D:\\Tilee copies --keep 7');
      });

      it.each([
        ['Nextcloud', ['2', 'https://cloud.example.org/remote.php/dav/files/ann', 'ann', 'an-app-password', ''], ['cloud.example.org', 'Tilee Backups'], 'type = webdav\nvendor = nextcloud\nurl = https://cloud.example.org/remote.php/dav/files/ann\nuser = ann\npass = obscured-an-app-password\n'],
        ['Amazon', ['3', 's3.eu-central-1.amazonaws.com', 'bucket/tilee', 'AK', 's3cret'], ['s3.eu-central-1.amazonaws.com/bucket/tilee', 'bucket/tilee'], 'type = s3\nprovider = AWS\nendpoint = https://s3.eu-central-1.amazonaws.com\nregion = eu-central-1\naccess_key_id = AK\nsecret_access_key = s3cret\n'],
        ['Google', ['3', 'https://storage.googleapis.com', 'bucket', 'AK', 's3cret'], ['storage.googleapis.com/bucket', 'bucket'], 'type = s3\nprovider = GCS\nendpoint = https://storage.googleapis.com\naccess_key_id = AK\nsecret_access_key = s3cret\n'],
        ['Hetzner', ['3', 'fsn1.your-objectstorage.com', 'bucket', 'AK', 's3cret'], ['fsn1.your-objectstorage.com/bucket', 'bucket'], 'type = s3\nprovider = Hetzner\nendpoint = https://fsn1.your-objectstorage.com\nregion = fsn1\naccess_key_id = AK\nsecret_access_key = s3cret\n'],
      ])('%s: its sign-in goes to the script in no command', (_, typed, [name, folder], given) => {
        const machine = setUp();
        const { code, out } = machine.run(['copies'], [...typed, '3', '']);
        expect(code, out).toBe(0);
        const calls = lines(machine);
        expect(calls).toContain(`copies set ${name} ${folder} --keep 3`);
        expect(calls.join('\n')).not.toMatch(/s3cret|an-app-password/);
        expect(machine.state.given).toBe(`[place]\n${given}`);
      });

      it('anything else as rclone prints it; a place that does not work is said, and asked for again', () => {
        const machine = setUp();
        machine.change({ faults: ['no-place'] });
        const typed = ['4', '{"type":"drive"}', 'Google Drive', '', ''];
        const { code, out } = machine.run(['copies'], [...typed, 'y', ...typed, '']);
        expect(code, out).toBe(0);
        expect(flowing(out)).toContain('nothing can be kept there: 403 Forbidden');
        expect(machine.state.given).toBe('{"type":"drive"}\n');
        // Without a Tilee there is nothing to copy.
        expect(new Machine().run(['copies']).code).toBe(1);
      });

      it('one that is stopped has no backup, and a stop holds the nights too', () => {
        const machine = setUp();
        machine.change({ stopped: true });
        const { code, out } = machine.run(['copies'], ['1', '/mnt/usb/tilee', '', '']);
        expect(code).toBe(1);
        expect(flowing(out)).toContain('Tilee is stopped, so it can\'t be backed up.');
        expect(lines(machine).filter((call) => call.startsWith('copies '))).toEqual([]);
        machine.change({ stopped: false });
        expect(machine.run(['copies'], ['1', '/mnt/usb/tilee', '', '']).code).toBe(0);
        expect(JSON.parse(machine.run(['watch'], [], { TILEE_TALK: '1' }).out.split('\n')[0]!)).toMatchObject({ state: { copies: { place: '/mnt/usb/tilee', kept: 7 } } });
        machine.change({ objects: { container: { 'board-hub': {}, 'board-copies': { 'board.role': 'copies' } }, volume: {}, network: {}, image: {} } });
        lines(machine);
        expect(machine.run(['stop']).code).toBe(0);
        expect(lines(machine)).toContain('docker stop board-copies');
        expect(machine.run(['start']).code).toBe(0);
        expect(nights(machine)).toHaveLength(1);
      });

      it('later: another one now, the key, one back, and no more of them', () => {
        const machine = setUp();
        machine.run(['copies'], ['1', '/mnt/usb/tilee', '', '']);
        fs.writeFileSync(path.join(machine.folder, 'copies/state.json'), JSON.stringify({ place: '/mnt/usb/tilee', kept: 7, failed: { at: '2026-12-31T02:00:00Z', why: 'is the disk connected?' } }));
        lines(machine);
        expect(machine.run(['copies', 'now']).code).toBe(0);
        expect(lines(machine)).toContain('copies now');
        const shown = machine.run(['copies'], ['2']).out;
        expect(flowing(shown)).toContain('Every night a copy goes to /mnt/usb/tilee. The last one failed (is the disk connected?).');
        expect(shown).toContain('made-up-key');

        machine.change({ copies: ['tilee-aaaaaa-2026-12-30T020000Z.tar.age', 'tilee-bbbbbb-2026-12-31T020000Z.tar.age'] });
        // The newest first.
        expect(machine.run(['copies'], ['3', '2']).code).toBe(0);
        expect(lines(machine)).toContain(`copies fetch tilee-aaaaaa-2026-12-30T020000Z.tar.age ${machine.folder}/copy-to-take`);
        const { out } = machine.run(['copies'], ['3', '1', 'its-key', '/home/ann/Tilee Backups/1.tar'], { TILEE_TALK: '1' });
        expect(machine.state.given).toBe('its-key\n');
        expect(out).toContain('"kind":"take","text":"copy-to-take"');
        expect(out).toContain('The copy is in /home/ann/Tilee Backups/1.tar');
        expect(fs.existsSync(path.join(machine.folder, 'copy-to-take'))).toBe(false);

        lines(machine);
        const off = machine.run(['copies'], ['5']);
        expect(off.out).toContain('made-up-key');
        const calls = lines(machine);
        expect(calls).toContain('docker rm --force board-copies');
        expect(calls.filter((call) => call.includes('--detach'))).toEqual([]);
        // Whoever deletes it all gets the key once more.
        expect(machine.run(['remove'], ['1', 'no']).out).toContain('made-up-key');
      });
    });

    it('the menu does the same as the commands', () => {
      const machine = setUp();
      const { code, out } = machine.run([], ['3', 'ann']);
      expect(code, out).toBe(0);
      expect(out).toContain('Your Tilee 0.7.0 is at http://192.168.1.20:4400.');
      expect(out).toContain('/reset#made-up');
      expect(machine.run([], ['11']).code).toBe(0);
    });

    it('knows no other commands, and names its own', () => {
      const { code, out } = setUp().run(['uninstall']);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('The commands: setup, address, check, invite, password, suspend, unsuspend, ai, set, stop, start, restart, update, backup, restore, copies, remove, shell.');
    });
  });

  describe('just the chat', () => {
    /** Just the chat, at home, only in the home network, as ann. */
    const CHAT = ['2', '1', '4', '', 'ann', ''];
    const chatOnly = (state = {}) => {
      const machine = new Machine(state);
      const { code, out } = machine.run([], CHAT);
      expect(code, out).toBe(0);
      machine.change({ accounts: ['ann'] });
      return { machine, out: flowing(out), calls: lines(machine) };
    };

    it('is set up with the server alone: nothing that makes workspaces is fetched, asked for or started', () => {
      const { machine, out, calls } = chatOnly();
      expect(calls).toContain('official-build get hub');
      const settings = machine.settings();
      expect(settings).toMatchObject({ BOARDS: 'off', ADMINS: 'ann', PUBLIC_ORIGIN: 'http://192.168.1.20:4400' });
      expect(Object.keys(settings).filter((name) => name.startsWith('PROVISION_') || name === 'PROVISIONER_SOCKET')).toEqual(['PROVISION_SUBNETS']);
      expect(out).toContain('The chat still needs an AI. Choose it on the page, in Settings, Server AI.');
      expect(out).not.toMatch(/which AI you use|OpenCode/);
    });

    it('asks for no second name for tiles, and keeps the answer while the questions come once more', () => {
      const machine = new Machine({ address: '8.8.4.4', names: { 'tilee.example.org': ['8.8.4.4'] } });
      const { code, out } = machine.run([], ['2', '2', '1', 'tilee.example.org', 'ann', 'n', '', '2', '1', 'tilee.example.org', 'ann', '']);
      expect(code, out).toBe(0);
      expect(out).not.toMatch(/tiles at|second name/);
      expect(machine.settings()).toMatchObject({ BOARDS: 'off', BOARD_HOST: 'tilee.example.org' });
    });

    it('is checked and updated without what it does not have', () => {
      const { machine } = chatOnly();
      const check = machine.run(['check']);
      expect(check.code, check.out).toBe(0);
      expect(check.out).toContain('✓ This Tilee has only the chat, no boards');
      machine.release('0.7.1');
      machine.calls();
      const { code, out } = machine.run(['update']);
      expect(code, out).toBe(0);
      expect(lines(machine).filter((call) => /^(official-build|up|update-workspaces)/.test(call))).toEqual(['official-build get hub', 'up --no-build']);
    });

    it.each([
      ['a command', ['set', 'BOARDS=on'], []],
      ['the menu', [], ['4']],
    ])('gets boards later with %s: what they need is fetched, and then the server starts with it', (_, command, typed) => {
      const { machine } = chatOnly();
      const { code, out } = machine.run(command, typed);
      expect(code, out).toBe(0);
      expect(lines(machine).filter((call) => /^(official-build|up)/.test(call))).toEqual(['official-build get hub provisioner workspace', 'up --no-build']);
      const settings = machine.settings();
      expect(settings).toMatchObject({ PROVISIONER_SOCKET: '/run/board-provision/hub.sock', PROVISION_SLEEP: 'on', PROVISION_REMOVE: 'on' });
      expect(settings.BOARDS).toBeUndefined();
      expect(settings.PROVISION_MEMORY_BUDGET).toMatch(/^\d+m$/);
      expect(flowing(out)).toContain('Boards are available now');
      // People have something there from now on.
      const before = machine.read('.env');
      const back = machine.run(['set', 'BOARDS=off']);
      expect(back.code).toBe(1);
      expect(flowing(back.out)).toContain('You can add boards, but you can\'t remove them again');
      expect(machine.read('.env')).toBe(before);
    });

    it('stays as it is when the boards cannot be fetched', () => {
      const { machine } = chatOnly();
      const before = machine.read('.env');
      machine.change({ faults: ['signature'] });
      expect(machine.run(['set', 'BOARDS=on']).code).toBe(1);
      expect(machine.read('.env')).toBe(before);
      expect(lines(machine)).not.toContain('up --no-build');
    });

    it('has no AI for one person alone, and says where the one for everybody is chosen', () => {
      const { machine } = chatOnly();
      const { code, out } = machine.run(['ai', 'ann']);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('with one AI for everybody');
    });
  });

  describe('stopping it, and its settings', () => {
    /** A Tilee on a name of its own, with ann, who runs it, and ben. */
    const running = (more: Parameters<Machine['change']>[0] = {}) => {
      const machine = new Machine({ names: { 'tilee.example.org': ['8.8.8.8'] } });
      expect(machine.run([], ['1', '1', '2', 'tilee.example.org', 'ann', '']).code).toBe(0);
      const workspace = (handle: string) => ({ [`board-ws-${handle}`]: { 'board.workspace': handle, 'board.provisioned': 'main' } });
      machine.change({ accounts: ['ann', 'ben'], objects: { container: { 'board-hub': { 'com.docker.compose.project.working_dir': machine.folder }, ...workspace('ann'), ...workspace('ben') }, volume: {}, network: {}, image: {} }, asleep: ['board-ws-ben'], ...more });
      machine.calls();
      return machine;
    };

    it('stops the part that would wake a workspace first, and starts again only the workspaces that ran', () => {
      const machine = running();
      const { code, out } = machine.run(['stop']);
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('Tilee is stopped. Nobody can open it until you start it again.');
      expect(lines(machine).filter((call) => / stop/.test(call))).toEqual(['docker stop board-provisioner', 'docker stop board-ws-ann', 'docker compose stop']);
      // Stopped twice, it still knows which ran.
      machine.change({ asleep: ['board-ws-ben', 'board-ws-ann'] });
      expect(machine.run(['stop']).code).toBe(0);
      machine.calls();
      expect(machine.run(['start']).code).toBe(0);
      expect(lines(machine).filter((call) => /^up| start /.test(call))).toEqual(['up --no-build', 'docker start board-ws-ann']);
      expect(machine.run(['restart']).code).toBe(0);
      expect(lines(machine).filter((call) => /^up| (start|stop)( |$)/.test(call))).toEqual(['docker stop board-provisioner', 'docker stop board-ws-ann', 'docker compose stop', 'up --no-build', 'docker start board-ws-ann']);
    });

    it('changes the settings it is given, and starts the server with them', () => {
      const machine = running();
      const { code, out } = machine.run(['set', 'APP_NAME=Our Tilee', 'ADMINS=ann,ben', 'MAX_WORKSPACES=12', 'PROVISION_MEMORY_BUDGET=1536m', 'PASSKEYS=on', 'SERVERS=on']);
      expect(code, out).toBe(0);
      expect(machine.settings()).toMatchObject({ APP_NAME: '"Our Tilee"', ADMINS: 'ann,ben', MAX_WORKSPACES: '12', PROVISION_MAX_WORKSPACES: '12', PROVISION_MEMORY_BUDGET: '1536m', PASSKEYS: 'on', SERVERS: 'on', BOARD_HOST: 'tilee.example.org' });
      expect(lines(machine)).toContain('up --no-build');
      expect(fs.existsSync(path.join(machine.folder, '.env.before'))).toBe(false);
      // The name is Tilee again.
      expect(machine.run(['set', 'APP_NAME=']).code).toBe(0);
      expect(machine.settings().APP_NAME).toBeUndefined();
    });

    it.each([
      ['no setting of these', 'COMPOSE_FILE=other.yaml', 'There is no setting COMPOSE_FILE here.'],
      ['a name that Compose would read as more', 'APP_NAME=$HOME', 'The name can have at most 40 characters'],
      ['nobody who runs it', 'ADMINS= , ', 'This Tilee needs at least one admin.'],
      ['somebody who is not here', 'ADMINS=ann,carl', 'Nobody here has the username carl.'],
      ['no place', 'MAX_WORKSPACES=0', 'from 1 to 999'],
      ['too little memory for any workspace', 'PROVISION_MEMORY_BUDGET=512m', 'The memory for workspaces is from 1536m'],
      ['more memory than there is', 'PROVISION_MEMORY_BUDGET=9999999m', 'The memory for workspaces is from 1536m'],
      ['a switch in between', 'PAGES=maybe', 'PAGES can only be on or off.'],
      ['no value', 'PAGES', 'Write a setting as NAME=value'],
    ])('changes nothing for %s', (_, setting, words) => {
      const machine = running();
      const before = machine.read('.env');
      const { code, out } = machine.run(['set', 'MAILBOXES=on', setting]);
      expect(code).toBe(1);
      expect(flowing(out)).toContain(words);
      expect(machine.read('.env')).toBe(before);
      expect(lines(machine)).not.toContain('up --no-build');
    });

    it('goes back to the settings before when the server does not start with the new ones', () => {
      const machine = running({ faults: ['up'] });
      const before = machine.read('.env');
      expect(machine.run(['set', 'MAILBOXES=on']).code).toBe(1);
      expect(machine.read('.env')).toBe(before);
      expect(lines(machine).filter((call) => call === 'up --no-build')).toHaveLength(2);
    });

    it('only keeps them while the server is stopped', () => {
      const machine = running({ stopped: true });
      const { code, out } = machine.run(['set', 'MAILBOXES=on']);
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('It applies from the next start.');
      expect(machine.settings().MAILBOXES).toBe('on');
      expect(lines(machine)).not.toContain('up --no-build');
    });

    it('switches off what the way to it does not allow, and does not switch it on there', () => {
      const machine = running();
      expect(machine.run(['set', 'PASSKEYS=on', 'MCP=on', 'SERVERS=on', 'PAGES=on']).code).toBe(0);
      expect(machine.run(['setup'], ['1', '4', '', '']).code).toBe(0);
      expect(machine.settings()).toMatchObject({ PUBLIC_ORIGIN: 'http://192.168.1.20:4400', PAGES: 'on' });
      expect(Object.keys(machine.settings()).filter((name) => ['PASSKEYS', 'MCP', 'SERVERS'].includes(name))).toEqual([]);
      expect(flowing(machine.run(['set', 'PASSKEYS=on']).out)).toContain('PASSKEYS only works if Tilee has a name and is encrypted.');
      // This machine alone counts as encrypted, as in a browser.
      expect(machine.run(['setup'], ['1', '5', '']).code).toBe(0);
      expect(machine.run(['set', 'PASSKEYS=on', 'MCP=on']).code).toBe(0);
      expect(machine.run(['set', 'SERVERS=on']).code).toBe(1);
    });

    it('locks somebody out and lets them in again, but nobody who runs it', () => {
      const machine = running();
      expect(flowing(machine.run(['suspend', 'ben']).out)).toContain('ben is suspended');
      expect(machine.state.suspended).toEqual(['ben']);
      expect(flowing(machine.run(['unsuspend', 'ben']).out)).toContain('ben can sign in again');
      expect(machine.state.suspended).toEqual([]);
      const { code, out } = machine.run(['suspend', 'ann']);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('ann is an admin of this Tilee.');
      expect(machine.run(['suspend', 'carl']).code).toBe(1);
      expect(flowing(machine.run(['suspend']).out)).toContain('Whom?');
    });
  });

  describe('deleting it', () => {
    const REMOVE = ['remove'];
    const wsOf = (handle: string, machine = 'main') => ({ 'board.workspace': handle, 'board.provisioned': machine });
    /** What such a server has in Docker, beside what is somebody else's there. */
    const full = (state = {}) => {
      const machine = setUp(state);
      const own = { 'com.docker.compose.project.working_dir': machine.folder };
      const ours = {
        container: { 'board-hub': own, 'board-extra-1': own, 'board-provisioner': { 'board.role': 'provisioner' }, 'board-copies': { 'board.role': 'copies' }, 'board-ws-ann': wsOf('ann'), 'board-ws-bob': { 'board.workspace': 'bob' } },
        volume: {
          'board-hub-data': {}, 'board-provision': {}, 'board-provisioner-state': {}, 'board-provisioner-token': {}, 'board-tailscale': {}, 'board-caddy-data': {},
          'board-ws-ann-repo': wsOf('ann'), 'board-ws-ann-home': wsOf('ann'), 'board-ws-ann-db': wsOf('ann'), 'board-ws-ann-files': wsOf('ann'), 'board-ws-gone-files': wsOf('gone'),
          'board-aside-ann-repo': { 'board.aside': 'ann' },
        },
        network: { 'board-hub-net': {}, 'board-ws-ann': wsOf('ann') },
        image: {
          'board-hub:latest': {}, 'board-provisioner:latest': {}, 'board-workspace:latest': {}, 'ghcr.io/andretheile/tilee-hub:0.6.9': {}, 'ghcr.io/andretheile/tilee-hub:0.6.8': {},
          [`ghcr.io/andretheile/tilee-workspace@sha256:${'7'.repeat(64)}`]: {}, 'caddy:2.11-alpine': {},
        },
      };
      const others = {
        container: { nextcloud: {}, 'board-ws-thea': wsOf('thea', 'second'), 'tilee-try-ws-ann': wsOf('ann'), 'other-hub': { 'com.docker.compose.project.working_dir': '/srv/other' } },
        volume: { photos: {}, 'board-ws-thea-db': wsOf('thea', 'second'), 'board-ws-notes': {}, 'try-ann-db': wsOf('ann') },
        network: { 'board-ws-thea': wsOf('thea', 'second'), home: {} },
        image: { 'nextcloud:32': {}, 'tilee-try:latest': {}, 'board-games:latest': {} },
      };
      const both = (kind: keyof typeof ours) => ({ ...ours[kind], ...others[kind] });
      machine.change({ objects: { container: both('container'), volume: both('volume'), network: both('network'), image: both('image') } });
      return { machine, others };
    };

    it('takes all that is this server\'s and nothing else, and its own folder last', () => {
      const { machine, others } = full();
      const { code, out } = machine.run(REMOVE, ['1', 'delete']);
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('the boards, files, chats and tiles of everybody (ann)');
      expect(flowing(out)).toContain('Your Tilee is deleted.');
      expect(machine.state.objects).toEqual(others);
      const calls = lines(machine);
      // The provisioner would make a workspace anew.
      expect(calls.findIndex((call) => call.startsWith('docker container stop') && call.endsWith('board-provisioner'))).toBeLessThan(calls.findIndex((call) => call.startsWith('docker container rm')));
      expect(calls.at(-1)).toMatch(/^docker run --detach --rm --pull never --network none .* sh tilee$/);
      expect(flowing(out)).toContain('To delete this program too, run: docker image rm ghcr.io/andretheile/tilee-server');
    });

    it.each([
      ['whoever wants a backup first', ['2']],
      ['whoever keeps it', ['3']],
      ['whoever presses Enter alone', ['']],
      ['anything but the word', ['1', 'yes']],
      ['no word at all', ['1', '']],
    ])('deletes nothing for %s', (_, typed) => {
      const { machine } = full();
      const before = machine.state.objects;
      const { code, out } = machine.run(REMOVE, typed);
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('Nothing was deleted.');
      expect(machine.state.objects).toEqual(before);
      expect(lines(machine).filter((call) => /docker (run|compose|container (rm|stop))/.test(call))).toEqual([]);
    });

    it('says so when some of it stays, for another try', () => {
      const { machine } = full();
      machine.change({ faults: ['stays board-hub-data'] });
      const { code, out } = machine.run(REMOVE, ['1', 'delete']);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('Some of it is still there. Try again.');
      expect(lines(machine).some((call) => call.startsWith('docker run'))).toBe(false);
      // The menu still offers it.
      expect(fs.existsSync(path.join(machine.folder, '.ready'))).toBe(true);
    });

    const talking = { TILEE_TALK: '1', TILEE_BRINGS_AI: '1', TILEE_LANGUAGE: 'de' };
    it('in a window: backs up first, has the model deleted, and leaves the last image to the installer', () => {
      const { machine, others } = full({ computers: ["Ann's PC", ''] });
      const { code, out } = machine.run([], ['11', '1', '/home/ann/Tilee Backups/1.tar', 'löschen', 'y'], talking);
      expect(code, out).toBe(0);
      const events = out.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(events.filter((event) => event.type === 'question').map((event) => event.kind)).toEqual(['choose', 'choose', 'take', 'text', 'ai']);
      expect(events.find((event) => event.kind === 'ai')).toMatchObject({ text: 'remove', server: 'http://192.168.1.20:4400' });
      expect(events.at(-1)).toEqual({ type: 'gone' });
      expect(out).not.toContain("Ann's PC");
      expect(machine.state.objects).toEqual(others);
    });

    it.each([
      ['a backup that nobody took', ['11', '1', '']],
      ['a model that would stay', ['11', '2', 'löschen', '', 'n']],
    ])('in a window: deletes nothing after %s', (_, typed) => {
      const { machine } = full({ computers: ["Ann's PC"] });
      const before = machine.state.objects;
      const { code, out } = machine.run([], typed, talking);
      expect(code, out).toBe(1);
      expect(machine.state.objects).toEqual(before);
    });

    it.each([
      ['that is another one', 'elsewhere', ["Ann's PC"], "Die KI lief auf: Ann's PC."],
      ['there are more than this one', 'y', ["Ann's PC\nStudio\nLoft", 'Studio\nLoft'], 'Die KI lief auf: Studio, Loft.'],
    ])('in a window: names the computers that still have a model when %s', (_, answers, computers, says) => {
      const { machine, others } = full({ computers });
      const { code, out } = machine.run([], ['11', '2', 'löschen', answers], talking);
      expect(code, out).toBe(0);
      expect(out).toContain(says);
      expect(machine.state.objects).toEqual(others);
    });

    it('through the tunnel: takes the machine out of its account, and says what is left to do there', () => {
      const machine = new Machine();
      expect(machine.run([], ['1', '1', '1', 'ann', '']).code).toBe(0);
      machine.change({ objects: { container: { 'board-tailscale': { 'com.docker.compose.project.working_dir': machine.folder } }, volume: {}, network: {}, image: {} } });
      const { code, out } = machine.run(REMOVE, ['1', 'DELETE']);
      expect(code, out).toBe(0);
      expect(lines(machine)).toContain('docker exec board-tailscale tailscale logout');
      expect(flowing(out)).toContain('open https://login.tailscale.com/admin/machines, press the three dots beside "tilee" and choose "Remove".');
    });
  });

  // With TILEE_TALK=1, for the installer's window (crates/installer).
  describe('speaking with a program', () => {
    interface Said { type: string; text?: string; kind?: string; default?: string; answers?: string[]; url?: string; picture?: string; pictures?: string[]; steps?: string[]; parts?: string[]; of?: string }
    const said = (out: string) => out.trim().split('\n').map((line) => JSON.parse(line) as Said);
    const talking = { TILEE_TALK: '1' };

    it('says everything as lines of JSON, and takes the same answers', () => {
      const machine = new Machine();
      const { code, out } = machine.run([], ['1', '1', 'ann', ''], { ...talking, TILEE_LANGUAGE: 'de', TILEE_PERSON: 'Ann Example' });
      expect(code, out).toBe(0);
      const events = said(out);
      const questions = events.filter((event) => event.type === 'question');
      expect(questions[0]).toMatchObject({ kind: 'choose', text: 'Was möchtest du einrichten?', default: '1', answers: [expect.stringMatching(/^Chat und Boards: /), expect.stringMatching(/^Nur der Chat: /)] });
      // Whoever clicks is at home, and what they are called there is a good guess. Before Tailscale's own pages take over, it
      // is explained what they are for.
      expect(questions[1]).toMatchObject({ kind: 'choose', text: 'Wie kommen alle zu deinem Tilee?', default: '1', answers: [expect.stringMatching(/^Von überall, durch den Tunnel/), expect.stringMatching(/Router/), expect.stringMatching(/^Nur in deinem Heimnetz, verschlüsselt/), expect.stringMatching(/^Nur in deinem Heimnetz, unverschlüsselt/), expect.stringMatching(/^Nur auf diesem Rechner/)] });
      expect(questions[2]?.default).toBe('annexample');
      expect(questions.map((question) => question.kind)).toEqual(['choose', 'choose', 'text', 'next']);
      const explained = events.findIndex((event) => event.type === 'explain');
      expect(events[explained]).toMatchObject({ of: 'tailscale', pictures: [expect.any(String), expect.any(String), expect.any(String)], steps: expect.arrayContaining([expect.stringContaining('Connect')]) });
      expect(explained).toBeLessThan(events.findIndex((event) => event.type === 'link'));
      expect(events.find((event) => event.type === 'wait')).toMatchObject({ text: 'Deine Adresse wird eingerichtet. Das dauert 10 bis 20 Minuten', parts: ['✓ Tilee läuft auf diesem Rechner', '✓ Der Name ist im Internet bekannt', '✓ Die Server von Tailscale lassen alle herein: 3 von 3'] });
      expect(events.filter((event) => event.type === 'waited')).toHaveLength(1);
      // Tailscale's own words are left out, but for its link.
      expect(events.filter((event) => event.type === 'link')).toEqual([
        { type: 'link', url: 'https://login.example.org/a/1', picture: '[a picture]' },
        { type: 'link', url: 'https://tilee.example.org/join#made-up', picture: '[a picture]' },
      ]);
      const steps = events.filter((event) => ['step', 'done', 'failed'].includes(event.type));
      expect(steps.map((event) => event.type).join(' ')).toMatch(/^(step done ?)+$/);
      // A window has no commands to type.
      const words = events.map((event) => event.text ?? '').join('\n');
      expect(words).toContain('OpenCode nimmt Schlüssel vieler Anbieter');
      expect(words).not.toMatch(/Befehl|shell|docker run/);
      expect(machine.settings().BOARD_HOST).toBe('tilee.example.ts.net');
    });

    it('a step that fails ends with the last words of its program, and every character stays harmless', () => {
      const machine = new Machine({ faults: ['up'] });
      const { code, out } = machine.run([], ['1', '4', 'ann'], talking);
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

    it('says which stage of the setting up begins', () => {
      const stages = (typed: string[], env: Record<string, string> = {}) => said(new Machine().run([], typed, { ...talking, ...env }).out).filter((event) => event.type === 'stage').map((event) => event.of);
      expect(stages(['1', '1', 'ann', ''])).toEqual(['what', 'way', 'person', 'tunnel', 'start', 'account']);
      expect(stages(['1', '5', 'ann', ''], { TILEE_BRINGS_AI: '1' })).toEqual(['what', 'way', 'person', 'ai', 'start', 'account']);
    });

    describe('watching it', () => {
      const states = (out: string) => said(out).filter((event) => event.type === 'state').map((event) => (event as unknown as { state: Record<string, unknown> }).state);

      it('says how it is at once, and again when something has changed, until nobody listens', () => {
        const machine = new Machine({ names: { 'tilee.example.ts.net': ['203.0.113.1'] }, tunnel: { running: false, name: 'tilee.example.ts.net', expiry: '2027-06-26T10:00:00Z', open: [], refuses: 0 } });
        expect(machine.run([], ['1', '1', '1', 'ann', '']).code).toBe(0);
        const models = [{ name: 'Glimmer-30B', on: 'computer' }];
        machine.change({ accounts: ['ben'], models, asleep: ['board-ws-ben'], objects: { container: { 'board-hub': { 'com.docker.compose.project.working_dir': machine.folder }, 'board-ws-ben': { 'board.workspace': 'ben' } }, volume: {}, network: {}, image: {} } });
        // An empty line has it look anew, and the way in from outside is looked at meanwhile.
        const { code, out } = machine.run(['watch'], ['', ''], talking, false, 3);
        expect(code, out).toBe(0);
        const all = states(out);
        expect(all[0]).toMatchObject({
          version: '0.7.0', url: 'https://tilee.example.ts.net', picture: '[a picture]', way: 'tailscale', runs: 'yes', makes: true, ends: '2027-06-26', awaits: 'ann',
          people: [{ handle: 'ben', is: 'person', state: 'active' }], workspaces: { ben: 'exited' }, models, disk: { free: expect.any(Number), size: expect.any(Number) }, memory: { free: expect.any(Number), size: expect.any(Number) },
          settings: { ADMINS: 'ann' }, cannot: [], copies: { place: '', kept: 7 }, logs: ['board-hub', 'board-provisioner', 'board-tailscale', 'board-ws-ben', 'server.log'],
        });
        expect(all.at(-1)).toMatchObject({ newest: '9.9.9', reached: 'yes' });
        // Nothing is said while all is as before. The machine's free memory can go and come back meanwhile, though.
        const texts = all.map((state) => JSON.stringify(state));
        expect(texts.filter((text, n) => text === texts[n - 1])).toEqual([]);
      });

      it('asks only which containers there are while nothing happens', () => {
        const machine = setUp();
        expect(states(machine.run(['watch'], [], talking, false, 12).out).at(-1)).toMatchObject({ runs: 'yes', newest: '9.9.9' });
        const calls = machine.calls().map((call) => call.args.join(' '));
        const times = (what: RegExp) => calls.filter((call) => what.test(call)).length;
        // After each pause, and when it has heard what the newest version is and whether somebody gets in.
        expect(times(/^container ls --all --format /)).toBeGreaterThanOrEqual(3);
        expect(times(/^container ls --all --format /)).toBeLessThanOrEqual(5);
        expect(times(/ tilee-hub admin users /)).toBe(1);
      });

      it('ends only when the container that looks at the address is gone, which else would stay', () => {
        const machine = setUp();
        machine.change({ looks: 'slowly' });
        expect(machine.run(['watch'], [], talking, false, 1).code).toBe(0);
        expect(machine.state.looks).toBe('done');
      });

      it('of one that is stopped, says what can be known, and what this way does not allow', () => {
        const machine = new Machine();
        expect(machine.run([], HOME).code).toBe(0);
        machine.change({ stopped: true });
        const { out } = machine.run(['watch'], [], talking);
        // Nobody has a workspace there yet, which is no fault.
        expect(out).not.toContain('Something unexpected');
        const [state] = states(out);
        expect(state).toMatchObject({ runs: 'stopped', way: 'home', url: 'http://192.168.1.20:4400', reached: '', awaits: '', cannot: ['PASSKEYS', 'MCP', 'SERVERS'] });
        expect(state).not.toHaveProperty('people');
      });

      it('knows the people of a server that is older than this program, and nothing before there is one', () => {
        const machine = new Machine();
        expect(states(machine.run(['watch'], [], talking).out)).toMatchObject([{ version: '', runs: '' }]);
        expect(machine.run([], HOME).code).toBe(0);
        machine.change({ accounts: ['ann'], faults: ['--json'] });
        const [state] = states(machine.run(['watch'], [], talking).out);
        expect(state).toMatchObject({ people: [{ handle: 'ann', is: 'person', state: 'active' }] });
        expect(state).not.toHaveProperty('models');
      });
    });

    it('the menu has no shell, and the end of the answers is the end', () => {
      const machine = setUp();
      const { code, out } = machine.run([], [], talking);
      expect(code).toBe(1);
      const [menu] = said(out);
      expect(menu).toMatchObject({ kind: 'choose', text: 'Your Tilee 0.7.0 is at http://192.168.1.20:4400. What next?' });
      expect(menu?.answers).toHaveLength(10);
      const connected = said(machine.run([], ['4', 'ann', '6', 'No such', 'groq', 'gsk-made-up'], talking).out);
      expect(connected.filter((event) => event.kind === 'secret')).toHaveLength(1);
      expect(machine.state.typed).toMatch(/^groq /);
    });

    it('the menu of a later release has the update first, and nothing that the server cannot do yet', () => {
      const machine = setUp();
      machine.release('0.7.1');
      const [menu] = said(machine.run([], [], { ...talking, TILEE_BRINGS_AI: '1' }).out);
      expect(menu?.text).toBe('Your Tilee 0.7.0 is at http://192.168.1.20:4400. Version 0.7.1 is available. What next?');
      expect(menu?.answers?.[0]).toBe('Update it');
      expect(menu?.answers?.filter((answer) => answer === 'Update it')).toHaveLength(1);
      expect(menu?.answers).toContain('Remove Tilee completely');
      expect(menu?.answers).not.toContain('This computer as the AI');
      const { code, out } = machine.run([], ['1'], { TILEE_IMAGES: 'here' });
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('Updating from version 0.7.0 to 0.7.1.');
      expect(said(machine.run([], [], { ...talking, TILEE_BRINGS_AI: '1' }).out)[0]?.answers).toContain('This computer as the AI');
    });

    it('a backup of the person comes back out of their folder, as the program brings it', () => {
      const machine = setUp();
      const { code, out } = machine.run(['restore', 'Tilee 2026-12-30.tar'], ['y', 'y'], talking);
      expect(code, out).toBe(0);
      expect(said(out).find((event) => event.kind === 'give')?.text).toBe('Tilee 2026-12-30.tar');
      expect(lines(machine)).toContain(`restore ${machine.folder}/backup-to-restore --yes`);
      // It said itself why it could not.
      expect(machine.run(['restore', 'Tilee 2026-12-30.tar'], ['y', ''], talking).code).toBe(1);
      expect(lines(machine).filter((call) => /^(backup|restore) /.test(call))).toEqual([]);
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

    describe('the AI on this computer', () => {
      const brings = { ...talking, TILEE_BRINGS_AI: '1' };
      interface Asks { kind?: string; text?: string; version?: string; model?: string; code?: string }
      const asked = (out: string) => (said(out) as Asks[]).filter((event) => event.kind === 'ai').map(({ text, version, model, code }) => [text, version, model, code]);

      it('is asked for with the other questions, and connected once the server runs', () => {
        const machine = new Machine();
        const { code, out } = machine.run([], ['1', '4', 'ann', 'Qwen3.5-9B', 'y'], brings);
        expect(code, out).toBe(0);
        expect(asked(out)).toEqual([['offer', '0.7.0', undefined, undefined], ['connect', '0.7.0', 'Qwen3.5-9B', 'https://tilee.example.org/computer/s3cret']]);
        const events = said(out).map((event) => event.text ?? '');
        const at = (words: string) => events.findIndex((text) => text.startsWith(words));
        expect(at('The AI: Qwen3.5-9B, on this computer.')).toBeGreaterThan(0);
        expect(at('Is that right?')).toBe(-1);
        expect(at('Tilee runs. This link')).toBeGreaterThan(events.indexOf('connect'));
        expect(events.join('\n')).toContain('Nobody has to connect an AI.');
        expect(lines(machine)).toContain('docker exec board-hub tilee-hub admin model-computer');
      });

      it.each([
        ['whoever wants none or has no card for it', [''], ['offer'], '1'],
        ['an answer that is no name of a model', ['$(id)'], ['offer'], '1'],
        ['a program that cannot do it', [], [], ''],
      ])('is left out for %s', (_, typed, calls, TILEE_BRINGS_AI) => {
        const machine = new Machine();
        const { code, out } = machine.run([], ['1', '4', 'ann', ...typed], { ...talking, TILEE_BRINGS_AI });
        expect(code, out).toBe(0);
        expect(out).toContain('OpenCode takes a key');
        expect(lines(machine)).not.toContain('docker exec board-hub tilee-hub admin model-computer');
        expect(asked(out).map(([what]) => what)).toEqual(calls);
      });

      it('hears that it is for the chat alone, where nobody has an AI of their own', () => {
        const machine = new Machine();
        const { code, out } = machine.run([], ['2', '3', 'ann', 'Qwen3.5-9B', 'y'], brings);
        expect(code, out).toBe(0);
        expect(said(out).find((event) => event.kind === 'ai')).toMatchObject({ text: 'offer', of: 'chat' });
        expect(out).toContain("This computer's AI answers in the chat");
      });

      it('starts nothing when somebody goes back to the start from there', () => {
        const machine = new Machine();
        expect(machine.run([], ['1', '4', 'ann'], brings).code).toBe(1);
        expect(lines(machine)).not.toContain('up --no-build');
      });

      it.each([['the computer', {}], ['the server', { faults: ['model-computer'] }]])('does not hold up the way in when %s fails', (_, state) => {
        const { code, out } = new Machine(state).run([], ['1', '4', 'ann', 'Qwen3.5-9B', ''], { ...brings, TILEE_LANGUAGE: 'de' });
        expect(code, out).toBe(0);
        expect(out).toContain('Versuche es noch einmal mit „Dieser Rechner als KI“.');
        expect(out).toContain('/join#made-up');
      });

      it('is set up and taken away without the menu too, and only where a program can do it', () => {
        const machine = new Machine({ computers: ["Ann's PC", ''] });
        expect(machine.run([], ['1', '5', 'ann', '', ''], talking).code).toBe(0);
        expect(said(machine.run(['computer', 'set'], ['Glimmer-4B', 'y'], brings).out).filter((event) => event.type === 'question').map((event) => event.text)).toEqual(['choose', 'connect']);
        expect(said(machine.run(['computer', 'remove'], ['y'], brings).out).filter((event) => event.type === 'question').map((event) => event.text)).toEqual(['remove']);
        expect(machine.run(['computer', 'set'], [], talking).code).toBe(1);
      });

      it('comes and goes with the menu too', () => {
        const machine = setUp();
        const comes = machine.run([], ['4', '1', 'Qwen3.5-4B', 'y'], brings);
        expect(comes.code, comes.out).toBe(0);
        expect(said(comes.out)[0]?.answers).toHaveLength(11);
        expect(asked(comes.out).map(([what]) => what)).toEqual(['choose', 'connect']);
        const goes = machine.run([], ['4', '2', 'y'], brings);
        expect(goes.code, goes.out).toBe(0);
        expect(asked(goes.out)).toEqual([['remove', '0.7.0', undefined, undefined]]);
        expect(goes.out).toContain('This computer is no longer the AI.');
        expect(machine.run([], ['4', '2', ''], brings).code).toBe(1);
      });
    });

    it('ends without a word, and as it was, when the person goes back to the start', () => {
      const machine = setUp();
      const { code, out } = machine.run([], ['4'], talking);
      expect(code).toBe(1);
      expect(said(out).map((event) => event.type)).toEqual(['question', 'question']);
    });

    it('takes the address in the home network from somebody who knows it, and asks when nobody does', () => {
      const machine = new Machine({ desktop: true });
      expect(machine.run([], ['1', '4', 'ann'], { ...talking, TILEE_ADDRESS: '192.168.1.77' }).code).toBe(0);
      expect(machine.settings().PUBLIC_ORIGIN).toBe('http://192.168.1.77:4400');
      const nonsense = new Machine({ desktop: true }).run([], ['1', '4'], { ...talking, TILEE_ADDRESS: '1; id' });
      expect(said(nonsense.out).filter((event) => event.type === 'question').at(-1)?.text).toBe("This computer's address in your home network");
    });

    it('offers the name that the router has for this computer, which stays when its address does not', () => {
      const known = { ...talking, TILEE_ADDRESS: '192.168.1.77', TILEE_NAME: 'ann-pc.fritz.box' };
      for (const [answer, host] of [['1', 'ann-pc.fritz.box'], ['2', '192.168.1.77']] as const) {
        const machine = new Machine({ desktop: true });
        const { code, out } = machine.run([], ['1', '4', answer, 'ann'], known);
        expect(code, out).toBe(0);
        expect(machine.settings()).toMatchObject({ PUBLIC_ORIGIN: `http://${host}:4400`, WIDGET_ORIGIN: `http://${host}:4401` });
      }
    });

    it('encrypted at home: each device gets to the page that shows how to trust it, and the server itself is asked with that trust', () => {
      const machine = new Machine({ desktop: true });
      const at = { ...talking, TILEE_ADDRESS: '192.168.1.77' };
      const { code, out } = machine.run([], ['1', '3', 'ann'], at);
      expect(code, out).toBe(0);
      expect(machine.settings()).toMatchObject({ BOARD_HOST: '192.168.1.77', WIDGET_HOST: '192.168.1.77:8443' });
      expect(out).toContain('Tilee opens at http://192.168.1.77, in your home network only.');
      expect(out).toContain('On a new device, a page opens first that shows how to install Tilee\'s certificate.');
      const asked = lines(machine).filter((line) => line.includes('https://192.168.1.77'));
      expect(asked.map((line) => line.split(' ').at(-1))).toEqual(['https://192.168.1.77/api/health', 'https://192.168.1.77:8443/']);
      for (const line of asked) expect(line).toMatch(/--volume \S+\/own-authority\/root\.crt:\/authority\.crt:ro .*--cacert \/authority\.crt/);
      // The next address goes the same way.
      expect(machine.run(['address'], [], { ...at, TILEE_ADDRESS: '192.168.1.99' }).out).toContain('Tilee is now at http://192.168.1.99 (before: http://192.168.1.77).');
      expect(machine.settings()).toMatchObject({ BOARD_HOST: '192.168.1.99', WIDGET_HOST: '192.168.1.99:8443' });
      expect(machine.settings().COMPOSE_FILE).toContain('compose/own-authority.yaml');
      // Nor is an address on the internet offered, for which it cannot sign.
      const open = new Machine({ address: '8.8.4.4' }).run([], ['1', '1', '3', '8.8.4.4'], talking);
      const [first, again] = said(open.out).filter((event) => event.type === 'question').slice(-2);
      for (const question of [first, again]) expect(question).toMatchObject({ text: "This computer's address in your home network", default: '' });
    });

    it('takes the address that the router gave this computer since', () => {
      const machine = setUp();
      const before = machine.settings();
      const { code, out } = machine.run(['address'], [], { ...talking, TILEE_ADDRESS: '192.168.1.99' });
      expect(code, out).toBe(0);
      expect(machine.settings()).toEqual({ ...before, PUBLIC_ORIGIN: 'http://192.168.1.99:4400', WIDGET_ORIGIN: 'http://192.168.1.99:4401' });
      expect(out).toContain('Tilee is now at http://192.168.1.99:4400 (before: http://192.168.1.20:4400).');
      // One with a name is not moved.
      const named = new Machine({ desktop: true });
      named.run([], ['1', '4', '1', 'ann'], { ...talking, TILEE_ADDRESS: '192.168.1.77', TILEE_NAME: 'ann-pc.fritz.box' });
      expect(named.run(['address'], [], { ...talking, TILEE_ADDRESS: '192.168.1.99' }).code).toBe(1);
      expect(named.settings().PUBLIC_ORIGIN).toBe('http://ann-pc.fritz.box:4400');
    });

    it('asks a rented server where it stands, as its address says', () => {
      const { out } = new Machine({ address: '8.8.4.4' }).run([], ['1'], talking);
      expect(said(out).filter((event) => event.type === 'question').at(-1)).toMatchObject({ text: 'Where is this computer?', default: '2' });
    });

    it('says what is left to do only where Docker does not start by itself', () => {
      const words = (TILEE_DOCKER_STARTS: string) => new Machine({ desktop: true }).run([], ['1', '5', 'ann'], { ...talking, TILEE_DOCKER_STARTS }).out;
      expect(words('')).toContain('Start Docker Desktop when you sign in');
      expect(words('1')).not.toContain('Start Docker Desktop when you sign in');
      expect(words('1')).toContain('Turn off sleep mode on this computer');
    });
  });

  // Tilee's own program for Windows has Docker in a small Linux that it made (crates/installer/src/own_linux.rs).
  describe('in a small Linux within Windows', () => {
    const within = { TILEE_TALK: '1', TILEE_OWN_LINUX: '1', TILEE_ADDRESS: '192.168.1.77', TILEE_DOCKER_STARTS: '1' };
    const said = (out: string) => out.trim().split('\n').map((line) => JSON.parse(line) as Record<string, string>);
    const asked = (out: string, kind: string) => said(out).filter((event) => event.type === 'question' && event.kind === kind).map(({ text }) => text);

    it.each([
      ['the home network', ['1', '4', 'ann', 'y'], '4400 4401', 'compose.yaml:compose/ipv6.yaml'],
      ['this computer alone', ['1', '5', 'ann', 'y'], '', 'compose.yaml:compose/ipv6.yaml', '::1'],
      ['the tunnel', ['1', '1', 'ann', 'y', ''], '', 'compose.yaml:compose/tailscale.yaml'],
      ['the home network, encrypted', ['1', '3', 'ann', 'y'], '80 443 8443', 'compose.yaml:compose/proxy.yaml:compose/one-name.yaml:compose/own-authority.yaml'],
      ['a name', ['1', '2', 'tilee.example.org', 'ann', '', 'y'], '80 443 8443', 'compose.yaml:compose/proxy.yaml:compose/one-name.yaml'],
    ])('%s: has Windows let in who needs it, before it starts', (_, typed, ports, files, alone?: string) => {
      const machine = new Machine({ names: { 'tilee.example.org': ['8.8.8.8'], 'tilee.example.ts.net': ['203.0.113.1'] } });
      const { code, out } = machine.run([], typed, within);
      expect(code, out).toBe(0);
      expect(asked(out, 'open')).toEqual([ports]);
      // Windows leads there over IPv6, and a browser on that computer goes there so first.
      expect(machine.settings().COMPOSE_FILE).toBe(files);
      expect(machine.settings().BIND_ADDRESS_IPV6).toBe(alone);
      const events = said(out);
      expect(events.findIndex((event) => event.kind === 'open')).toBeLessThan(events.findIndex((event) => event.text === 'Starting Tilee'));
      // Its own network says nothing about Windows'.
      expect(lines(machine).some((call) => /^(ip .* get|ss) /.test(call))).toBe(false);
      expect(out).toContain('Turn off sleep mode on this computer');
      expect(out).not.toContain('Docker Desktop');
    });

    it('one of 0.7 for this computer alone listens over IPv6 as well once it is updated, and still for that alone', () => {
      const machine = new Machine();
      expect(machine.run([], ['1', '5', 'ann', 'y'], within).code).toBe(0);
      fs.writeFileSync(path.join(machine.folder, '.env'), machine.read('.env').replace(/^BIND_ADDRESS_IPV6=.*\n/m, '').replace(/^COMPOSE_FILE=.*$/m, 'COMPOSE_FILE=compose.yaml:compose.extra.yaml'));
      machine.release('0.8.0');
      const { code, out } = machine.run(['update'], [], within);
      expect(code, out).toBe(0);
      expect(machine.settings()).toMatchObject({ COMPOSE_FILE: 'compose.yaml:compose/ipv6.yaml:compose.extra.yaml', BIND_ADDRESS: '127.0.0.1', BIND_ADDRESS_IPV6: '::1' });
    });

    it('changes nothing when nobody allows that', () => {
      const machine = setUp({ names: { 'tilee.example.org': ['8.8.8.8'] } });
      const before = machine.read('.env');
      const { code, out } = machine.run(['setup'], ['2', 'tilee.example.org', '', ''], within);
      expect(code).toBe(1);
      expect(out).toContain('Windows doesn\'t let other devices in');
      expect(machine.read('.env')).toBe(before);
      expect(lines(machine).filter((call) => /^up|compose.* down/.test(call))).toEqual([]);
    });

    it('a folder for copies is where that has the drives', () => {
      const machine = setUp();
      expect(machine.run(['copies'], ['1', 'D:\\Tilee copies', '', ''], within).code).toBe(0);
      expect(lines(machine)).toContain('copies set --folder /mnt/d/Tilee copies D:\\Tilee copies --keep 7');
    });

    it('goes as a whole', () => {
      const machine = setUp();
      const { code, out } = machine.run(['remove'], ['2', 'delete'], within);
      expect(code, out).toBe(0);
      expect(out).toContain("and Tilee's programs. The small Linux that it runs in is deleted too. The backups in your folder");
      expect(out).not.toContain('uninstall it');
      expect(said(out).at(-1)).toEqual({ type: 'gone' });
    });

    describe('the move there', () => {
      const workspace = (handle: string) => ({ [`board-ws-${handle}`]: { 'board.workspace': handle, 'board.provisioned': 'main' } });
      const talking = { TILEE_TALK: '1' };
      /** In Docker Desktop, with a workspace that is awake and one that sleeps. */
      const before = () => {
        const machine = setUp();
        const own = { 'com.docker.compose.project.working_dir': machine.folder };
        machine.change({
          desktop: true,
          accounts: ['ann', 'ben'],
          asleep: ['board-ws-ben'],
          objects: { container: { 'board-hub': own, ...workspace('ann'), ...workspace('ben') }, volume: { 'board-hub-data': {}, 'board-tailscale': {}, 'board-ws-ann-db': { 'board.workspace': 'ann' }, 'somebody-elses': {} }, network: {}, image: {} },
        });
        return machine;
      };
      const stopping = (machine: Machine) => lines(machine).filter((call) => /^up|docker (stop|start|compose stop)/.test(call));

      it('the programs go while it still runs, then it stops and its volumes go, and it stays stopped', () => {
        const machine = before();
        const { code, out } = machine.run(['move'], ['y', 'y'], talking);
        expect(code, out).toBe(0);
        expect(said(out).filter((event) => event.type !== 'done').map(({ type, kind, text }) => `${kind ?? type}: ${text}`)).toEqual([
          'bring: board-hub:latest board-provisioner:latest board-workspace:latest',
          'step: Stopping Tilee for a moment',
          'carry: board-hub-data board-tailscale board-ws-ann-db tilee',
        ]);
        expect(stopping(machine)).toEqual(['docker stop board-provisioner', 'docker stop board-ws-ann', 'docker compose stop']);
      });

      it('goes on where it was when its programs did not arrive, without a stop', () => {
        const machine = before();
        const { code, out } = machine.run(['move'], [''], talking);
        expect(code).toBe(1);
        expect(out).toContain('Your Tilee didn\'t move. It still runs where it was.');
        expect(stopping(machine)).toEqual([]);
      });

      it('starts again where it was when it does not run there', () => {
        const machine = before();
        const { code, out } = machine.run(['move'], ['y', ''], talking);
        expect(code).toBe(1);
        expect(out).toContain('Your Tilee didn\'t move. It still runs where it was.');
        expect(stopping(machine)).toEqual(['docker stop board-provisioner', 'docker stop board-ws-ann', 'docker compose stop', 'up --no-build', 'docker start board-ws-ann']);
      });

      /** What stands in its folder when that arrives. */
      const arrived = (more = {}) => {
        const machine = setUp();
        fs.mkdirSync(path.join(machine.folder, 'copies'));
        fs.writeFileSync(path.join(machine.folder, 'copies/settings'), 'FOLDER=/run/desktop/mnt/host/d/Tilee copies\nKEEP=7\n');
        fs.writeFileSync(path.join(machine.folder, '.workspaces'), 'ann|2147483648|1500000000|1024|4g|main\nben|1073741824|2000000000|512||\n');
        fs.writeFileSync(path.join(machine.folder, '.stopped'), 'board-ws-ann\n');
        machine.change(more);
        return machine;
      };

      it('there it opens its ports, starts, and makes each workspace as it was', () => {
        const machine = arrived();
        const { code, out } = machine.run(['arrive'], ['y'], within);
        expect(code, out).toBe(0);
        expect(asked(out, 'open')).toEqual(['4400 4401']);
        expect(machine.settings().COMPOSE_FILE).toBe('compose.yaml:compose/ipv6.yaml');
        expect(fs.existsSync(path.join(machine.folder, 'compose/ipv6.yaml'))).toBe(true);
        const calls = machine.calls().filter(({ name, args }) => ['up', 'add-workspace'].includes(name) || /^(un)?pause$/.test(args[0] ?? ''));
        expect(calls.map(({ name, args }) => `${name} ${args.join(' ')}`)).toEqual(['up --no-build', 'docker pause board-provisioner', 'add-workspace ann --no-wait --managed main', 'add-workspace ben --no-wait', 'docker unpause board-provisioner']);
        const made = calls.filter(({ name }) => name === 'add-workspace').map(({ env }) => [env.BOARD_WS_MEMORY, env.BOARD_WS_CPUS, env.BOARD_WS_PIDS, env.BOARD_WS_ALLOWANCE]);
        expect(made).toEqual([['2147483648', '1.5', '1024', '4g'], ['1073741824', '2', '512', '8g']]);
        expect(machine.read('copies/settings')).toBe('FOLDER=/mnt/d/Tilee copies\nKEEP=7\n');
        expect(fs.existsSync(path.join(machine.folder, '.workspaces'))).toBe(false);
      });

      it('there one for this computer alone stays so, and listens over IPv6 as well', () => {
        const machine = arrived();
        fs.writeFileSync(path.join(machine.folder, '.env'), machine.read('.env').replace(/^(PUBLIC|WIDGET)_ORIGIN=http:\/\/[^:]+/gm, '$1_ORIGIN=http://localhost').replace(/^BIND_ADDRESS=.*$/m, 'BIND_ADDRESS=127.0.0.1'));
        const { code, out } = machine.run(['arrive'], ['y'], within);
        expect(code, out).toBe(0);
        expect(asked(out, 'open')).toEqual(['']);
        expect(machine.settings()).toMatchObject({ COMPOSE_FILE: 'compose.yaml:compose/ipv6.yaml', BIND_ADDRESS: '127.0.0.1', BIND_ADDRESS_IPV6: '::1' });
      });

      it.each(['up', 'add-workspace'])('there it ends with a fault when %s does not work', (fault) => {
        const { code, out } = arrived({ faults: [fault] }).run(['arrive'], ['y'], within);
        expect(code, out).toBe(1);
      });

      it('there it ends with a fault that it did not have before', () => {
        for (const [known, code] of [['ann: her board does not load', 0], ['', 1]] as const) {
          const machine = arrived({ finds: { '0.7.0': ['ann: her board does not load'] } });
          fs.writeFileSync(path.join(machine.folder, '.faults'), known);
          const ended = machine.run(['arrive'], ['y'], within);
          expect(ended.code, ended.out).toBe(code);
          expect(ended.out.includes('ann: her board does not load')).toBe(code === 1);
          expect(fs.existsSync(path.join(machine.folder, '.faults'))).toBe(false);
        }
      });

      it('later goes from where it was, and Tailscale keeps the device that moved', () => {
        const machine = before();
        machine.change({ tunnel: { ...machine.state.tunnel, running: true }, stopped: true });
        const { code, out } = machine.run(['left'], [], talking);
        expect(code, out).toBe(0);
        expect(machine.state.objects).toMatchObject({ container: {}, volume: { 'somebody-elses': {} } });
        const calls = lines(machine);
        expect(calls.join('\n')).not.toContain('logout');
        expect(calls.at(-1)).toMatch(/^docker run --detach --rm .* sh tilee$/);
      });
    });

    describe('a new Linux', () => {
      const renews = (faults: string[], answer: string) => {
        const machine = setUp();
        machine.change({ caddy: true, tunnel: { ...machine.state.tunnel, running: true }, faults, finds: { '0.7.0': ['ann: her board does not load'] }, objects: { ...machine.state.objects, container: { 'board-ws-ann': { 'board.workspace': 'ann', 'board.provisioned': 'main' } } } });
        return { machine, ...machine.run(['renew'], [answer], within) };
      };

      it('gets every program that runs, after a backup, while everybody goes on working', () => {
        const { machine, code, out } = renews([], 'y');
        expect(code, out).toBe(0);
        expect(asked(out, 'bring')).toEqual(['board-hub:latest board-provisioner:latest board-workspace:latest caddy:2.11-alpine tailscale/tailscale:v1@sha256:72c1']);
        expect(fs.existsSync(path.join(machine.folder, 'before-renewal'))).toBe(true);
        expect(machine.read('.workspaces')).toBe('ann|2147483648|1500000000|1024|4g|main');
        expect(machine.read('.faults')).toBe('ann: her board does not load');
        expect(lines(machine).filter((call) => /^(backup|up|docker (stop|start|compose))/.test(call))).toEqual([`backup ${machine.folder}/before-renewal.new`]);
      });

      it.each([[['backup'], 'y'], [[], '']])('is left alone without a backup or the programs (%j)', (faults, answer) => {
        const { machine, code, out } = renews(faults, answer);
        expect(code, out).toBe(1);
        expect(fs.existsSync(path.join(machine.folder, '.workspaces'))).toBe(false);
      });
    });
  });

  describe('an update', () => {
    const steps = (machine: Machine) => lines(machine).filter((call) => /^(backup|official-build|server-data|up|update-workspaces|docker compose)\b/.test(call));

    it('backs up, checks the signature, and only then changes the server\'s files', () => {
      const machine = setUp();
      machine.release('0.8.0');
      fs.writeFileSync(path.join(machine.folder, 'smtp-password'), 'made up');
      const { code, out } = machine.run(['update']);
      expect(code, out).toBe(0);
      expect(steps(machine)).toEqual([`backup ${machine.folder}/before-update.new`, 'server-data forget', 'official-build get hub provisioner workspace', 'server-data keep', 'up --no-build', 'server-data forget', 'update-workspaces']);
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.8.0');
      expect(machine.read('smtp-password')).toBe('made up');
      expect(fs.existsSync(path.join(machine.folder, 'before-update'))).toBe(true);
    });

    it('from before 0.7.2: the optional compose files move into their folder, and lie where they were after a way back', () => {
      const machine = setUp();
      const own = path.join(machine.folder, 'compose.extra.yaml');
      // The folder as 0.7.1 left it.
      fs.rmSync(path.join(machine.folder, 'compose'), { recursive: true });
      fs.writeFileSync(path.join(machine.folder, 'compose.ipv6.yaml'), '# of 0.7.1\n');
      fs.writeFileSync(own, '# the operator\'s\n');
      fs.writeFileSync(path.join(machine.folder, '.env'), machine.read('.env').replace(/^COMPOSE_FILE=.*$/m, 'COMPOSE_FILE=compose.yaml:compose.ipv6.yaml:compose.extra.yaml'));
      const before = machine.read('.env');
      machine.release('0.8.0');

      machine.change({ faults: ['up of 0.8.0'] });
      expect(machine.run(['update']).code).toBe(1);
      expect(machine.read('.env')).toBe(before);
      expect(machine.read('compose.ipv6.yaml')).toBe('# of 0.7.1\n');

      machine.change({ faults: [] });
      const { code, out } = machine.run(['update']);
      expect(code, out).toBe(0);
      expect(machine.settings().COMPOSE_FILE).toBe('compose.yaml:compose/ipv6.yaml:compose.extra.yaml');
      expect(fs.existsSync(path.join(machine.folder, 'compose.ipv6.yaml'))).toBe(false);
      expect(machine.read('compose/ipv6.yaml')).toBe(fs.readFileSync(path.join(ROOT, 'compose/ipv6.yaml'), 'utf8'));
      expect(fs.existsSync(own)).toBe(true);
    });

    it('leaves everything as it is without a good signature', () => {
      const machine = setUp();
      machine.release('0.8.0');
      machine.change({ faults: ['signature'] });
      expect(machine.run(['update']).code).toBe(1);
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.7.0');
      // The server was not touched.
      expect(steps(machine)).toEqual([expect.stringMatching(/^backup /), 'server-data forget', 'official-build get hub provisioner workspace', 'server-data forget']);
    });

    it('goes back when the new version does not start: to the files, the settings, the images and the data from before', () => {
      const machine = setUp();
      const settings = machine.read('.env');
      machine.calls();
      machine.release('0.8.0');
      fs.writeFileSync(path.join(machine.folder, 'smtp-password'), 'made up');
      machine.change({ faults: ['up of 0.8.0'], log: 'the hub: no such table' });
      const { code, out } = machine.run(['update']);
      expect(code).toBe(1);
      expect(flowing(out)).toMatch(/the hub does not start.* The update to version 0\.8\.0 failed\. Please report what is shown above: .* Going back to version 0\.7\.0 … done Version 0\.7\.0 runs again\. Everything is as it was before the update\. $/);
      const calls = lines(machine);
      const [kept, back] = [`docker tag sha256:${'5'.repeat(64)} board-hub:previous`, 'docker tag board-hub:previous board-hub:latest'];
      expect(calls.filter((call) => [kept, back].includes(call) || /^(official-build|server-data|up|update-workspaces|docker compose|docker tag board-workspace)/.test(call))).toEqual([
        'server-data forget', kept, 'docker tag board-workspace:latest board-workspace:previous', 'official-build get hub provisioner workspace', 'server-data keep', 'up --no-build',
        back, 'docker tag board-workspace:previous board-workspace:latest', 'docker compose down --remove-orphans', 'server-data back', 'up --no-build', 'server-data forget',
      ]);
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.7.0');
      expect(machine.read('.env')).toBe(settings);
      expect(machine.read('smtp-password')).toBe('made up');
      expect(fs.readdirSync(machine.folder)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^\.(updating|going-back|version-before)/)]));

      machine.change({ faults: [] });
      expect(machine.run(['update']).code).toBe(0);
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.8.0');
    });

    it('goes back when the new version runs and finds that something does not work which did before', () => {
      const machine = setUp();
      machine.release('0.8.0');
      machine.change({ finds: { '0.7.0': ['bob: file is not a database'], '0.8.0': ['bob: not readable', 'mira: no such column: seen'] } });
      const { code, out } = machine.run(['update']);
      expect(code).toBe(1);
      expect(flowing(out)).toMatch(/Restarting the server … done Checking that everything works … that did not work: mira: no such column: seen The update to version 0\.8\.0 failed\..* Version 0\.7\.0 runs again\./);
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.7.0');
      expect(steps(machine).slice(-5)).toEqual(['up --no-build', 'docker compose down --remove-orphans', 'server-data back', 'up --no-build', 'server-data forget']);
      // What did not work before either holds no update up, and one from 0.7.0 finds out only now.
      machine.change({ finds: { '0.7.0': ['bob: file is not a database'], '0.8.0': ['bob: not readable'] } });
      expect(machine.run(['update']).code).toBe(0);
      machine.release('0.9.0');
      machine.change({ finds: { '0.8.0': 'cannot say', '0.9.0': ['/api/board: it answers with 500'] } });
      expect(flowing(machine.run(['update'], [], { TILEE_LANGUAGE: 'de' }).out)).toContain('Prüfe, ob alles funktioniert … das hat nicht geklappt: /api/board: it answers with 500');
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.8.0');
    });

    it('goes back when there is no room for the copy of the data, and says so when the version before does not start either', () => {
      const machine = setUp();
      machine.release('0.8.0');
      machine.change({ faults: ['server-data keep'] });
      const full = machine.run(['update'], [], { TILEE_LANGUAGE: 'de' });
      expect(full.code).toBe(1);
      expect(full.out).toContain('No space left on device');
      expect(flowing(full.out)).toContain('Version 0.7.0 läuft wieder. Alles ist wie vor der Aktualisierung.');
      machine.change({ faults: ['up'] });
      const { code, out } = machine.run(['update']);
      expect(code).toBe(1);
      expect(flowing(out)).toContain('Version 0.7.0 doesn\'t start either, so nobody can open Tilee now.');
      machine.change({ faults: [] });
      expect(machine.run(['start']).code).toBe(0);
    });

    it('gets back before anything else when the power went on the way', () => {
      const machine = setUp();
      machine.release('0.8.0');
      machine.change({ faults: ['up of 0.8.0', 'power cut at server-data back'] });
      expect(machine.run(['update']).code).toBeNull();
      machine.change({ faults: ['up of 0.8.0'] });
      machine.calls();
      const { code, out } = machine.run(['start']);
      expect(code, out).toBe(0);
      expect(flowing(out)).toMatch(/Going back to version 0\.7\.0 … done .* Starting Tilee … done/);
      expect(steps(machine)).toEqual(['docker compose down --remove-orphans', 'server-data back', 'up --no-build', 'server-data forget', 'up --no-build']);
      expect(JSON.parse(machine.read('package.json')).version).toBe('0.7.0');
    });

    it('has nothing to do on the newest version, but finishes one that was broken off', () => {
      const machine = setUp();
      expect(flowing(machine.run(['update']).out)).toContain('This is the newest version already: 0.7.0.');
      machine.release('0.8.0');
      machine.change({ faults: ['power cut at up --no-build'] });
      expect(machine.run(['update']).code).toBeNull();
      // Nobody knows what the new version did with the data before it stopped, so it does not go back.
      machine.change({ faults: ['up', 'unhealthy'] });
      machine.calls();
      expect(machine.run(['update']).code).toBe(1);
      expect(steps(machine)).toEqual([expect.stringMatching(/^backup /), 'official-build get hub provisioner workspace', 'up --no-build']);
      machine.change({ faults: [] });
      expect(machine.run(['update']).code).toBe(0);
      expect(steps(machine)).toContain('up --no-build');
      expect(flowing(machine.run(['update']).out)).toContain('This is the newest version already: 0.8.0.');
    });

    it('never goes back to an older version, however well that is signed', () => {
      const machine = setUp();
      machine.release('0.7.0-rc.2');
      expect(flowing(machine.run(['update']).out)).toContain('The downloaded one is older: 0.7.0-rc.2.');
      machine.release('0.6.9');
      const { code, out } = machine.run(['update']);
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('This server has version 0.7.0. The downloaded one is older: 0.6.9. Nothing was changed.');
      expect(lines(machine).filter((call) => /^(backup|official-build|up)\b/.test(call))).toEqual([]);
      machine.release('0.10.0-rc.1');
      expect(machine.run(['update']).out).toContain('Updating from version 0.7.0 to 0.10.0-rc.1.');
      machine.release('0.10.0');
      expect(machine.run(['update']).out).toContain('Updating from version 0.10.0-rc.1 to 0.10.0.');
    });

    it('says which workspaces are left for later', () => {
      const machine = setUp();
      machine.release('0.8.0');
      machine.change({ faults: ['in-use'] });
      const { code, out } = machine.run(['update'], [], { TILEE_LANGUAGE: 'de' });
      expect(code, out).toBe(0);
      expect(flowing(out)).toContain('Einige Arbeitsbereiche wurden gerade benutzt und nicht aktualisiert.');
    });
  });
});
