// The machine that the ready server's tests give scripts/server: one stand-in for each program it calls
// (docker, ip, ss, getent, curl, qrencode, sleep) and for each of the release's scripts it starts (up,
// backup, …), which have tests of their own. machine.ts makes a small file for each, which calls this one
// with its name. What the machine is like stands in state.json, and every call is a line of calls.jsonl.
// A call it does not know fails loudly (exit 64), so that a new one shows up.

'use strict';
const fs = require('node:fs');
const path = require('node:path');

module.exports = (name, dir) => {
  const args = process.argv.slice(2);
  const line = args.join(' ');
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  // In one step, as another stand-in may read it just then: the program waits for one while another works.
  const save = () => {
    fs.writeFileSync(path.join(dir, `state.${process.pid}`), JSON.stringify(s));
    fs.renameSync(path.join(dir, `state.${process.pid}`), path.join(dir, 'state.json'));
  };
  const answer = (text = '', code = 0) => {
    if (text !== '') process.stdout.write(`${text}\n`);
    process.exit(code);
  };
  const refuse = (text, code = 1) => {
    process.stderr.write(`${text}\n`);
    process.exit(code);
  };
  // What a test would not want to read: the waiting, and questions that change nothing.
  if (name === 'sleep') {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    process.exit(0);
  }
  fs.appendFileSync(path.join(dir, 'calls.jsonl'), `${JSON.stringify({ name, args, env: { ...process.env } })}\n`);

  if (name === 'ip') {
    if (line === '-4 route get 1.1.1.1') answer(`1.1.1.1 via 192.0.2.1 dev eth0 src ${s.address} uid 0 \n    cache`);
    if (line === '-4 route show') answer(s.routes.map((to) => `${to} dev eth0 scope link`).join('\n'));
  }
  if (name === 'ss') answer(s.listening.some((port) => line.endsWith(`sport = :${port}`)) ? 'LISTEN 0 128 0.0.0.0 0.0.0.0:*' : '');
  if (name === 'getent' && args[0] === 'ahostsv4') {
    const found = s.names[args[1]] ?? [];
    answer(found.map((address) => `${address}  STREAM ${args[1]}`).join('\n'), found.length > 0 ? 0 : 2);
  }
  if (name === 'qrencode') answer('[a picture]');
  // The machine's own curl: the way in from outside, and which release is the newest.
  if (name === 'curl') {
    if (line.includes('/releases/latest')) answer(`https://github.com/andretheile/tilee/releases/tag/v${s.newest}`);
    if (s.hangUp.some((address) => line.includes(`:443:${address} `))) refuse('TLS connect error: unexpected eof while reading', 35);
    answer('', s.outside ? 0 : 7);
  }

  // The release's own scripts.
  if (name === 'up') {
    if (s.faults.includes('up')) refuse('the hub does not start');
    s.stopped = false;
    s.hub = path.dirname(path.dirname(process.argv[1]));
    save();
    answer('started');
  }
  if (name === 'official-build') answer(s.faults.includes('signature') ? '' : 'signed', s.faults.includes('signature') ? 1 : 0);
  if (name === 'backup') {
    fs.mkdirSync(args[0], { recursive: true });
    answer('backed up');
  }
  if (name === 'copies') {
    const folder = path.join(path.dirname(path.dirname(process.argv[1])), 'copies');
    const [command, ...rest] = args;
    if (command === 'obscure') answer(`obscured-${fs.readFileSync(0, 'utf8').trim()}`);
    if (command === 'set') {
      s.given = fs.readFileSync(0, 'utf8');
      const fails = s.faults.includes('no-place');
      s.faults = s.faults.filter((fault) => fault !== 'no-place');
      save();
      if (fails) refuse('copies: nothing can be kept there: 403 Forbidden');
      const words = rest.filter((word, at) => !word.startsWith('--') && !['--keep', '--folder'].includes(rest[at - 1]));
      fs.mkdirSync(folder, { recursive: true });
      for (const [file, text] of Object.entries({ settings: 'KEEP=7', id: 'aaaaaa', key: 'made-up-key', 'state.json': JSON.stringify({ place: words[0], kept: Number(rest[rest.indexOf('--keep') + 1]) }) })) fs.writeFileSync(path.join(folder, file), text);
      answer('set');
    }
    if (command === 'list') answer(s.copies.map((one) => `${one} 5000000 ${one.startsWith('tilee-aaaaaa') ? 'this' : 'another'} server`).join('\n'));
    if (command === 'fetch') {
      s.given = fs.readFileSync(0, 'utf8');
      save();
      fs.mkdirSync(rest[1]);
    }
    if (command === 'off') for (const file of ['settings', 'state.json']) fs.rmSync(path.join(folder, file));
    answer('done');
  }
  if (name === 'add-workspace') answer('', s.faults.includes('add-workspace') ? 1 : 0);
  if (name === 'update-workspaces') answer('', s.faults.includes('in-use') ? 4 : 0);
  if (name === 'ws') {
    if (args.includes('keep-key')) s.typed = fs.readFileSync(0, 'utf8');
    s.signedIn = true;
    save();
    answer('Login successful');
  }

  if (name === 'docker') {
    const format = args[args.indexOf('-f') + 1] ?? '';
    const [a, b] = args;
    if (a === 'version') s.docker ? answer(s.docker) : refuse('Cannot connect to the Docker daemon');
    if (a === 'info') {
      if (line.includes('OSType')) answer('linux');
      if (line.includes('MemoryLimit')) answer(String(s.memoryLimit));
      if (line.includes('OperatingSystem')) answer(s.desktop ? 'Docker Desktop' : 'Debian GNU/Linux 13 (trixie)');
    }
    // Deleting it all: what is there, by labels and names as Docker finds them, and what of it goes.
    const kept = s.objects[a];
    if (kept && b === 'ls' && (args.includes('--filter') || args.includes('--all') || a === 'image')) {
      const wanted = args.flatMap((arg, at) => (args[at - 1] === '--filter' ? [arg] : []));
      const fits = ([name, labels]) => a === 'image' ? name.split(/[:@]/)[0] === args.at(-1) : wanted.every((filter) => {
        const [, kind, label, value] = /^(label|name)=([^=]+)(?:=(.*))?$/.exec(filter);
        return kind === 'name' ? new RegExp(label).test(`/${name}`) : label in labels && (value === undefined || labels[label] === value);
      });
      const found = Object.entries(kept).filter(fits);
      if (a === 'image') answer(found.map(([name]) => (name.includes('@') ? `${name.replace('@', '|<none>|')}` : `${name.replace(':', '|')}|<none>`)).join('\n'));
      const shown = args[args.indexOf('--format') + 1];
      answer(found.map(([name, labels]) => shown.replace(/\{\{\.(Names?|ID)\}\}/, name).replace('{{.State}} {{.Status}}', s.stopped ? 'exited Exited (0) 2 minutes ago' : 'running Up 2 minutes (healthy)').replace(/\{\{\.Label "([^"]+)"\}\}/g, (_, label) => labels[label] ?? '')).join('\n'));
    }
    if (kept && b === 'rm') {
      const names = args.slice(2).filter((arg) => arg !== '--force');
      for (const name of names) {
        if (s.faults.includes(`stays ${name}`) || !(name in kept)) refuse(`Error: ${name} is in use or not there`);
        delete kept[name];
      }
      save();
      answer(names.join('\n'));
    }
    if (kept && b === 'inspect' && args.length === 3 && Object.keys(kept).length > 0) args[2] in kept ? answer('[]') : refuse(`no such ${a}`);
    if (a === 'container' && b === 'stop') answer(args.at(-1));
    if (a === 'volume' && b === 'inspect') {
      if (s.volume === null) refuse('no such volume');
      if (format.includes('Mountpoint')) answer('/var/lib/docker/volumes/tilee/_data');
      if (format.includes('board.role')) answer(s.volume);
      answer('[]');
    }
    if (a === 'volume' && b === 'create') {
      s.volume = args[args.indexOf('--label') + 1].split('=')[1];
      save();
      answer('tilee');
    }
    if (a === 'network') answer(b === 'ls' ? 'n1' : s.subnets.join('\n'));
    if (a === 'pull') answer(s.faults.includes('pull') ? '' : 'pulled', s.faults.includes('pull') ? 1 : 0);
    if (a === 'image' && b === 'inspect') answer(line.includes('image.version') ? s.newest : '[]');
    if (a === 'container' && b === 'inspect') {
      const which = args.at(-1);
      // What the workspaces were made with, which each have a name after their person here.
      if (format.includes('.HostConfig.NanoCpus')) answer(args.slice(4).map((one) => `${one.slice('board-ws-'.length)}|2147483648|1500000000|1024|${one.endsWith('ben') ? '' : '4g'}|main`).join('\n'));
      // This program's own container.
      if (format === '{{.Image}}') answer(`sha256:${'5'.repeat(64)}`);
      if (format.includes('docker.sock')) answer(s.socket);
      const there = { 'board-hub': s.hub !== null, 'board-provisioner': s.hub !== null, 'board-caddy': s.caddy, 'board-tailscale': s.tunnel.running && !s.stopped, 'board-ws-ann': s.workspace, 'board-copies': 'board-copies' in s.objects.container }[which];
      // Several at once, which is how the workspaces are looked at.
      if (format === '{{.Name}} {{.State.Status}}' && args.length === 4) refuse('"docker container inspect" requires at least 1 argument.');
      if (format === '{{.Name}} {{.State.Status}}') answer(args.slice(4).map((one) => `/${one} ${s.asleep.includes(one) ? 'exited' : 'running'}`).join('\n'));
      if (!there) refuse(`Error: No such container: ${which}`);
      if (format.startsWith('{{.State.Status}}')) answer(s.stopped ? 'exited unhealthy' : `running ${s.faults.includes('unhealthy') ? 'unhealthy' : 'healthy'}`);
      if (format.includes('working_dir')) answer(s.hub);
      if (format.includes('Health')) answer(s.faults.includes('unhealthy') ? 'unhealthy' : 'healthy');
      if (format.includes('State.Running')) answer('true');
      if (format.includes('State.Restarting')) answer('false');
      answer('');
    }
    if (a === 'compose') {
      if (args.includes('--images')) answer('board-hub:latest\ncaddy:2.11-alpine');
      if (b === 'config' && s.faults.includes('compose')) refuse('service "extra" depends on undefined service "caddy"');
      if (args.includes('down')) s.hub = null;
      if (b === 'stop') s.stopped = true;
      save();
      answer('');
    }
    if (a === 'logs') answer(s.log);
    if (a === 'restart' || a === 'pause' || a === 'unpause') answer(args[1]);
    if (a === 'stop' || a === 'start') {
      const names = args.slice(1);
      s.asleep = a === 'stop' ? [...s.asleep, ...names] : s.asleep.filter((one) => !names.includes(one));
      save();
      answer(names.join('\n'));
    }
    // curl beside Caddy or the hub: whether it answers there with a good certificate.
    if (a === 'run' && line.includes('--entrypoint curl')) answer('', s.inside ? 0 : 60);
    if (a === 'run') answer('');
    if (a === 'exec' && b === 'board-tailscale') {
      const t = s.tunnel;
      const said = args.slice(3).join(' ');
      if (said.startsWith('status')) answer(JSON.stringify({ BackendState: t.running ? 'Running' : 'NeedsLogin', Self: t.running ? { DNSName: `${t.name}.`, KeyExpiry: t.expiry } : {} }));
      if (said.startsWith('up')) {
        t.running = true;
        save();
        answer('To authenticate, visit: https://login.example.org/a/1');
      }
      if (said === 'logout') answer('');
      if (said.startsWith('funnel status')) answer(JSON.stringify({ AllowFunnel: Object.fromEntries(t.open.map((port) => [`${t.name}:${port}`, true])) }));
      if (said.startsWith('funnel')) {
        if (t.refuses > 0) {
          t.refuses--;
          save();
          refuse('Funnel is not enabled on your tailnet. To enable, visit: https://login.example.org/f/1');
        }
        t.open.push(/--https=(\d+)/.exec(said)[1]);
        save();
        answer('');
      }
    }
    if (a === 'exec' && args.slice(1, 4).join(' ') === 'board-hub tilee-hub admin') {
      const [command, ...more] = args.slice(4);
      if (command === 'users' && more[0] === '--json') s.faults.includes('--json') ? refuse('it is given as: users', 2) : answer(JSON.stringify(s.accounts.map((handle) => ({ handle, name: handle, is: 'person', state: s.suspended.includes(handle) ? 'suspended' : 'active', seen: null }))));
      if (command === 'suspend' || command === 'unsuspend') {
        if (!s.accounts.includes(more[0])) refuse(`Failed: no account "${more[0]}"`);
        s.suspended = [...s.suspended.filter((one) => one !== more[0]), ...(command === 'suspend' ? more : [])];
        save();
        answer('');
      }
      if (command === 'models') s.models === null ? refuse('there is no command models', 2) : answer(JSON.stringify(s.models));
      if (command === 'users') answer(s.accounts.map((one) => `${one}  person`).join('\n'));
      if (command === 'invite' && more[0] === '--handle') {
        const [, handle, anew] = more;
        if (anew && s.faults.includes('anew')) refuse('it is given as: invite [--handle <handle>]', 2);
        if (s.accounts.includes(handle) || (s.invited.includes(handle) && !anew)) refuse(`Failed: the handle "${handle}" is already taken`);
        s.invited.push(handle);
        save();
      }
      if (command === 'invite') answer(`An invitation\n${s.link}/join#made-up`);
      if (command === 'reset-password') s.accounts.includes(more[0]) ? answer(`${s.link}/reset#made-up`) : refuse(`no account "${more[0]}"`);
      if (command === 'model-computer' && more[0] === 'show') {
        const [names, ...then] = s.computers;
        if (then.length > 0) s.computers = then;
        save();
        answer(names);
      }
      if (command === 'model-computer') s.faults.includes('model-computer') ? refuse('Failed: MODEL_URL says already what has this server\'s model') : answer(`${s.link}/computer/s3cret`);
      if (command === 'busy') answer('', s.busy ? 3 : 0);
      if (command === 'wake') answer('awake');
      if (command === 'agents') answer(`claude  not-installed\nopencode 2.6.7 ${s.signedIn ? 'signed-in' : 'signed-out'}`);
    }
  }
  refuse(`fake machine: unknown call ${name} ${line}`, 64);
};
