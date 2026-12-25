// The Dockerfiles build with Docker's classic builder. The server has no BuildKit (no buildx plugin):
// `docker build` there falls back to the legacy builder, which refuses what only BuildKit has
// ("the --network option requires BuildKit") or misreads it (a heredoc becomes instructions of its
// own; a `# syntax=` line is ignored). Docker Desktop builds with BuildKit, so a build on a
// developer's machine does not show it (a `RUN --network=none`, for one, builds there). This
// test reads the Dockerfiles and fails on anything BuildKit-only; no Docker is needed.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUNNER_DIR } from './helpers.ts';

const DOCKER_DIR = path.join(RUNNER_DIR, '..', 'docker');

/** The instructions of a Dockerfile: comment lines dropped, continued lines joined. */
function instructions(text: string): string[] {
  const out: string[] = [];
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.trimStart();
    if (line.startsWith('#')) continue;
    if (!current && !line.trim()) continue;
    const continued = /\\\s*$/.test(raw);
    const piece = (continued ? raw.replace(/\\\s*$/, '') : raw).trim();
    current = current ? `${current} ${piece}` : piece;
    if (!continued) {
      out.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** What in a Dockerfile only BuildKit takes, one reason per finding. */
export function buildKitOnly(text: string): string[] {
  const found: string[] = [];
  // Parser directives at the top: `# syntax=` (BuildKit's frontend) and `# check=`.
  for (const line of text.split('\n')) {
    if (!line.startsWith('#')) break;
    if (/^#\s*(syntax|check)\s*=/i.test(line)) found.push(`parser directive: ${line.trim()}`);
  }
  for (const ins of instructions(text)) {
    const [word = ''] = ins.split(/\s+/, 1);
    const name = word.toUpperCase();
    if (name === 'RUN' && /^RUN\s+--/i.test(ins)) found.push(`RUN with a flag (--mount, --network, --security, --device): ${ins.slice(0, 80)}`);
    if (['RUN', 'COPY', 'ADD'].includes(name) && /(?<!<)<<(?!<)-?\s*["']?[A-Za-z_]/.test(ins)) found.push(`a heredoc: ${ins.slice(0, 80)}`);
    if (['COPY', 'ADD'].includes(name)) {
      // Its flags come first; the classic builder knows --from and --chown only.
      for (const token of ins.split(/\s+/).slice(1)) {
        if (!token.startsWith('--')) break;
        const flag = token.slice(2).split('=')[0]!;
        if (!['from', 'chown'].includes(flag)) found.push(`${name} --${flag}: ${ins.slice(0, 80)}`);
      }
    }
    // The platform arguments that only BuildKit sets by itself.
    const platform = /\$\{?(TARGETPLATFORM|TARGETOS|TARGETARCH|TARGETVARIANT|BUILDPLATFORM|BUILDOS|BUILDARCH|BUILDVARIANT)\b/.exec(ins);
    if (platform) found.push(`BuildKit's automatic argument ${platform[1]}: ${ins.slice(0, 80)}`);
  }
  return found;
}

describe('the Dockerfiles build with the classic builder (the server has no BuildKit)', () => {
  const files = fs.readdirSync(DOCKER_DIR).filter((f) => f.endsWith('.Dockerfile'));

  it('finds every image\'s Dockerfile, the provisioner\'s, the link\'s and those of search and speech included', () => {
    expect(files.sort()).toEqual(['embed.Dockerfile', 'hub.Dockerfile', 'link.Dockerfile', 'provisioner.Dockerfile', 'speech.Dockerfile', 'workspace.Dockerfile']);
  });

  for (const file of files) {
    it(`${file} has nothing that only BuildKit takes`, () => {
      expect(buildKitOnly(fs.readFileSync(path.join(DOCKER_DIR, file), 'utf8'))).toEqual([]);
    });
  }

  it('the check sees each kind of BuildKit-only syntax, and lets the classic one pass', () => {
    const bad = [
      '# syntax=docker/dockerfile:1',
      'FROM node AS build',
      'RUN --network=none echo x',
      'RUN --mount=type=cache,target=/root/.npm npm ci',
      'RUN <<EOF',
      'echo x',
      'EOF',
      'COPY --chmod=0755 a /b',
      'COPY --link a /b',
      'FROM --platform=$BUILDPLATFORM node',
      'RUN echo ${TARGETARCH}',
    ].join('\n');
    expect(buildKitOnly(bad).map((f) => f.split(':')[0])).toEqual([
      'parser directive',
      'RUN with a flag (--mount, --network, --security, --device)',
      'RUN with a flag (--mount, --network, --security, --device)',
      'a heredoc',
      'COPY --chmod',
      'COPY --link',
      "BuildKit's automatic argument BUILDPLATFORM",
      "BuildKit's automatic argument TARGETARCH",
    ]);
    const good = [
      '# A comment that mentions RUN --network=none and <<EOF is no instruction.',
      'FROM node AS build',
      'COPY --from=build --chown=1000:1000 /a /b',
      'RUN if [ "$(dpkg --print-architecture)" = amd64 ]; then \\',
      '      echo "x" | grep -q x <<< "y"; \\',
      '    fi',
    ].join('\n');
    expect(buildKitOnly(good)).toEqual([]);
  });
});
