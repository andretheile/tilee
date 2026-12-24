// The compose files that let a monitoring program read a server's numbers and events. What the server
// itself gives is in e2e/api/operator/monitoring.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');

describe('compose', () => {
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

  it('compose.yaml publishes no port for the listener', () => {
    const compose = read('compose.yaml');
    const ports = /\n {4}ports:\n((?: {6}- .*\n)+)/.exec(compose)?.[1] ?? '';
    expect(ports).toContain('4400:4400');
    expect(ports).not.toMatch(/METRICS|9464/);
  });

  it('compose.metrics.yaml: an internal network of its own, the hub at one fixed address on it and listening there, the token from a file, no port', () => {
    const text = read('compose.metrics.yaml');
    expect(text).toMatch(/\nx-metrics-address: &metrics-address \$\{METRICS_ADDRESS:-192\.168\.241\.14\}\n/);
    expect(text).toMatch(/\n {2}hub:\n {4}environment:\n {6}METRICS_PORT: \$\{METRICS_PORT:-9464\}\n {6}METRICS_HOST: \*metrics-address\n/);
    expect(text).toMatch(/\n {6}METRICS_TOKEN_FILE: \/run\/secrets\/metrics-token\n/);
    expect(text).toMatch(/\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/metrics-token\n {8}target: \/run\/secrets\/metrics-token\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    expect(text).toMatch(/\n {4}networks:\n {6}metrics:\n {8}ipv4_address: \*metrics-address\n/);
    expect(text).toMatch(/\nnetworks:\n(?: {2}#.*\n)* {2}metrics:\n {4}name: board-metrics\n {4}internal: true\n/);
    expect(text).not.toMatch(/^\s*ports:/m);
    expect(text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n')).not.toMatch(/0\.0\.0\.0|::/);
    // The token file is never in git or in an image.
    expect(read('.gitignore')).toMatch(/^\/metrics-token$/m);
    expect(read('.dockerignore')).toMatch(/^metrics-token$/m);
  });

  it('compose.events.yaml: only the token of the events, from a file it never makes, which is in neither git nor an image', () => {
    const text = read('compose.events.yaml');
    expect(text).toMatch(/\n {4}environment:\n(?: {6}#.*\n)? {6}EVENTS_TOKEN_FILE: \/run\/secrets\/events-token\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/events-token\n {8}target: \/run\/secrets\/events-token\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n$/);
    expect(read('.gitignore')).toMatch(/^\/events-token$/m);
    expect(read('.dockerignore')).toMatch(/^events-token$/m);
  });
});
