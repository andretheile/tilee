// What the hub says in English, word for word, where a test compares whole sentences.

import type { InternetLevel } from '../../shell/src/rules/agent-words.ts';

/** What a run that was steered could do at each level of internet. */
export const INTERNET_LEVEL_TEXT: Record<InternetLevel, string> = {
  off: 'No internet. Even if somebody tricks the AI, it can’t send anything out.',
  search: 'Search only. If somebody tricks the AI, it could put words into a search. They’d only go to its provider’s search engine.',
  sites: 'Search, and open the sites you list. If somebody tricks the AI, it could only send data to those sites.',
  open: 'Search, and open any page. If somebody tricks the AI, it could send everything it can read anywhere.',
};

/** The consent before a tile is proposed to the gallery, of GALLERY_PROPOSAL_CONSENT_VERSION (shell/src/gallery/rules.ts). */
export const GALLERY_PROPOSAL_CONSENT_TEXT =
  "I give this tile's code, its example data, the texts I wrote for its card and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. Anyone may copy, change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a maintainer decides, and my handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.";

/** What it says besides for a tile that runs a project of packages, with the project's values in their places. */
export const GALLERY_PROJECT_CONSENT_TEXT =
  'With it I give the project {name} to everyone under the same licence: its lock, which names the package {package} at version {version} and every package from PyPI it installs (in all: {n}), each with its hashes, the hosts it may reach: {hosts}, and, when its folder goes with the tile, its purpose as I wrote it here.';
