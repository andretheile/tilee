// A workspace on one's own computer: how its workspace token is kept, as far as that needs no
// container: the hub's address and the token, the compose file against scripts/add-workspace, the
// token file of the preparing container. That no runner starts outside the image is in app.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, plainHttpAllowed } from '../src/config.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir, write } from './helpers.ts';

const ROOT = path.resolve(RUNNER_DIR, '..');
const EXEC = path.join(RUNNER_DIR, 'exec');
afterEach(() => cleanupTmp());

describe('the workspace token goes unencrypted only to this computer itself', () => {
  const token = `bw_${'a'.repeat(43)}`;
  const config = (url: string) => loadConfig({ BOARD_HUB_URL: url, BOARD_TOKEN: token, WORKSPACE_DIR: tmpDir() });

  it('http:// only for this computer itself and for the one host the server\'s scripts declare', () => {
    for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '[::1]', 'host.docker.internal']) expect(plainHttpAllowed(host), host).toBe(true);
    // Nothing guessed from a name's form: a dotless name may be completed to a machine of the home network.
    for (const host of ['hub', 'tilee', 'nas', 'router', 'fritz', 'hub-prod', 'app.localhost', 'evil.localhost', 'hub.example.org', '192.168.1.10', '10.0.0.1', '[2001:db8::1]', '']) expect(plainHttpAllowed(host), host).toBe(false);
    // The server's scripts name the hub's host on the workspace's network; exactly that one.
    expect(plainHttpAllowed('hub', 'hub')).toBe(true);
    expect(plainHttpAllowed('HUB', 'hub')).toBe(true);
    expect(plainHttpAllowed('nas', 'hub')).toBe(false);
    expect(config('http://hub.example.org')).toEqual({ error: expect.stringContaining('must use https for hub.example.org') });
    expect(config('http://tilee:4400')).toEqual({ error: expect.stringContaining('unencrypted') });
    expect(config('http://hub:4400')).toEqual({ error: expect.stringContaining('BOARD_HUB_PLAIN_HTTP_HOST') });
    expect(loadConfig({ BOARD_HUB_URL: 'http://hub:4400', BOARD_HUB_PLAIN_HTTP_HOST: 'hub', BOARD_TOKEN: token, WORKSPACE_DIR: tmpDir() })).toMatchObject({ token });
    for (const url of ['https://hub.example.org', 'https://tilee', 'http://127.0.0.1:9', 'http://localhost:4400', 'http://[::1]:4400', 'http://host.docker.internal:4400']) {
      expect(config(url), url).toMatchObject({ token });
    }
  });

  it('the server\'s scripts declare the host of their hub address, and only for http; the compose file for one\'s own computer declares none', () => {
    const add = fs.readFileSync(path.join(ROOT, 'scripts', 'add-workspace'), 'utf8');
    expect(add).toMatch(/if \[\[ "\$HUB_URL" == http:\/\/\* \]\]; then[\s\S]*BOARD_HUB_PLAIN_HTTP_HOST=\$plain_host/);
    expect(add).toContain('${PLAIN_HTTP_ENV[@]+"${PLAIN_HTTP_ENV[@]}"}');
    // The same parsing as the script's, for its default and for a setting with a path.
    const hostOf = (url: string) => spawnSync('bash', ['-c', 'u="$1"; h="${u#http://}"; h="${h%%[/:]*}"; printf %s "$h"', '-', url], { encoding: 'utf8' }).stdout;
    expect([hostOf('http://hub:4400'), hostOf('http://hub-a/x'), hostOf('http://10.250.0.2:4400/')]).toEqual(['hub', 'hub-a', '10.250.0.2']);
    expect(fs.readFileSync(path.join(ROOT, 'compose.workspace.yaml'), 'utf8')).not.toContain('BOARD_HUB_PLAIN_HTTP_HOST');
  });
});

