// The hub's settings and the compose files (docker/README.md, "The hub's settings"). Every setting
// the hub reads from its environment reaches the hub's container from .env, or is fixed in
// compose.yaml or the image on purpose; every setting a compose file gives the hub is one the hub
// still reads; and .env.example and docker/README.md name each one. A setting the hub reads but compose
// never passes is a switch that does nothing on a server. (Compose passes a setting that is not in .env
// as empty, which the hub takes for not set: crates/kit/src/settings.rs.)

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './support/docker.ts';

const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const COMPOSE_FILES = ['compose.yaml', 'compose.proxy.yaml', 'compose.traefik.yaml', 'compose.traefik.acme.yaml', 'compose.embed.yaml', 'compose.mail.yaml', 'compose.privacy.yaml', 'compose.imprint.yaml', 'compose.terms.yaml', 'compose.telegram.yaml', 'compose.metrics.yaml', 'compose.events.yaml', 'compose.gallery.yaml', 'compose.oidc.yaml'];

/**
 * Set by a file that switches a part on, to the same value on every server, and by no other file
 * (compose.embed.yaml sets the hub's EMBED_URL; without the file there is none).
 */
const SET_BY_FILE: Record<string, { file: string; value: string }> = {
  EMBED_URL: { file: 'compose.embed.yaml', value: 'http://board-embed:8080' },
  // Where the relay's password file and the privacy notice are mounted.
  SMTP_PASSWORD_FILE: { file: 'compose.mail.yaml', value: '/run/secrets/smtp-password' },
  PRIVACY_FILE: { file: 'compose.privacy.yaml', value: '/run/board/privacy.md' },
  // Where the imprint is mounted.
  IMPRINT_FILE: { file: 'compose.imprint.yaml', value: '/run/board/imprint.md' },
  // Where the terms of use are mounted.
  TERMS_FILE: { file: 'compose.terms.yaml', value: '/run/board/terms.md' },
  // Where the bot's token file is mounted.
  TELEGRAM_TOKEN_FILE: { file: 'compose.telegram.yaml', value: '/run/secrets/telegram-token' },
  // Where the gallery App's private key is mounted.
  GALLERY_APP_KEY_FILE: { file: 'compose.gallery.yaml', value: '/run/secrets/gallery-app-key.pem' },
  // Where the token file of the listener for Prometheus is mounted.
  METRICS_TOKEN_FILE: { file: 'compose.metrics.yaml', value: '/run/secrets/metrics-token' },
  // Where the token file of the way out for events is mounted.
  EVENTS_TOKEN_FILE: { file: 'compose.events.yaml', value: '/run/secrets/events-token' },
  // Where the identity providers' file is mounted.
  OIDC_FILE: { file: 'compose.oidc.yaml', value: '/run/secrets/oidc.json' },
};
/**
 * Passed from .env by a file that switches a part on, and by no other file (compose.mail.yaml).
 * Required ones are written ${NAME:?…}, so that compose stops while .env lacks them; optional ones
 * ${NAME:-}.
 */
const FROM_ENV_BY_FILE: Record<string, { file: string; required: boolean }> = {
  MAIL_FROM: { file: 'compose.mail.yaml', required: true },
  SMTP_HOST: { file: 'compose.mail.yaml', required: true },
  SMTP_USER: { file: 'compose.mail.yaml', required: true },
  SMTP_PORT: { file: 'compose.mail.yaml', required: false },
  SMTP_TLS: { file: 'compose.mail.yaml', required: false },
  MAIL_PER_HOUR: { file: 'compose.mail.yaml', required: false },
  ADMIN_MAIL: { file: 'compose.mail.yaml', required: false },
  GALLERY_APP_ID: { file: 'compose.gallery.yaml', required: false },
  GALLERY_PROPOSE_REPOSITORY: { file: 'compose.gallery.yaml', required: false },
};
/** The embedding service's settings from .env (compose.embed.yaml), with the default each has there. */
const SERVICE_FROM_ENV: Record<string, string> = { EMBED_BACKEND: 'model', EMBED_MEMORY: '3g', EMBED_CPUS: '2' };

