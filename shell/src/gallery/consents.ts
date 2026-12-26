// The texts the person says yes to before a tile or a look of theirs goes to others. A new text is a new version of it.

import { t } from '../i18n/index.ts';
import type { EntryProjectView } from '../server/index.ts';

/**
 * The consent to offering a widget, in the page's language, shown in the tile's Share dialog. Its English is
 * what the hub keeps for its version (docs/test-vectors/gallery.json): a new text is a new version.
 */
export function consentText(): string {
  return t(
    "I offer this tile's code, its description, the example data shown here and my display name to the other users of this server. My own data and my keys are not included. Others may copy and change it. I can withdraw the offer later; copies others already took stay with them.",
  );
}

/**
 * The consent before one's own entry is proposed through this server's App at the gallery's host,
 * in the page's language. Its English is GALLERY_PROPOSAL_CONSENT_TEXT of its version (a test keeps
 * the two the same).
 */
export function galleryProposalConsentText(): string {
  return t(
    "I give this tile's code, its example data, the texts I wrote for its card and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. Anyone may copy, change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a maintainer decides, and my handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.",
  );
}

/**
 * The sentence the consent adds for a tile that runs a project of packages of the person's workspace,
 * in the page's language: which project, its main package and version, how many packages and the
 * hosts. Its English is the hub's (docs/test-vectors/gallery.json).
 */
export function galleryProjectConsentText(project: Pick<EntryProjectView, 'name' | 'package' | 'version' | 'packages' | 'hosts'>): string {
  return t(
    'With it I give the project {name} to everyone under the same licence: its lock, which names the package {package} at version {version} and every package from PyPI it installs (in all: {n}), each with its hashes, the hosts it may reach: {hosts}, and, when its folder goes with the tile, its purpose as I wrote it here.',
    { name: project.name, package: project.package, version: project.version, n: project.packages.length, hosts: project.hosts.join(', ') },
  );
}

/** The consents for a look, whose English is the hub's too, each with its version there. */
export const LOOK_CONSENTS = {
  server: {
    version: '1',
    text: () =>
      t(
        'I share this look, the title and the description I wrote for it and my display name with the other users of this server. Others may copy and change it. I can take it back later; those who already took it keep theirs.',
      ),
  },
  everyone: {
    version: '1',
    text: () =>
      t(
        "I give this look, the title and the description I wrote for it and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. Anyone may copy, change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a maintainer decides, and my handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.",
      ),
  },
} as const;
