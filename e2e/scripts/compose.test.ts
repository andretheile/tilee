// The compose files for a computer of one's own: compose.workspace.yaml gives a workspace what a server's scripts
// give each of theirs, point by point, and compose.connector.yaml a connector no more than it needs. The files are
// read as text; no Docker is needed.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './support/docker.ts';

const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const IGNORED = ['.dockerignore', ...fs.readdirSync(path.join(ROOT, 'docker')).filter((name) => name.endsWith('.dockerignore')).map((name) => `docker/${name}`)];

/** The lines of one service, without comments. */
function service(compose: string, name: string): string {
  const lines = compose.split('\n').filter((line) => !line.trimStart().startsWith('#'));
  const start = lines.indexOf(`  ${name}:`);
  expect(start, name).toBeGreaterThan(-1);
  const end = lines.findIndex((line, i) => i > start && /^ {0,2}\S/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

/** The container that prepares the volumes: root, without a network, with four rights and the token from its file. */
function prepares(compose: string, name: string, token: string): string {
  const prep = service(compose, name);
  expect(prep).toContain('network_mode: none');
  expect(prep).toMatch(/user: "0"/);
  expect(prep).toMatch(/cap_drop:\n\s+- ALL\n\s+cap_add:\n\s+- CHOWN\n\s+- DAC_OVERRIDE\n\s+- FOWNER\n\s+- FSETID/);
  expect(prep).toContain('no-new-privileges:true');
  expect(prep).toMatch(new RegExp(`- --token-file\\n\\s+- /run/secrets/${token}`));
  expect(prep).toMatch(new RegExp(`secrets:\\n\\s+- ${token}`));
  expect(prep).not.toMatch(/environment:|\/bin\/sh/);
  // Never pulled from a registry: the image is the one built here.
  expect(prep).toContain('pull_policy: never');
  return prep;
}

/** The token's file has one place and one name, which every build context and git leave out. */
function keepsTheToken(compose: string, name: string): void {
  expect(compose).toMatch(new RegExp(`^secrets:\\n {2}${name.replace('-', '_')}:\\n {4}file: \\./${name}$`, 'm'));
  expect(compose).not.toMatch(/BOARD_TOKEN|b[wc]_[A-Za-z0-9_-]{43}/);
  for (const file of IGNORED) expect(read(file).split('\n'), file).toContain(name);
  expect(read('.gitignore').split('\n')).toContain(`/${name}`);
}

const REACHES_THE_COMPUTER = /ports:|privileged|docker\.sock|network_mode/;
/** The volumes in the short form that a service mounts. */
const mounts = (text: string) => [...text.matchAll(/^\s+- (\S+:\/\S*)$/gm)].map(([, mount]) => mount);

describe('compose.workspace.yaml', () => {
  const compose = read('compose.workspace.yaml');
  const add = read('scripts/add-workspace');
  const lib = read('scripts/lib.sh');
  const workspace = service(compose, 'workspace');

  it('prepares the volumes as a server does', () => {
    expect(lib).toMatch(/--network none[\s\S]*--cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add FSETID[\s\S]*--security-opt no-new-privileges:true[\s\S]*--user 0/);
    const prep = prepares(compose, 'workspace-prep', 'workspace_token');
    for (const text of [prep, workspace]) expect(mounts(text)).toEqual(['workspace-repo:/workspace', 'workspace-home:/home', 'workspace-db:/var/lib/board/db', 'workspace-files:/files']);
    keepsTheToken(compose, 'workspace-token');
    expect(read('.env.workspace.example')).not.toMatch(/^BOARD_TOKEN=/m);
    expect(workspace).toContain('pull_policy: build');
    expect(compose).not.toMatch(/ghcr\.io|docker\.io/);
  });

  it('gives the workspace a server\'s rights, limits, stop time and network, and nothing of the computer', () => {
    const pairs: [inScript: RegExp, here: RegExp][] = [
      [/--cap-drop ALL \\\n\s+--cap-add SETUID --cap-add SETGID --cap-add NET_ADMIN/, /cap_drop:\n\s+- ALL\n\s+cap_add:\n\s+- SETUID\n\s+- SETGID\n\s+- NET_ADMIN/],
      [/--security-opt no-new-privileges:true/, /no-new-privileges:true/],
      [/--memory "\$MEMORY" --memory-swap "\$MEMORY"/, /mem_limit: \$\{BOARD_WS_MEMORY:-2g\}\n\s+memswap_limit: \$\{BOARD_WS_MEMORY:-2g\}/],
      [/--stop-timeout 30/, /stop_grace_period: 30s/],
      [/--log-driver json-file --log-opt max-size=10m --log-opt max-file=3/, /logging:\n\s+driver: json-file\n\s+options:\n\s+max-size: 10m\n\s+max-file: "3"/],
      [/--pids-limit "\$PIDS"/, /pids_limit: \$\{BOARD_WS_PIDS:-1024\}/],
      [/--cpus "\$CPUS"/, /cpus: \$\{BOARD_WS_CPUS:-2\}/],
      [/--hostname workspace/, /hostname: workspace/],
      [/--restart unless-stopped/, /restart: unless-stopped/],
      [/--network "\$NETWORK"/, /networks:\n\s+- workspace/],
      [/--env BOARD_ALLOWANCE=/, /BOARD_ALLOWANCE: \$\{BOARD_WS_ALLOWANCE:-8g\}/],
    ];
    for (const [inScript, here] of pairs) {
      expect(add).toMatch(inScript);
      expect(workspace).toMatch(here);
    }
    // Docker's default runtime, runc: with it the image's separations are tested.
    expect(add).not.toMatch(/--runtime|HostConfig\.Runtime/);
    expect(workspace).not.toMatch(/^\s+runtime:/m);
    expect(compose).toMatch(/^networks:\n {2}workspace: \{\}/m);
    expect(workspace).not.toMatch(REACHES_THE_COMPUTER);
  });

  it('mounts the assistant\'s notes and the kept originals on their own, as a server does', () => {
    // The preparing container makes the two folders; only the workspace has them as mounts.
    const own = [...workspace.matchAll(/- type: (\S+)\n\s+source: (\S+)\n\s+target: (\S+)\n\s+volume:\n\s+subpath: (\S+)\n/g)].map((mount) => mount.slice(1).join(' '));
    expect(own).toEqual(['volume workspace-repo /workspace/memory memory', 'volume workspace-files /files/kept kept']);
    expect(compose.match(/- type: /g)).toHaveLength(own.length);
    const theirs = [...add.matchAll(/--mount "type=volume,source=\$(\w+)_VOLUME,target=(\S+),volume-subpath=(\w+)"/g)].map(([, volume, target, subpath]) => `volume workspace-${volume!.toLowerCase()} ${target} ${subpath}`);
    expect(theirs).toEqual(own);
    expect(add.match(/--mount /g)).toHaveLength(theirs.length);
    expect(lib).not.toMatch(/volume-subpath|\/workspace\/memory/);
  });

  it('sends its token unencrypted to no host; a server\'s scripts name theirs, and only for http', () => {
    expect(compose).not.toContain('BOARD_HUB_PLAIN_HTTP_HOST');
    expect(add).toMatch(/if \[\[ "\$HUB_URL" == http:\/\/\* \]\]; then[\s\S]*BOARD_HUB_PLAIN_HTTP_HOST=\$plain_host/);
    expect(add).toContain('${PLAIN_HTTP_ENV[@]+"${PLAIN_HTTP_ENV[@]}"}');
  });

  it('opens a terminal in the CLI\'s home: the documented commands and the page name it', () => {
    expect(workspace).toMatch(/^ {4}working_dir: \/$/m);
    const commands = [...read('docker/README.md').matchAll(/docker compose -f compose\.workspace\.yaml exec [^`]*/g)].map(([command]) => command);
    expect(commands.length).toBeGreaterThan(1);
    for (const command of commands) expect(command).toMatch(/--workdir \/home\/(opencode|<the CLI's user>) /);
    expect(read('shell/src/agents/AgentsDetails.tsx')).toContain("exec --user <the AI’s user> --workdir /home/<the AI’s user> workspace <its command>");
  });
});

describe('every compose file', () => {
  it('lets the log of a container that goes on running grow to 3 files of 10 MB, no further', () => {
    const files = [...fs.readdirSync(ROOT).filter((name) => /^compose\b.*\.yaml$/.test(name)), ...fs.readdirSync(path.join(ROOT, 'compose')).map((name) => `compose/${name}`)];
    let lasting = 0;
    for (const file of files) {
      const compose = read(file);
      const services = /^services:\n([\s\S]*?)(?=^\S|$(?![\s\S]))/m.exec(compose)?.[1] ?? '';
      for (const [, name] of services.matchAll(/^ {2}([\w-]+):$/gm)) {
        const text = service(compose, name!);
        // A file that only adds to a service of another one names no image, or another image for the same container.
        if (!/^ {4}image: /m.test(text) || !/^ {4}restart: /m.test(text) || /^ {4}restart: "no"$/m.test(text)) continue;
        lasting += 1;
        expect(text, `${file}: ${name}`).toMatch(/^ {4}logging:\n {6}driver: json-file\n {6}options:\n {8}max-size: 10m\n {8}max-file: "3"$/m);
      }
    }
    expect(lasting).toBeGreaterThan(5);
  });

  it('is there under each name that the instructions give it', () => {
    const pages = ['.env.example', 'README.md', 'CONTRIBUTING.md', 'docker/README.md', ...fs.readdirSync(path.join(ROOT, 'docs'), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`)];
    const named = pages.flatMap((page) => [...read(page).matchAll(/(?<![\w-])compose[./][\w.-]+\.yaml/g)].map(([file]) => ({ page, file })));
    expect(named.length).toBeGreaterThan(100);
    expect(named.filter(({ file }) => !fs.existsSync(path.join(ROOT, file)))).toEqual([]);
  });
});

describe('compose.connector.yaml', () => {
  const compose = read('compose.connector.yaml');
  const connector = service(compose, 'connector');

  it('prepares the home volume alone', () => {
    const prep = prepares(compose, 'connector-prep', 'connector_token');
    expect(prep).toMatch(/- forward\n\s+- --connector\n/);
    for (const text of [prep, connector]) expect(mounts(text)).toEqual(['connector-home:/home']);
    keepsTheToken(compose, 'connector-token');
  });

  it('starts the workspace\'s image without agent programs, with three rights and little memory, again whenever it ends', () => {
    // An image of its own: a workspace on the same computer keeps its own, which has its agents.
    for (const text of [service(compose, 'connector-prep'), connector]) expect(text).toMatch(/image: \$\{TILEE_CONNECTOR_IMAGE:-tilee-connector:local\}/);
    expect(connector).toContain('dockerfile: docker/workspace.Dockerfile');
    for (const agent of ['CLAUDE', 'CODEX', 'GROK', 'ANTIGRAVITY', 'COPILOT', 'OPENCODE']) expect(connector).toContain(`WITH_${agent}: "0"`);
    expect(connector).toContain('command: ["--connector"]');
    expect(connector).toMatch(/cap_drop:\n\s+- ALL\n\s+cap_add:\n\s+- SETUID\n\s+- SETGID\n\s+- NET_ADMIN/);
    expect(connector).toContain('restart: unless-stopped');
    expect(connector).toMatch(/mem_limit: \$\{BOARD_CONNECTOR_MEMORY:-512m\}\n\s+memswap_limit: \$\{BOARD_CONNECTOR_MEMORY:-512m\}/);
    expect(connector).not.toMatch(REACHES_THE_COMPUTER);
  });
});

it('the workspace\'s image is not built when anything it copies looks like a token', () => {
  expect(read('docker/workspace.Dockerfile')).toMatch(/RUN if grep -rsEIl '\(bw\|bc\)_\[A-Za-z0-9_-\]\{43\}' \/opt\/board \/etc\/board [^\n]*; then[^\n]*exit 1; fi/);
  const { stdout } = spawnSync('grep', ['-rEIl', '(bw|bc)_[A-Za-z0-9_-]{43}', 'workspace-template', 'docker'], { cwd: ROOT, encoding: 'utf8' });
  expect(stdout).toBe('');
});
