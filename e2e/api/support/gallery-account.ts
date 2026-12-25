// A server with an account at the gallery's host, through which its people share tiles with everyone: a
// person makes the folder of an idea from an entry of theirs and proposes it, and the administrator sends
// it to the host. A stand-in is the host.

import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from './folders.ts';
import { GitHubStandIn, STAND_IN_APP_ID, testAppKeys } from './github-stand-in.ts';
import { Library, type CopyFile } from './library.ts';
import {
  GALLERY_PROPOSAL_CONSENT_VERSION,
  type AdminProposal,
  type AdminProposalFull,
  type ContributionResponse,
  type LibraryEntry,
  type LibraryEntryFull,
  type Notice,
  type ProposalsResponse,
  type ProposalView,
} from './types.ts';
import { createWorld, type Answer, type RequestInit, type World, type WorldOptions } from './world.ts';

/** What a person writes for the card of their idea. None of these words may reach a pull request. */
export const TYPED = {
  name: 'tap-tally',
  credit: 'Alice Typedcredit' as string | null,
  version: 1,
  en: { title: 'Typedtitle tally', description: 'Typeddescription: counts what you tap, for everyone.' },
  de: { title: 'Getippte Liste', description: 'Getippte Beschreibung: zählt, was du antippst.' },
  tags: ['counter'],
};
export const TYPED_WORDS = ['Typedcredit', 'Typedtitle', 'Typeddescription', 'Getippte'];

/** The App at the host with its key in a file, and the settings with which a server uses it. */
export async function galleryApp(): Promise<{ host: GitHubStandIn; pem: string; env: Record<string, string> }> {
  const { privatePem: pem, publicKey } = testAppKeys();
  const file = path.join(await tempDir('gallery-app-key-'), 'gallery-app-key.pem');
  fs.writeFileSync(file, pem, { mode: 0o600 });
  const host = await GitHubStandIn.start(publicKey);
  return { host, pem, env: { GALLERY_APP_ID: STAND_IN_APP_ID, GALLERY_APP_KEY_FILE: file, GALLERY_API_URL: host.url } };
}

/** An entry of alice's that she shares with everyone. */
type Own = Pick<LibraryEntryFull, 'id' | 'version'>;

/** Such a server with alice and bob, and ruth, its administrator. */
export class ForEveryone {
  readonly world: World;
  readonly host: GitHubStandIn;
  readonly library: Library;
  /** The App's private key. */
  readonly pem: string;
  #passed = 0;

  private constructor(world: World, host: GitHubStandIn, pem: string) {
    [this.world, this.host, this.pem] = [world, host, pem];
    this.library = new Library(world);
    host.now = () => Date.now() + this.#passed;
  }

  static async start({ env, ...options }: WorldOptions = {}): Promise<ForEveryone> {
    const app = await galleryApp();
    try {
      const world = await createWorld({ ...options, env: { ADMINS: 'ruth', ...app.env, ...env } });
      await world.addUsers('alice', 'bob', 'ruth');
      return new ForEveryone(world, app.host, app.pem);
    } catch (error) {
      await app.host.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.host.close();
    await this.world.close();
  }

  /** Time goes on, for the server and for the host. */
  async passes(ms: number): Promise<void> {
    this.#passed += ms;
    await this.world.pass(ms);
  }

  // --- the person ----------------------------------------------------------------------------

  /** Alice offers a tile to the people of her server, or its next version. */
  offers(tile = 'tally', files?: CopyFile[]): Promise<LibraryEntryFull> {
    return this.library.offer('alice', tile, files);
  }

  /** The folder of the idea, as alice is shown it before she proposes it, or whoever `who` is. */
  tryFolder(entry: Own, typed: Record<string, unknown> = {}, who: RequestInit = { as: 'alice' }): Promise<Answer<any>> {
    return this.world.api('POST', `/api/library/${entry.id}/contribution`, { ...who, body: { ...asTyped(entry), ...typed } });
  }

  async folder(entry: Own, typed?: Record<string, unknown>): Promise<ContributionResponse> {
    return done(await this.tryFolder(entry, typed), 201);
  }

  /** She proposes the folder that she was shown: the one of `hash`, or she looks at it now. */
  async tryPropose(entry: Own, typed: Record<string, unknown> = {}, hash?: string, who: RequestInit = { as: 'alice' }): Promise<Answer<any>> {
    const shown = hash ?? (await this.folder(entry, typed)).hash;
    return this.world.api('POST', `/api/library/${entry.id}/proposal`, { ...who, body: { ...asTyped(entry), ...typed, hash: shown } });
  }

  async proposes(entry: Own, typed?: Record<string, unknown>): Promise<ProposalView> {
    return done(await this.tryPropose(entry, typed), 201).proposal;
  }

  takesBack(entry: Own, who: RequestInit = { as: 'alice' }): Promise<Answer<any>> {
    return this.world.api('DELETE', `/api/library/${entry.id}/proposal`, who);
  }

  /** The entry as she sees it, with where its proposal stands. */
  async own(entry: Own): Promise<LibraryEntry> {
    return (await this.library.entries('alice')).find(({ id }) => id === entry.id)!;
  }

  async notices(as: string): Promise<Notice[]> {
    return done(await this.world.api('GET', '/api/notices', { as })).notices;
  }

  // --- the administrator ---------------------------------------------------------------------

  async list(): Promise<ProposalsResponse> {
    return done(await this.world.api('GET', '/api/admin/proposals', { as: 'ruth' }));
  }

  /** The proposal as the administrators' list has it. */
  async listed({ id }: { id: string }): Promise<AdminProposal> {
    return (await this.list()).proposals.find((one) => one.id === id)!;
  }

  /** The proposal opened, with its files. */
  async opened({ id }: { id: string }): Promise<AdminProposalFull> {
    return done(await this.world.api('GET', `/api/admin/proposals/${id}`, { as: 'ruth' }));
  }

  trySend({ id }: { id: string }): Promise<Answer<any>> {
    return this.world.api('POST', `/api/admin/proposals/${id}/send`, { as: 'ruth' });
  }

  async sends(proposal: { id: string }): Promise<AdminProposal> {
    return done(await this.trySend(proposal)).proposal;
  }

  tryMerge({ id }: { id: string }): Promise<Answer<any>> {
    return this.world.api('POST', `/api/admin/proposals/${id}/merge`, { as: 'ruth' });
  }

  async merges(proposal: { id: string }): Promise<AdminProposal> {
    return done(await this.tryMerge(proposal)).proposal;
  }

  declines({ id }: { id: string }, reason?: string): Promise<Answer<any>> {
    return this.world.api('POST', `/api/admin/proposals/${id}/decline`, { as: 'ruth', body: reason === undefined ? undefined : { reason } });
  }
}

const asTyped = ({ version }: Own) => ({ consent: GALLERY_PROPOSAL_CONSENT_VERSION, ...TYPED, entryVersion: version });

function done(answer: Answer<any>, status = 200): any {
  if (answer.status !== status) throw new Error(`${answer.status} instead of ${status}: ${answer.text}`);
  return answer.body;
}
