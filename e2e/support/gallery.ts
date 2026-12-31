// A hub that follows a gallery made up by the test: a folder with ideas and projects as in the gallery's
// repository, checked and given its index by the gallery's own program (crates/gallery), and published at
// an address in the test's network. The hub fetches it from there, as it does every gallery's newer ideas.

import fs from 'node:fs';
import path from 'node:path';
import { expect, type Locator } from '@playwright/test';
import { tileeGallery } from '../../gallery/starters.mjs';
import { galleryStandIn } from '../api/support/gallery-stand-in.ts';
import { startServerHub, type ServerHub } from './hub.ts';
import { test as base } from './server.ts';
import { tempFolder } from './temp.ts';

/** What a folder of the gallery holds: `tiles/<name>` or `projects/<name>`, and its files with their text. */
export type Published = Record<string, Record<string, string>>;

export interface GalleryHub {
  hub: ServerHub;
  /** Publishes this in the product's gallery, in the place of what was there, and has the hub fetch it. */
  publish(folders: Published): Promise<void>;
  stop(): Promise<void>;
}

/** `env` adds to the hub's settings. */
export async function startGalleryHub(env: Record<string, string> = {}): Promise<GalleryHub> {
  const gallery = await galleryStandIn();
  const { hub, stop, round } = await startServerHub({ PRODUCT_GALLERY_URL: gallery.url(), ...env }, { trial: { reach: gallery.reach } });
  return {
    hub,
    async publish(folders) {
      const dir = tempFolder('pa-e2e-gallery-');
      for (const [folder, files] of Object.entries(folders)) {
        fs.mkdirSync(path.join(dir, folder), { recursive: true });
        for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, folder, file), text);
      }
      tileeGallery(['index', dir]);
      gallery.serveFolder(dir, '/gallery');
      await round('galleries');
    },
    async stop() {
      await stop();
      await gallery.close();
    },
  };
}

/** `server` is a hub whose gallery has what the test publishes with `gallery`. */
export const test = base.extend<object, { gallery: GalleryHub }>({
  gallery: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const gallery = await startGalleryHub();
      await use(gallery);
      await gallery.stop();
    },
    { scope: 'worker' },
  ],
  server: [async ({ gallery }, use) => use(gallery.hub), { scope: 'worker' }],
});

/** Opens the tile from its card, as a press on the card does, and answers its window: with it stands all that is said of the tile, and "Start from this". */
export async function openCard(card: Locator): Promise<Locator> {
  await card.scrollIntoViewIfNeeded();
  await card.locator('.gallery-card-open').click();
  const opened = card.page().locator('dialog.gallery-opened');
  await expect(opened).toBeVisible();
  return opened;
}

/** Closes the window of an opened tile by its own button. */
export async function closeOpened(opened: Locator): Promise<void> {
  await opened.locator('.gallery-opened-head button').click();
  await expect(opened).toHaveCount(0);
}
