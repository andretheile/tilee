// The machine that the ready server's tests give its program: one stand-in for each other program it calls
// (docker, ip, ss, getent, curl, qrencode) and for each of the release's scripts it starts (up,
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
  fs.appendFileSync(path.join(dir, 'calls.jsonl'), `${JSON.stringify({ name, args, env: { ...process.env } })}\n`);

  // The power goes while this runs, so the program ends with no chance to do anything more.
  if (s.faults.includes(`power cut at ${name} ${line}`)) process.kill(process.ppid, 'SIGKILL');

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
    const { version } = JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(process.argv[1])), 'package.json'), 'utf8'));
    if (s.faults.includes('up') || s.faults.includes(`up of ${version}`)) refuse('the hub does not start');
    s.stopped = false;
    s.runs = version;
    s.hub = path.dirname(path.dirname(process.argv[1]));
    save();
    answer('started');
  }
  if (name === 'official-build') answer(s.faults.includes('signature') ? '' : 'signed', s.faults.includes('signature') ? 1 : 0);
  if (name === 'backup') {
    if (s.faults.includes('backup')) refuse('No space left on device');
    fs.mkdirSync(args[0], { recursive: true });
    answer('backed up');
  }
  if (name === 'restore') {
    const code = { 'not restored': 1, 'not all restored': 4, 'restore broken off': 5 }[s.faults.find((fault) => fault.includes('restore'))] ?? 0;
    if (code !== 1 && s.backedUp !== null) s.accounts = s.backedUp;
    save();
    answer('', code);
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
  if (name === 'server-data') s.faults.includes(`server-data ${line}`) ? refuse('No space left on device') : answer();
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
    // What is there, and what of it goes. Its own containers are there as long as it is, named or not.
    const kept = s.objects[a];
    const own = a !== 'container' ? {} : {
      ...(s.hub === null ? {} : { 'board-hub': { 'com.docker.compose.project.working_dir': s.hub }, 'board-provisioner': { 'board.role': 'provisioner' } }),
      ...(s.caddy ? { 'board-caddy': { 'com.docker.compose.project.working_dir': s.hub } } : {}),
      ...(s.tunnel.running ? { 'board-tailscale': { 'com.docker.compose.project.working_dir': s.hub } } : {}),
    };
    const there = { ...own, ...kept };
    if (kept && b === 'ls' && args.includes('--format')) {
      const shown = args[args.indexOf('--format') + 1];
      if (a === 'image') answer(Object.keys(there).map((name) => (name.includes('@') ? name.replace('@', '|<none>|') : `${name.replace(':', '|')}|<none>`)).join('\n'));
      const is = (name) => (s.asleep.includes(name) || s.stopped ? ['exited', 'Exited (0) 2 minutes ago'] : ['running', `Up 2 minutes (${s.faults.includes('unhealthy') ? 'unhealthy' : 'healthy'})`]);
      const [, label, wanted] = /^label=([^=]+)=(.*)$/.exec(args[args.indexOf('--filter') + 1]) ?? [];
      // One of a workspace has no name of its own any more.
      const image = (name) => (name.startsWith('board-ws-') ? `sha256:${'5'.repeat(64)}` : { 'board-caddy': 'caddy:2.11-alpine', 'board-tailscale': 'tailscale/tailscale:v1@sha256:72c1' }[name] ?? `${name}:latest`);
      answer(Object.entries(there).filter(([, labels]) => !label || labels[label] === wanted).map(([name, labels]) => shown.replace('{{.Image}}', image(name)).replace(/\{\{\.(Names?|ID)\}\}/g, name).replace('{{.State}}', is(name)[0]).replace('{{.Status}}', is(name)[1]).replace(/\{\{\.Label "([^"]+)"\}\}/g, (_, label) => labels[label] ?? '')).join('\n'));
    }
    if (kept && b === 'rm') {
      const names = args.slice(2).filter((arg) => arg !== '--force');
      for (const name of names) {
        if (s.faults.includes(`stays ${name}`) || !(name in there)) refuse(`Error: ${name} is in use or not there`);
        delete kept[name];
        if (name === 'board-hub') s.hub = null;
        if (name === 'board-tailscale') s.tunnel.running = false;
      }
      save();
      answer(names.join('\n'));
    }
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
      // What the workspaces were made with, which each have a name after their person here.
      if (format.includes('.HostConfig.NanoCpus')) answer(args.slice(4).map((one) => `${one.slice('board-ws-'.length)}|2147483648|1500000000|1024|${one.endsWith('ben') ? '' : '4g'}|main`).join('\n'));
      // This program's own container.
      if (format === '{{.Image}}') answer(`sha256:${'5'.repeat(64)}`);
      if (format.includes('docker.sock')) answer(s.socket);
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
    if (a === 'tag') answer();
    if (a === 'restart' || a === 'pause' || a === 'unpause') answer(args[1]);
    if (a === 'stop' || a === 'start') {
      const names = args.slice(1);
      s.asleep = a === 'stop' ? [...s.asleep, ...names] : s.asleep.filter((one) => !names.includes(one));
      save();
      answer(names.join('\n'));
    }
    // curl beside Caddy or the hub: whether it answers there with a good certificate.
    if (a === 'run' && line.includes('--entrypoint curl')) {
      if (s.looks === 'slowly') {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
        s.looks = 'done';
        save();
      }
      answer('', s.inside ? 0 : 60);
    }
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
      if (command === 'try-itself') {
        const finds = s.finds[s.runs] ?? [];
        if (finds === 'cannot say') refuse('there is no command try-itself', 2);
        console.log(finds.join('\n'));
        finds.length > 0 ? refuse('something does not work') : answer('');
      }
      if (command === 'models') s.models === null ? refuse('there is no command models', 2) : answer(JSON.stringify(s.models));
      if (command === 'users') answer(s.accounts.map((one) => `${one}  person`).join('\n'));
      if (command === 'invite' && more[0] === '--handle') {
        const [, handle, anew] = more;
        if (anew && s.faults.includes('anew')) refuse('it is given as: invite [--handle <handle>]', 2);
        if (`board-ws-${handle}` in s.objects.container && !s.invited.includes(handle) && !more.includes('--take-listed')) refuse(`Failed: the handle "${handle}" is taken by a workspace`);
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
