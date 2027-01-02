// The hub's settings and the compose files (docs/running-a-server.md, "The hub's settings"). Every setting
// the hub reads from its environment reaches the hub's container from .env, or is fixed in
// compose.yaml or the image on purpose; every setting a compose file gives the hub is one the hub
// still reads; and .env.example and docs/running-a-server.md name each one. A setting the hub reads but compose
// never passes is a switch that does nothing on a server. (Compose passes a setting that is not in .env
// as empty, which the hub takes for not set: crates/kit/src/settings.rs.)

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './support/docker.ts';

const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const COMPOSE_FILES = ['compose.yaml', 'compose/proxy.yaml', 'compose/one-name.yaml', 'compose/address.yaml', 'compose/own-authority.yaml', 'compose/tailscale.yaml', 'compose/ipv6.yaml', 'compose/traefik.yaml', 'compose/traefik.acme.yaml', 'compose/embed.yaml', 'compose/speech.yaml', 'compose/mail.yaml', 'compose/privacy.yaml', 'compose/imprint.yaml', 'compose/terms.yaml', 'compose/telegram.yaml', 'compose/metrics.yaml', 'compose/events.yaml', 'compose/gallery.yaml', 'compose/oidc.yaml', 'compose/model.yaml', 'compose/model.nvidia.yaml', 'compose/model.vulkan.yaml', 'compose/model-key.yaml'];

/**
 * Set by a file that switches a part on, to the same value on every server, and by no other file
 * (compose/embed.yaml sets the hub's EMBED_URL; without the file there is none).
 */
const SET_BY_FILE: Record<string, { file: string; value: string }> = {
  EMBED_URL: { file: 'compose/embed.yaml', value: 'http://board-embed:8080' },
  SPEECH_URL: { file: 'compose/speech.yaml', value: 'http://board-speech:8080' },
  // Where the certificate of a home server's own authority is mounted.
  OWN_AUTHORITY_FILE: { file: 'compose/own-authority.yaml', value: '/run/own-authority/root.crt' },
  // Where the relay's password file and the privacy notice are mounted.
  SMTP_PASSWORD_FILE: { file: 'compose/mail.yaml', value: '/run/secrets/smtp-password' },
  PRIVACY_FILE: { file: 'compose/privacy.yaml', value: '/run/board/privacy.md' },
  // Where the imprint is mounted.
  IMPRINT_FILE: { file: 'compose/imprint.yaml', value: '/run/board/imprint.md' },
  // Where the terms of use are mounted.
  TERMS_FILE: { file: 'compose/terms.yaml', value: '/run/board/terms.md' },
  // Where the bot's token file is mounted.
  TELEGRAM_TOKEN_FILE: { file: 'compose/telegram.yaml', value: '/run/secrets/telegram-token' },
  // Where the gallery App's private key is mounted.
  GALLERY_APP_KEY_FILE: { file: 'compose/gallery.yaml', value: '/run/secrets/gallery-app-key.pem' },
  // Where the token file of the listener for Prometheus is mounted.
  METRICS_TOKEN_FILE: { file: 'compose/metrics.yaml', value: '/run/secrets/metrics-token' },
  // Where the token file of the way out for events is mounted.
  EVENTS_TOKEN_FILE: { file: 'compose/events.yaml', value: '/run/secrets/events-token' },
  // Where the identity providers' file is mounted.
  OIDC_FILE: { file: 'compose/oidc.yaml', value: '/run/secrets/oidc.json' },
  // Where the key of a model on another machine is mounted.
  MODEL_KEY_FILE: { file: 'compose/model-key.yaml', value: '/run/secrets/model-key' },
};
/**
 * Passed from .env by a file that switches a part on, and by no other file (compose/mail.yaml).
 * Required ones are written ${NAME:?…}, so that compose stops while .env lacks them; optional ones
 * ${NAME:-}.
 */
