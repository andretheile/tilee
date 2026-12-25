// The hosts out there that a project comes from, for a test: a host of repositories and the index of Python's
// packages in one, which a workspace finds under the name HOST. Nothing is asked of a real one.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../api/support/folders.ts';
import { bareRepo, makeWheel, standInHost, type StandInHost } from '../../../runner/test/project-host.ts';

export const HOST = 'githost.test';
/** Whoever reads what is below /private/ is asked for this. */
export const READER = 'anna:secret';

const PERSON = { GIT_AUTHOR_NAME: 'Alice', GIT_AUTHOR_EMAIL: 'alice@example.org', GIT_COMMITTER_NAME: 'Alice', GIT_COMMITTER_EMAIL: 'alice@example.org' };

export interface Package {
  name: string;
  version: string;
  files: Record<string, string>;
  /** Its commands: `coach` is `coach.cli:main`. */
  commands?: Record<string, string>;
}

export class OutThere {
  readonly #place: string;
  readonly #host: StandInHost;

  private constructor(place: string, host: StandInHost) {
    this.#place = place;
    this.#host = host;
  }

  static async open(): Promise<OutThere> {
    const place = await tempDir('tilee-out-there-');
    for (const folder of ['repositories', 'packages']) fs.mkdirSync(path.join(place, folder));
    const [root, wheels] = [path.join(place, 'repositories'), path.join(place, 'packages')];
    return new OutThere(place, await standInHost({ root, wheels, host: HOST, private: { prefix: '/private/', credential: READER } }));
  }

  close(): Promise<void> {
    return this.#host.close();
  }

  /** Where it is on this machine. */
  get port(): number {
    return this.#host.port;
  }

  /** The certificate of whoever signed its own. */
  get authority(): string {
    return fs.readFileSync(this.#host.ca, 'utf8');
  }

  /** What it was asked for so far, as `GET /alice/coach.git/info/refs?...`. */
  get asked(): string[] {
    return this.#host.seen;
  }

  /** Whoever showed it a name and a password so far. */
  get readers(): string[] {
    return this.#host.auth;
  }

  /** Commits these files to the repository `alice/coach`, on top of what it has, and tags that if it is to be. The commit. */
  commit(repository: string, files: Record<string, string>, tag?: string): string {
    const work = path.join(this.#place, 'work', repository);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: work, env: { PATH: process.env.PATH, HOME: this.#place, ...PERSON }, encoding: 'utf8' }).trim();
    if (!fs.existsSync(work)) {
      const [owner, name] = repository.split('/') as [string, string];
      fs.mkdirSync(work, { recursive: true });
      git('init', '-q', '-b', 'main');
      git('remote', 'add', 'origin', bareRepo(path.join(this.#place, 'repositories'), owner, name));
    }
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      fs.writeFileSync(path.join(work, file), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', tag ?? 'more');
    if (tag) git('tag', tag);
    git('push', '-q', '--tags', 'origin', 'HEAD:main');
    return git('rev-parse', 'HEAD');
  }

  /** Publishes a package on the index; its line of a lock. */
  publish({ name, version, files, commands = {} }: Package): string {
    const wheel = makeWheel(path.join(this.#place, 'packages'), name, version, `${name.replaceAll('-', '_')}_of_the_index`, '', commands, [], files);
    return `${name}==${version} --hash=sha256:${createHash('sha256').update(fs.readFileSync(wheel)).digest('hex')}\n`;
  }

  /** Takes every package off the index. */
  forgetPackages(): void {
    const folder = path.join(this.#place, 'packages');
    for (const wheel of fs.readdirSync(folder)) fs.rmSync(path.join(folder, wheel));
  }
}
