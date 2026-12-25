// Galleries of tiles that a server follows: folders of ideas with an index, at addresses in the test's
// network. A test publishes them, has the server ask for them, and looks at what the library then shows.

import { createHash } from 'node:crypto';
import { galleryStandIn, STAND_IN_HOST, type GalleryStandIn } from './gallery-stand-in.ts';
import { HOSTS, LOCK } from './projects.ts';
import type { LibraryEntry } from './types.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

/** The files of an idea or of a project by their names. */
export type Folder = Record<string, string>;

export interface IdeaWords {
  version?: number;
  title?: string;
  description?: string;
  de?: { title: string; description: string };
  tags?: string[];
  credit?: string;
  /** More of its widget.json, or other words there. */
  manifest?: Record<string, unknown>;
  /** What is in the body of its page beside the number. */
  page?: string;
  /** Files beside those that every idea has. */
  files?: Folder;
}

/** An idea, as a gallery keeps it in `tiles/<name>/`. */
export function idea({ version = 1, title = 'Plant round', description = `The idea ${title}.`, de, tags = ['test'], credit, manifest, page = '', files }: IdeaWords = {}): Folder {
  const words = { version: 1, title, size: { w: 4, h: 3 }, dataVersion: 1, ...manifest };
  return {
    'idea.json': json({ version, size: words.size, tags, ...(credit ? { credit } : {}), licence: 'Apache-2.0', en: { title, description }, ...(de ? { de } : {}) }),
    'index.html': `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}</style></head><body><p id="v">–</p>${page}<script>board.onData((d) => { document.getElementById("v").textContent = String(d?.n ?? "–"); });</script></body></html>\n`,
    'widget.json': json(words),
    'example.json': '{ "n": 3 }\n',
    ...files,
  };
}

/** A tile that runs a project: its page, the project's name, a script that refreshes it and one with a job. */
export function runner(words: IdeaWords & { project?: string } = {}): Folder {
  const { project: name = 'garmin_sync', manifest, files, ...more } = words;
  return idea({
    title: 'Sync',
    ...more,
    manifest: { project: name, refresh: { command: './refresh.py', every: '1h' }, jobs: { import: { command: './job.py import', title: 'Import everything' } }, ...manifest },
    files: { 'refresh.py': '#!/usr/bin/env python3\nprint("{}")\n', 'job.py': '#!/usr/bin/env python3\nimport sys\nprint(sys.argv[1:])\n', ...files },
  });
}