describe('compose.workspace.yaml is what a server gives each workspace, point by point', () => {
  const compose = fs.readFileSync(path.join(ROOT, 'compose.workspace.yaml'), 'utf8');
  const addWorkspace = fs.readFileSync(path.join(ROOT, 'scripts', 'add-workspace'), 'utf8');
  const lib = fs.readFileSync(path.join(ROOT, 'scripts', 'lib.sh'), 'utf8');
  /** The lines of one service, without comments. */
  const service = (name: string) => {
    const lines = compose.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    const start = lines.findIndex((l) => l === `  ${name}:`);
    expect(start, name).toBeGreaterThan(-1);
    const end = lines.findIndex((l, i) => i > start && /^ {0,2}\S/.test(l));
    return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
  };
  const prep = service('workspace-prep');
  const ws = service('workspace');

  it('the preparing container: no network, root, the four rights, no-new-privileges, the token from a secret file and from no environment', () => {
    expect(lib).toMatch(/--network none[\s\S]*--cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add FSETID[\s\S]*--security-opt no-new-privileges:true[\s\S]*--user 0/);
    expect(prep).toContain('network_mode: none');
    expect(prep).toMatch(/user: "0"/);
    expect(prep).toMatch(/cap_drop:\n\s+- ALL\n\s+cap_add:\n\s+- CHOWN\n\s+- DAC_OVERRIDE\n\s+- FOWNER\n\s+- FSETID/);
    expect(prep).toContain('no-new-privileges:true');
    expect(prep).toMatch(/- --token-file\n\s+- \/run\/secrets\/workspace_token/);
    expect(prep).toMatch(/secrets:\n\s+- workspace_token/);
    expect(prep).not.toMatch(/environment:|BOARD_TOKEN\b|\/bin\/sh/);
    // One place and one name, which every build context leaves out: no setting can point it into one.
    expect(compose).toMatch(/^secrets:\n {2}workspace_token:\n {4}file: \.\/workspace-token$/m);
    expect(compose).not.toContain('BOARD_TOKEN_FILE');
    // Never pulled from a registry: the image is the one built here.
    expect(prep).toContain('pull_policy: never');
    expect(ws).toContain('pull_policy: build');
    expect(compose).not.toMatch(/ghcr\.io|docker\.io/);
  });

  it('the workspace: the server\'s rights, limits, stop time and network of its own; no token, no port, no folder of the computer, no Docker socket', () => {
    const pairs: Array<[RegExp, RegExp]> = [
      [/--cap-drop ALL \\\n\s+--cap-add SETUID --cap-add SETGID --cap-add NET_ADMIN/, /cap_drop:\n\s+- ALL\n\s+cap_add:\n\s+- SETUID\n\s+- SETGID\n\s+- NET_ADMIN/],
      [/--security-opt no-new-privileges:true/, /no-new-privileges:true/],
      [/--memory "\$MEMORY" --memory-swap "\$MEMORY"/, /mem_limit: \$\{BOARD_WS_MEMORY:-2g\}\n\s+memswap_limit: \$\{BOARD_WS_MEMORY:-2g\}/],
      [/--stop-timeout 30/, /stop_grace_period: 30s/],
      [/--pids-limit "\$PIDS"/, /pids_limit: \$\{BOARD_WS_PIDS:-1024\}/],
      [/--cpus "\$CPUS"/, /cpus: \$\{BOARD_WS_CPUS:-2\}/],
      [/--hostname workspace/, /hostname: workspace/],
      [/--restart unless-stopped/, /restart: unless-stopped/],
      [/--network "\$NETWORK"/, /networks:\n\s+- workspace/],
      [/--env BOARD_ALLOWANCE=/, /BOARD_ALLOWANCE: \$\{BOARD_WS_ALLOWANCE:-8g\}/],
      // The folder of kept originals, the file space's sub-folder, on a mount of its own.
      [
        /--volume "\$FILES_VOLUME:\/files" \\\n\s+--mount "type=volume,source=\$FILES_VOLUME,target=\/files\/kept,volume-subpath=kept" \\/,
        /- workspace-files:\/files\n(\s+#[^\n]*\n)?\s+- type: volume\n\s+source: workspace-files\n\s+target: \/files\/kept\n\s+volume:\n\s+subpath: kept\n/,
      ],
      // The assistant's notes, the repo's sub-folder memory, on a mount of its own as well.
      [
        /--volume "\$REPO_VOLUME:\/workspace" \\\n\s+--mount "type=volume,source=\$REPO_VOLUME,target=\/workspace\/memory,volume-subpath=memory" \\/,
        /- workspace-repo:\/workspace\n(\s+#[^\n]*\n)*\s+- type: volume\n\s+source: workspace-repo\n\s+target: \/workspace\/memory\n\s+volume:\n\s+subpath: memory\n/,
      ],
    ];
    for (const [server, own] of pairs) {
      expect(addWorkspace, String(server)).toMatch(server);
      expect(ws, String(own)).toMatch(own);
    }
    // Neither the server's script nor a compose file of this repository names a runtime: every
    // workspace runs under Docker's default, runc, with which the image's separations are tested.
    expect(addWorkspace).not.toMatch(/--runtime|HostConfig\.Runtime/);
    expect(ws).not.toMatch(/^\s+runtime:/m);
    expect(fs.readdirSync(ROOT).filter((f) => /^compose\.workspace\..+\.ya?ml$/.test(f))).toEqual([]);
    expect(compose).toMatch(/^networks:\n {2}workspace: \{\}/m);
    expect(ws).not.toMatch(/BOARD_TOKEN\b|ports:|privileged|docker\.sock|network_mode/);
    // Named volumes only: every volume line is `<name>:<path>`, never a path of the computer.
    for (const line of ws.split('\n').filter((l) => /^\s+- \S+:\//.test(l))) expect(line).toMatch(/^\s+- workspace-(repo|home|db|files):\//);
    // The same four volumes as a server's workspace.
    for (const where of ['/workspace', '/home', '/var/lib/board/db', '/files']) {
      expect(ws).toContain(`:${where}\n`);
      expect(prep).toContain(`:${where}`);
    }
    // A volume in the long form (the assistant's notes, the folder of kept originals) is a named one of
    // the four as well, never a bind of the computer's; and only the workspace has it: the preparing
    // container makes the sub-folders.
    const long = [...ws.matchAll(/- type: (\S+)\n\s+source: (\S+)\n\s+target: (\S+)\n(?:\s+volume:\n\s+subpath: (\S+)\n)?/g)].map((m) => m.slice(1).join(' '));
    expect(long).toEqual(['volume workspace-repo /workspace/memory memory', 'volume workspace-files /files/kept kept']);
    expect(ws.match(/- type: /g)?.length ?? 0).toBe(long.length);
    expect(addWorkspace.match(/--mount /g)?.length ?? 0).toBe(2);
    expect(prep).not.toContain('/files/kept');
    expect(prep).not.toContain('/workspace/memory');
    expect(lib).not.toMatch(/volume-subpath|\/workspace\/memory/);
  });

  it('the image\'s build fails when anything it copies holds a token\'s form, whatever its name', () => {
    const dockerfile = fs.readFileSync(path.join(ROOT, 'docker', 'workspace.Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/RUN if grep -rsEIl '\(bw\|bc\)_\[A-Za-z0-9_-\]\{43\}' \/opt\/board \/etc\/board [^\n]*; then[^\n]*exit 1; fi/);
    // What the image copies holds none today (the scan would refuse the repository itself otherwise).
    const found = spawnSync('grep', ['-rEIl', '(bw|bc)_[A-Za-z0-9_-]{43}', 'runner/exec', 'workspace-template', 'docker'], { cwd: ROOT, encoding: 'utf8' });
    expect(found.stdout).toBe('');
  });

  it('a terminal is opened in the CLI\'s home: the documented commands and the page name it, and without one the container starts it in /', () => {
    expect(ws).toMatch(/^ {4}working_dir: \/$/m);
    const readme = fs.readFileSync(path.join(ROOT, 'docker', 'README.md'), 'utf8');
    const execs = [...readme.matchAll(/docker compose -f compose\.workspace\.yaml exec [^`]*/g)].map((m) => m[0]);
    expect(execs.length).toBeGreaterThan(1);
    for (const e of execs) expect(e, e).toMatch(/--workdir \/home\/(opencode|<the CLI's user>) /);
    const agents = fs.readFileSync(path.join(ROOT, 'shell', 'src', 'components', 'Agents.tsx'), 'utf8');
    expect(agents).toContain("exec --user <the agent\\'s user> --workdir /home/<the agent\\'s user> workspace <its command>");
  });

  it('the token file is in no build context and no commit', () => {
    for (const f of ['.dockerignore', ...fs.readdirSync(path.join(ROOT, 'docker')).filter((n) => n.endsWith('.dockerignore')).map((n) => path.join('docker', n))]) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(/^workspace-token$/m);
    }
    expect(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')).toMatch(/^\/workspace-token$/m);
    expect(fs.readFileSync(path.join(ROOT, '.env.workspace.example'), 'utf8')).not.toMatch(/^BOARD_TOKEN=/m);
  });
});

describe('the preparing container reads the token from its file', () => {
  const read = (file: string) => spawnSync('python3', ['-I', '-B', '-c', [
    'import importlib.machinery, importlib.util, sys',
    `loader = importlib.machinery.SourceFileLoader('board_prep', ${JSON.stringify(path.join(EXEC, 'board-prep'))})`,
    'spec = importlib.util.spec_from_loader(loader.name, loader); m = importlib.util.module_from_spec(spec); loader.exec_module(m)',
    'print(m.read_token_file(sys.argv[1]) == sys.argv[2])',
  ].join('\n'), file, `bw_${'t'.repeat(43)}`], { encoding: 'utf8' });

  it('the first line, through no link; a file that holds no token, or none, is refused without printing what it holds', () => {
    const dir = tmpDir('token-');
    write(dir, 'good', `bw_${'t'.repeat(43)}\n`, 0o600);
    expect(read(path.join(dir, 'good')).stdout.trim()).toBe('True');
    write(dir, 'bad', 'not-a-token-SECRET-WORDS\n', 0o600);
    const bad = read(path.join(dir, 'bad'));
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('does not look like a workspace token');
    expect(bad.stderr).not.toContain('SECRET-WORDS');
    fs.symlinkSync(path.join(dir, 'good'), path.join(dir, 'link'));
    expect(read(path.join(dir, 'link')).status).toBe(1);
    const missing = read(path.join(dir, 'missing'));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('save the token in it first');
  });
});