/** Set to these values in compose.yaml, the same on every server. */
const FIXED_IN_COMPOSE: Record<string, string> = { MODE: 'server', HOST: '0.0.0.0', DATA_DIR: '/data', ALLOWED_HOSTS: 'hub:4400' };
/** Set by the image (docker/hub.Dockerfile): the ports compose maps and the proxies use, where the page and the gallery are in it, and the commit, release and repository of the build. */
const FIXED_IN_IMAGE = ['PORT', 'WIDGET_PORT', 'SHELL_DIST_DIR', 'GALLERY_DIR', 'REVISION', 'BUILD_RELEASE', 'BUILD_SOURCE'];
/** Read by the hub, but passed by no file here: local mode's workspace, the tests' stand-ins for Telegram and the gallery's host, and an operator's own certificate authorities, which a file of theirs mounts. */
const NOT_PASSED = ['WORKSPACE_DIR', 'TELEGRAM_API_URL', 'GALLERY_API_URL', 'EXTRA_CA_FILE'];
/** Words in the hub's sources that are written as settings are, and are none. */
const NO_SETTINGS = ['GET', 'METRICS_TOKEN', 'EVENTS_TOKEN', 'TELEGRAM_TOKEN', 'TELEGRAM_BOT_TOKEN'];
/** Of areas that are not in the new hub yet. Empty at the swap, and gone with it. */
const NOT_YET = [
  'ACCOUNTS_LEFT_SHOWN', 'BUILD_RELEASE', 'BUILD_SOURCE', 'EMBED_URL', 'EXPLORE', 'GALLERIES', 'GALLERY_API_URL', 'GALLERY_APP_ID', 'GALLERY_APP_KEY_FILE', 'GALLERY_DIR',
  'GALLERY_PROPOSE_REPOSITORY', 'GIVEN_FILES_ARRIVING_MB', 'GIVEN_FILES_MB_PER_DAY', 'HUB_IMAGE', 'MAILBOXES', 'MAX_ACCOUNTS', 'MAX_PAGE_ACCOUNTS', 'MAX_PEOPLE',
  'MAX_SIGNUPS_PER_DAY', 'MAX_WORKSPACES', 'OIDC_FILE', 'PRODUCT_GALLERY_URL', 'PUBLISH_ARRIVING_MB', 'PUBLISH_MB_PER_DAY', 'REGISTRATION', 'WORKSPACE_MODE',
];

/** Other programs than the hub, with an environment of their own. */
const OTHER_PROGRAMS = /^crates\/(link|node|front|provisioner|trial|workspace)\//;