/** A project of packages, as a gallery keeps it in `projects/<name>/`. */
export function project({ version = 1, lock = LOCK, hosts = HOSTS, purpose = { en: 'Fetches your runs from the service.', de: 'Holt deine Läufe vom Dienst.' } }: { version?: number; lock?: string; hosts?: string[]; purpose?: { en: string; de?: string } } = {}): Folder {
  return { 'project.json': json({ version, package: 'garmin-sync', hosts, purpose }), 'lock.txt': lock };
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** An entry of a gallery's index.json. */
interface Listed {
  name: string;
  version: number;
  files: { path: string; sha256: string; size: number }[];
  [more: string]: unknown;
}

/** What a gallery's index.json says, for a test that has it say something else. */
export interface Index {
  format: number;
  ideas: Listed[];
  projects: Listed[];
}

export class Gallery {
  readonly #standIn: GalleryStandIn;
  /** Where its files are at the stand-in. */
  readonly path: string;
  readonly url: string;
  /** How the server calls it. */
  readonly id: string;

  constructor(standIn: GalleryStandIn, path: string, id?: string) {
    this.#standIn = standIn;
    this.path = path;
    this.url = standIn.url(STAND_IN_HOST, path);
    this.id = id ?? `g${createHash('sha256').update(this.url).digest('hex').slice(0, 10)}`;
  }

  /** The entry of the library that its idea of this name is. */
  entry(name: string): string {
    return `gi_${this.id}_${name}`;
  }

  /** The gallery has these ideas and projects from now on, and nothing else; `change` may have its index say what is not so. */
  publish(ideas: Record<string, Folder>, projects: Record<string, Folder> = {}, change: (index: Index) => void = () => {}): void {
    const { answers } = this.#standIn;
    for (const at of [...answers.keys()]) if (at.startsWith(`${this.path}/`)) answers.delete(at);
    const listed = (kind: string, card: string, folders: Record<string, Folder>): Listed[] =>
      Object.entries(folders).map(([name, files]) => {
        for (const [file, text] of Object.entries(files)) answers.set(`${this.path}/${kind}/${name}/${file}`, text);
        const { version, en, de } = JSON.parse(files[card]!);
        const named = Object.entries(files).map(([file, text]) => ({ path: `${kind}/${name}/${file}`, sha256: createHash('sha256').update(text).digest('hex'), size: Buffer.byteLength(text) }));
        return { name, version, ...(en ? { en } : {}), ...(de ? { de } : {}), files: named };
      });
    const index: Index = { format: 1, ideas: listed('tiles', 'idea.json', ideas), projects: listed('projects', 'project.json', projects) };
    change(index);
    answers.set(`${this.path}/index.json`, json(index));
  }

  /** Whatever is asked for its index gets this answer. */
  answersIndex(answer: Parameters<GalleryStandIn['answers']['set']>[1]): void {
    this.#standIn.answers.set(`${this.path}/index.json`, answer);
  }

  /** The files that were fetched from it, by their paths in it. */
  get fetched(): string[] {
    return this.#standIn.requests.filter(({ path }) => path.startsWith(`${this.path}/`)).map(({ path }) => path.slice(this.path.length + 1));
  }
}

/** A server with alice and bob that follows a stranger's gallery, and the product's where it says so. */
export class Following {
  readonly world: World;
  readonly stranger: Gallery;
  readonly product: Gallery;
  readonly #standIn: GalleryStandIn;

  private constructor(world: World, stranger: Gallery, product: Gallery, standIn: GalleryStandIn) {
    [this.world, this.stranger, this.product, this.#standIn] = [world, stranger, product, standIn];
  }

  /** `follows` says which galleries, the stranger's alone unless it says otherwise; with `published`, the product's has an address too. */
  static async start({ follows = 'stranger', published = false, env, ...options }: { follows?: string; published?: boolean } & WorldOptions = {}): Promise<Following> {
    const standIn = await galleryStandIn();
    const [stranger, product] = [new Gallery(standIn, '/gallery'), new Gallery(standIn, '/product', 'product')];
    try {
      const world = await createWorld({ reach: standIn.reach, ...options, env: { GALLERIES: follows.replace('stranger', stranger.url), ...(published ? { PRODUCT_GALLERY_URL: product.url } : {}), ...env } });
      await world.addUsers('alice', 'bob');
      return new Following(world, stranger, product, standIn);
    } catch (error) {
      await standIn.close();
      throw error;
    }
  }

  /** The server asks the galleries that it follows, now. */
  async asks(): Promise<void> {
    await this.world.round('galleries');
    await this.world.settled();
  }

  /** The ideas of galleries that the library shows. */
  async ideas(as = 'bob', language = 'en'): Promise<LibraryEntry[]> {
    const { status, body, text } = await this.world.api('GET', `/api/library?lang=${language}`, { as });
    if (status !== 200) throw new Error(text);
    return (body.entries as LibraryEntry[]).filter(({ gallery }) => gallery);
  }

  /** Their names. */
  async names(): Promise<string[]> {
    return (await this.ideas()).map(({ widget }) => widget);
  }

  /** What an administrator is told of the galleries. */
  report(): Promise<string> {
    return this.world.admin('galleries');
  }

  /** Nobody answers at the galleries' addresses any more. */
  async galleriesGo(): Promise<void> {
    await this.#standIn.close().catch(() => {});
  }

  async close(): Promise<void> {
    await this.world.close();
    await this.galleriesGo();
  }
}
