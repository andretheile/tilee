// What the hub says in English, word for word, where a test compares whole sentences.

import type { InternetLevel } from '../../shell/src/rules/agent-words.ts';

/** What a run that was steered could do at each level of internet. */
export const INTERNET_LEVEL_TEXT: Record<InternetLevel, string> = {
  off: 'No web tools: a run that was steered could send nothing out.',
  search: 'Web search: a run that was steered could put words into a search query, which goes to the search its vendor uses, not to an address of its choosing.',
  sites: 'Web search, and pages on the sites you list: a run that was steered could send data to those sites only.',
  open: 'Web search and any page: a run that was steered could send what it can read anywhere.',
};

/** The consent before a tile is proposed to the gallery, of GALLERY_PROPOSAL_CONSENT_VERSION (shell/src/gallery/rules.ts). */
export const GALLERY_PROPOSAL_CONSENT_TEXT =
  "I give this tile's code, its example data, the texts I wrote for its card and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. Anyone may copy, change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a maintainer decides, and my handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.";

/** What it says besides for a tile that runs a project of packages, with the project's values in their places. */
export const GALLERY_PROJECT_CONSENT_TEXT =
  'With it I give the project {name} to everyone under the same licence: its lock, which names the package {package} at version {version} and every package from PyPI it installs (in all: {n}), each with its hashes, the hosts it may reach: {hosts}, and, when its folder goes with the tile, its purpose as I wrote it here.';