const FROM_ENV_BY_FILE: Record<string, { file: string; required: boolean }> = {
  MAIL_FROM: { file: 'compose/mail.yaml', required: true },
  SMTP_HOST: { file: 'compose/mail.yaml', required: true },
  SMTP_USER: { file: 'compose/mail.yaml', required: true },
  SMTP_PORT: { file: 'compose/mail.yaml', required: false },
  SMTP_TLS: { file: 'compose/mail.yaml', required: false },
  MAIL_PER_HOUR: { file: 'compose/mail.yaml', required: false },
  ADMIN_MAIL: { file: 'compose/mail.yaml', required: false },
  GALLERY_APP_ID: { file: 'compose/gallery.yaml', required: false },
  GALLERY_PROPOSE_REPOSITORY: { file: 'compose/gallery.yaml', required: false },
};
/** The settings of the services beside the hub from .env (compose/embed.yaml, compose/speech.yaml, compose/model.yaml), with the default each has there. */
const SERVICE_FROM_ENV: Record<string, string> = {
  EMBED_BACKEND: 'model', EMBED_MEMORY: '3g', EMBED_CPUS: '2',
  SPEECH_BACKEND: 'model', SPEECH_MEMORY: '2g', SPEECH_CPUS: '2',
  MODEL_FOLDER: './models', MODEL_MEMORY: '16g', MODEL_CPUS: '2',
};
/** Those without which such a service does not start, and the file that asks for each. */
const SERVICE_NEEDS: Record<string, string> = { MODEL_FILE: 'compose/model.yaml', MODEL_CARD_GROUP: 'compose/model.vulkan.yaml' };

/** Set to these values in compose.yaml, the same on every server. */
const FIXED_IN_COMPOSE: Record<string, string> = { MODE: 'server', HOST: '0.0.0.0', DATA_DIR: '/data', ALLOWED_HOSTS: 'hub:4400' };
/** Set by the image (docker/hub.Dockerfile): the ports compose maps and the proxies use, where the page and the gallery are in it, and the commit, release and repository of the build. */
const FIXED_IN_IMAGE = ['PORT', 'WIDGET_PORT', 'SHELL_DIST_DIR', 'GALLERY_DIR', 'REVISION', 'BUILD_RELEASE', 'BUILD_SOURCE'];
/** Read by the hub, but passed by no file here: local mode's workspace, the tests' stand-ins for Telegram, the gallery's host and the provider of paid models, and an operator's own certificate authorities, which a file of theirs mounts. */
const NOT_PASSED = ['WORKSPACE_DIR', 'TELEGRAM_API_URL', 'GALLERY_API_URL', 'OPENROUTER_URL', 'EXTRA_CA_FILE'];
/** Words in the hub's sources that are written as settings are, and are none. */
const NO_SETTINGS = ['GET', 'METRICS_TOKEN', 'EVENTS_TOKEN', 'TELEGRAM_TOKEN', 'TELEGRAM_BOT_TOKEN', 'GALLERY_APP_KEY', 'GALLERY_TOKEN', 'GITHUB_TOKEN'];

/** Other programs than the hub, with an environment of their own. */
const OTHER_PROGRAMS = /^crates\/(link|node|front|provisioner|ready|runner|trial|workspace)\//;