/** Every setting the hub reads: the words in capitals of those of its sources that ask its environment (`Env`), tests left out. */
function hubReads(): Set<string> {
  const names = new Set(NOT_YET);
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

  it('.env.example and docker/README.md name every setting passed from .env', () => {
    const example = read('.env.example');
    const readme = read('docker/README.md');
    for (const name of [...passedFromEnv(), ...Object.keys(SERVICE_FROM_ENV), ...Object.keys(FROM_ENV_BY_FILE)]) {
      expect(example, `.env.example: ${name}`).toMatch(new RegExp(`^#?${name}=`, 'm'));
      expect(readme, `docker/README.md: ${name}`).toContain(`\`${name}\``);
    }
    for (const name of Object.keys(SET_BY_FILE)) expect(readme, `docker/README.md`).toContain(`\`${name}\``);
    // Its list names every optional compose file, and one example line adds the usual ones.
    for (const file of COMPOSE_FILES.filter((f) => f !== 'compose.yaml')) expect(example, file).toMatch(new RegExp(`^#.*\\b${file.replace(/\./g, '\\.')}\\b`, 'm'));
    expect(example).toMatch(/^#COMPOSE_FILE=.*compose\.embed\.yaml:compose\.mail\.yaml:compose\.privacy\.yaml:compose\.imprint\.yaml:compose\.terms\.yaml$/m);
  });

  it('compose.embed.yaml gives the service its settings from .env, and the service and the hub one internal network', () => {
    const text = read('compose.embed.yaml');
    for (const [name, fallback] of Object.entries(SERVICE_FROM_ENV)) expect(text).toContain(`\${${name}:-${fallback}}`);
    // What the service reads (embed/server.py): its backend from compose, the rest fixed by the image
    // or for its own tests.
    const service = read('embed/server.py');
    const reads = new Set([...service.matchAll(/os\.environ\.get\("([A-Z][A-Z0-9_]*)"/g)].map((m) => m[1]!));
    expect([...reads].sort()).toEqual(['EMBED_BACKEND', 'EMBED_MODEL_DIR', 'EMBED_PORT', 'EMBED_TEST_DELAY_MS', 'EMBED_TEST_LOAD_DELAY_MS']);
    expect(text).toMatch(/\nnetworks:\n {2}embed:\n {4}name: board-embed\n {4}internal: true\n/);
    expect(text).not.toMatch(/^\s*ports:/m);
    // The service is on that network and on no other; the hub joins it.
    expect(text).toMatch(/\n {2}embed:\n[\s\S]*\n {4}networks:\n {6}- embed\n\nnetworks:/);
    expect(text).toMatch(/\n {2}hub:\n {4}environment:\n {6}EMBED_URL: http:\/\/board-embed:8080\n {4}networks:\n {6}- embed\n/);
  });

  it('compose.gallery.yaml mounts the gallery App’s key read-only where GALLERY_APP_KEY_FILE names it, and never makes the file', () => {
    const text = read('compose.gallery.yaml');
    expect(text).toMatch(/\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/gallery-app-key\.pem\n {8}target: \/run\/secrets\/gallery-app-key\.pem\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    expect(read('.gitignore')).toMatch(/^\/gallery-app-key\.pem$/m);
    expect(read('.dockerignore')).toMatch(/^gallery-app-key\.pem$/m);
  });

  it('compose.oidc.yaml mounts the providers’ file read-only where OIDC_FILE names it, never makes the file, and the file is in neither git nor an image', () => {
    const text = read('compose.oidc.yaml');
    expect(text).toMatch(/\n {4}environment:\n(?: {6}#.*\n)? {6}OIDC_FILE: \/run\/secrets\/oidc\.json\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/oidc\.json\n {8}target: \/run\/secrets\/oidc\.json\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    expect(read('.gitignore')).toMatch(/^\/oidc\.json$/m);
    expect(read('.dockerignore')).toMatch(/^oidc\.json$/m);
    // The guide names the redirect address and what mailProven means, with made-up values only.
    const readme = read('docker/README.md');
    expect(readme).toContain('### Sign-in with an identity provider');
    expect(readme).toContain('https://BOARD_HOST/api/signin/oidc/<id>/callback');
    expect(readme).toContain('`mailProven`');
    expect(readme).toContain('"issuer": "https://id.example.org"');
  });

  it('compose.mail.yaml mounts the relay’s password read-only where SMTP_PASSWORD_FILE names it, and never makes the file', () => {
    const text = read('compose.mail.yaml');
    expect(text).toMatch(/\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/smtp-password\n {8}target: \/run\/secrets\/smtp-password\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    const privacy = read('compose.privacy.yaml');
    expect(privacy).toMatch(/\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/privacy\.md\n {8}target: \/run\/board\/privacy\.md\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    // Neither file is ever in git or in an image.
    expect(read('.gitignore')).toMatch(/^\/smtp-password$/m);
    expect(read('.dockerignore')).toMatch(/^smtp-password$/m);
    expect(read('.dockerignore')).toMatch(/^privacy\.md$/m);
    // No password in any file of the repository's settings.
    for (const file of [...COMPOSE_FILES, '.env.example']) expect(read(file), file).not.toMatch(/SMTP_PASSWORD\b(?!_FILE)/);
  });

  it('compose.imprint.yaml mounts the imprint read-only where IMPRINT_FILE names it, never makes the file, and neither text is in git or an image', () => {
    const text = read('compose.imprint.yaml');
    expect(text).toMatch(/\n {4}environment:\n {6}IMPRINT_FILE: \/run\/board\/imprint\.md\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/imprint\.md\n {8}target: \/run\/board\/imprint\.md\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    expect(read('.gitignore')).toMatch(/^\/privacy\.md$/m);
    expect(read('.gitignore')).toMatch(/^\/imprint\.md$/m);
    expect(read('.dockerignore')).toMatch(/^imprint\.md$/m);
    // The operator's guide gives an example with placeholders only.
    expect(read('docker/README.md')).toContain('Your name\nStreet and number\nPostcode and town\nCountry\n\nE-mail: you@example.org\n');
  });

  it('compose.terms.yaml mounts the terms of use read-only where TERMS_FILE names them, never makes the file, and the text is in neither git nor an image', () => {
    const text = read('compose.terms.yaml');
    expect(text).toMatch(/\n {4}environment:\n {6}TERMS_FILE: \/run\/board\/terms\.md\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/terms\.md\n {8}target: \/run\/board\/terms\.md\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    expect(read('.gitignore')).toMatch(/^\/terms\.md$/m);
    expect(read('.dockerignore')).toMatch(/^terms\.md$/m);
    expect(read('docker/README.md')).toContain('### The terms of use');
  });
});