/** Every setting the hub reads: the words in capitals of those of its sources that ask its environment (`Env`), tests left out. */
function hubReads(): Set<string> {
  const names = new Set<string>();
  for (const file of fs.globSync('crates/*/src/**/*.rs', { cwd: ROOT })) {
    const text = read(file).split(/#\[cfg\(test\)\]\nmod \w+ \{/)[0]!;
    if (OTHER_PROGRAMS.test(file) || /tests?\.rs$/.test(file) || !/\bEnv\b|\benv\.[a-z_]+\("[A-Z]/.test(text)) continue;
    for (const [, name] of text.matchAll(/"([A-Z][A-Z0-9_]*)"/g)) if (!NO_SETTINGS.includes(name!)) names.add(name!);
  }
  return names;
}

/** The hub service's `environment` in a compose file, as written: name to value. */
function composeEnvironment(file: string): Map<string, string> {
  const lines = read(file).split('\n');
  const out = new Map<string, string>();
  const hub = lines.findIndex((line) => /^ {2}hub:\s*$/.test(line));
  if (hub === -1) return out;
  let i = hub + 1;
  for (; i < lines.length && !/^ {2}\S/.test(lines[i]!) && !/^\S/.test(lines[i]!); i++) {
    if (/^ {4}environment:\s*$/.test(lines[i]!)) break;
  }
  if (!/^ {4}environment:\s*$/.test(lines[i] ?? '')) return out;
  for (i += 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(#.*)?$/.test(line)) continue;
    const entry = /^ {6}([A-Z][A-Z0-9_]*):\s*(.*?)\s*$/.exec(line);
    if (!entry) break;
    out.set(entry[1]!, entry[2]!.replace(/^"(.*)"$/, '$1'));
  }
  return out;
}

/** What the image sets with ENV in its last stage. */
function imageEnvironment(): Set<string> {
  const dockerfile = read('docker/hub.Dockerfile');
  const image = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
  return new Set([...image.matchAll(/\b([A-Z][A-Z0-9_]*)=/g)].map((m) => m[1]!));
}

/** The settings compose.yaml passes from .env: written as ${NAME:-}, empty when .env has none. */
function passedFromEnv(): string[] {
  return [...composeEnvironment('compose.yaml')].filter(([name, value]) => value === `\${${name}:-}`).map(([name]) => name);
}

describe('the settings the hub reads, and the compose files', () => {
  it('every setting the hub reads reaches its container from .env, or is fixed there on purpose', () => {
    const base = composeEnvironment('compose.yaml');
    const image = imageEnvironment();
    const wrong: string[] = [];
    for (const name of [...hubReads()].sort()) {
      if (name in FIXED_IN_COMPOSE) {
        if (base.get(name) !== FIXED_IN_COMPOSE[name]) wrong.push(`${name}: compose.yaml should set it to ${FIXED_IN_COMPOSE[name]}`);
      } else if (FIXED_IN_IMAGE.includes(name)) {
        if (!image.has(name)) wrong.push(`${name}: the image should set it`);
        if (COMPOSE_FILES.some((file) => composeEnvironment(file).has(name))) wrong.push(`${name}: fixed by the image, so no compose file should set it`);
      } else if (NOT_PASSED.includes(name)) {
        if (COMPOSE_FILES.some((file) => composeEnvironment(file).has(name))) wrong.push(`${name}: listed here as passed by no file`);
      } else if (name in SET_BY_FILE) {
        const { file, value } = SET_BY_FILE[name]!;
        if (composeEnvironment(file).get(name) !== value) wrong.push(`${name}: ${file} should set it to ${value}`);
        for (const other of COMPOSE_FILES.filter((f) => f !== file)) if (composeEnvironment(other).has(name)) wrong.push(`${name}: only ${file} sets it, not ${other}`);
      } else if (name in FROM_ENV_BY_FILE) {
        const { file, required } = FROM_ENV_BY_FILE[name]!;
        const value = composeEnvironment(file).get(name) ?? '';
        const ok = required ? value.startsWith(`\${${name}:?`) && value.endsWith('}') : value === `\${${name}:-}`;
        if (!ok) wrong.push(`${name}: ${file} should pass it from .env as ${required ? `\${${name}:?<message>}` : `\${${name}:-}`} (found ${JSON.stringify(value || 'nothing')})`);
        for (const other of COMPOSE_FILES.filter((f) => f !== file)) if (composeEnvironment(other).has(name)) wrong.push(`${name}: only ${file} passes it, not ${other}`);
      } else if (base.get(name) !== `\${${name}:-}`) {
        wrong.push(`${name}: the hub reads it, so compose.yaml must pass it from .env as \${${name}:-} (found ${JSON.stringify(base.get(name) ?? 'nothing')})`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('every setting a compose file gives the hub is one the hub still reads, and the lists here are current', () => {
    const reads = hubReads();
    for (const file of COMPOSE_FILES) {
      for (const name of composeEnvironment(file).keys()) expect(reads.has(name), `${file} gives the hub ${name}, which it does not read`).toBe(true);
    }
    for (const name of [...Object.keys(FIXED_IN_COMPOSE), ...FIXED_IN_IMAGE, ...NOT_PASSED, ...Object.keys(SET_BY_FILE), ...Object.keys(FROM_ENV_BY_FILE)]) {
      expect(reads.has(name), `${name} is listed in this test, but the hub does not read it`).toBe(true);
    }
    // The parser of this test found what it should: the plain file has its hub environment.
    expect(passedFromEnv()).toEqual(expect.arrayContaining(['APP_NAME', 'PAGES', 'EXPLORE', 'MAX_PAGE_ACCOUNTS', 'DATA_LIMIT_MB']));
  });

  it('.env.example and docs/running-a-server.md name every setting passed from .env', () => {
    const example = read('.env.example');
    const readme = read('docs/running-a-server.md');
    for (const name of [...passedFromEnv(), ...Object.keys(SERVICE_FROM_ENV), ...Object.keys(SERVICE_NEEDS), ...Object.keys(FROM_ENV_BY_FILE)]) {
      expect(example, `.env.example: ${name}`).toMatch(new RegExp(`^#?${name}=`, 'm'));
      expect(readme, `docs/running-a-server.md: ${name}`).toContain(`\`${name}\``);
    }
    for (const name of Object.keys(SET_BY_FILE)) expect(readme, `docs/running-a-server.md`).toContain(`\`${name}\``);
    // Its list names every optional compose file, and one example line adds the usual ones.
    for (const file of COMPOSE_FILES.filter((f) => f !== 'compose.yaml')) expect(example, file).toMatch(new RegExp(`^#.*\\b${file.replace(/\./g, '\\.')}\\b`, 'm'));
    expect(example).toMatch(/^#COMPOSE_FILE=.*compose\/embed\.yaml:compose\/speech\.yaml:compose\/mail\.yaml:compose\/privacy\.yaml:compose\/imprint\.yaml:compose\/terms\.yaml$/m);
  });

  it.each([
    { word: 'embed', files: ['crates/embed/src/main.rs'], reads: ['EMBED_BACKEND', 'EMBED_MODEL_DIR', 'EMBED_PORT', 'EMBED_RUNTIME'] },
    { word: 'speech', files: ['docker/speech/server.py', 'docker/speech/backends.py'], reads: ['SPEECH_BACKEND', 'SPEECH_MODEL_DIR', 'SPEECH_PORT', 'SPEECH_TEST_DELAY_MS'] },
  ])('compose/$word.yaml gives the service its settings from .env, and the service and the hub one internal network', ({ word, files, reads }) => {
    const text = read(`compose/${word}.yaml`);
    const its = `${word.toUpperCase()}_`;
    for (const [name, fallback] of Object.entries(SERVICE_FROM_ENV).filter(([name]) => name.startsWith(its))) expect(text).toContain(`\${${name}:-${fallback}}`);
    // What the service reads: its backend from compose, the rest fixed by the image or for its own tests.
    const service = files.map(read).join('');
    expect([...new Set([...service.matchAll(/\b(?:os\.environ\.get|setting)\("([A-Z][A-Z0-9_]*)"/g)].map((m) => m[1]!))].sort()).toEqual(reads);
    expect(text).toContain(`\nnetworks:\n  ${word}:\n    name: board-${word}\n    internal: true\n`);
    expect(text).not.toMatch(/^\s*ports:/m);
    // The service is on that network and on no other; the hub joins it.
    expect(text).toMatch(new RegExp(`\\n {2}${word}:\\n[\\s\\S]*\\n {4}networks:\\n {6}- ${word}\\n\\nnetworks:`));
    expect(text).toContain(`\n  hub:\n    environment:\n      ${its}URL: http://board-${word}:8080\n    networks:\n      - ${word}\n`);
  });

  it('compose/model.yaml gives the program with the model what the hub counts on, and only the hub reaches it', () => {
    const text = read('compose/model.yaml');
    for (const [name, fallback] of Object.entries(SERVICE_FROM_ENV).filter(([name]) => name.startsWith('MODEL_'))) expect(text).toContain(`\${${name}:-${fallback}}`);
    for (const [name, file] of Object.entries(SERVICE_NEEDS)) expect(read(file)).toContain(`\${${name}:?${file} needs ${name}, `);
    // With neither set, the program has room for as much as the hub lets runs ask for.
    const hubs = read('crates/model/src/lib.rs');
    const context = Number(/const CONTEXT: u64 = ([\d_]+);/.exec(hubs)![1]!.replaceAll('_', ''));
    expect(text).toContain(`LLAMA_ARG_KV_UNIFIED_PER_SLOT: \${MODEL_CONTEXT:-${context}}\n`);
    expect(hubs).toContain('env.count("MODEL_AT_ONCE", 1, 1000, 1)');
    expect(text).toContain(`      MODEL_AT_ONCE: \${MODEL_AT_ONCE:-1}\n      MODEL_CONTEXT: \${MODEL_CONTEXT:-${context}}\n`);
    // A place more than that for the short answer beside them, in the same room.
    expect(text).toContain('--parallel $$((MODEL_AT_ONCE + 1)) --ctx-size $$((MODEL_AT_ONCE * MODEL_CONTEXT))\n');
    expect(composeEnvironment('compose/model.yaml').get('MODEL_BESIDE')).toBe('1');
    // compose.yaml passes the address from .env, for a model on another machine; here it is this one.
    expect(composeEnvironment('compose/model.yaml').get('MODEL_URL')).toBe('http://board-model:8080');
    expect(text).toContain('\n    networks:\n      - model\n\nnetworks:\n  model:\n    name: board-model\n    internal: true\n');
    expect(text).not.toMatch(/^\s*ports:/m);
    // One release of the program in all three files, each image with its checksum.
    const releases = ['compose/model.yaml', 'compose/model.nvidia.yaml', 'compose/model.vulkan.yaml'].map((file) => /\n {4}image: ghcr\.io\/ggml-org\/llama\.cpp:server-(?:cuda-|vulkan-)?(b\d+)@sha256:[0-9a-f]{64}\n/.exec(read(file))?.[1]);
    expect(new Set(releases).size).toBe(1);
    expect(releases[0]).toBeDefined();
  });

  // What the operator writes themselves: secrets, and the server's texts.
  const mounted = Object.entries(SET_BY_FILE).filter(([, { value }]) => /^\/run\/(board|secrets)\//.test(value));
  it.each(mounted)('the file of %s is mounted read-only where the setting names it, never made by Docker, and in neither git nor an image', (name, { file, value }) => {
    const own = path.basename(value);
    expect(read(file)).toContain(`
      - type: bind
        source: ./${own}
        target: ${value}
        read_only: true
        bind:
          create_host_path: false
`);
    expect(composeEnvironment(file).get(name)).toBe(value);
    expect(read('.gitignore').split('\n')).toContain(`/${own}`);
    expect(read('.dockerignore').split('\n')).toContain(own);
  });

  it('a home server’s own authority is mounted read-only and never made by Docker: the hub gets its certificate alone, and only Caddy its key', () => {
    const [hub, caddy] = read('compose/own-authority.yaml').split('\n  caddy:\n') as [string, string];
    const mounts = (source: string, target: string) => `
      - type: bind
        source: ${source}
        target: ${target}
        read_only: true
        bind:
          create_host_path: false
`;
    expect(hub).toContain(mounts('./own-authority/root.crt', SET_BY_FILE.OWN_AUTHORITY_FILE!.value));
    expect(caddy).toContain(mounts('./own-authority', '/own-authority'));
    expect(read('.gitignore').split('\n')).toContain('/own-authority/');
    expect(read('.dockerignore').split('\n')).toContain('own-authority');
  });

  it('the relay’s password is in a file of its own, never in a setting', () => {
    for (const file of [...COMPOSE_FILES, '.env.example']) expect(read(file), file).not.toMatch(/SMTP_PASSWORD\b(?!_FILE)/);
  });

  it('the server’s numbers and events are on an internal network of their own, at one fixed address, and on no port of the machine', () => {
    const text = read('compose/metrics.yaml');
    expect(text).toMatch(/\nx-metrics-address: &metrics-address \$\{METRICS_ADDRESS:-192\.168\.241\.14\}\n/);
    expect(composeEnvironment('compose/metrics.yaml').get('METRICS_HOST')).toBe('*metrics-address');
    expect(composeEnvironment('compose/metrics.yaml').get('METRICS_PORT')).toBe('${METRICS_PORT:-9464}');
    expect(text).toMatch(/\n {4}networks:\n {6}metrics:\n {8}ipv4_address: \*metrics-address\n/);
    expect(text).toMatch(/\nnetworks:\n(?: {2}#.*\n)* {2}metrics:\n {4}name: board-metrics\n {4}internal: true\n/);
    for (const file of ['compose/metrics.yaml', 'compose/events.yaml']) expect(read(file), file).not.toMatch(/^\s*ports:/m);
    // The plain file opens the page and the tiles, on this machine alone unless told otherwise.
    const ports = /\n {4}ports:\n((?: {6}- .*\n)+)/.exec(read('compose.yaml'))?.[1];
    expect(ports).toBe('      - "${BIND_ADDRESS:-127.0.0.1}:4400:4400"\n      - "${BIND_ADDRESS:-127.0.0.1}:4401:4401"\n');
  });

  it('docs/running-a-server.md says how sign-in with an identity provider, the imprint and the terms are set up, with made-up values only', () => {
    const readme = read('docs/running-a-server.md');
    expect(readme).toContain('### Sign-in with an identity provider');
    expect(readme).toContain('https://BOARD_HOST/api/signin/oidc/<id>/callback');
    expect(readme).toContain('`mailProven`');
    expect(readme).toContain('"issuer": "https://id.example.org"');
    expect(readme).toContain('Your name\nStreet and number\nPostcode and town\nCountry\n\nE-mail: you@example.org\n');
    expect(readme).toContain('### The terms of use');
  });
});
