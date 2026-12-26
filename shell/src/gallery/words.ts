// What the gallery says of an entry, in the page's language.

import { language, t } from '../i18n/index.ts';
import type { LibraryEntry, LookAfter, ProposalState, ProposalView } from '../server/index.ts';
import { PRODUCT_GALLERY } from '../shared/index.ts';
import { othersPageSentence } from '../words/taken-tiles.ts';

/**
 * Where an idea of a gallery comes from, as its card says it: the
 * product's own gallery by the product's name, another by its host. Text only.
 */
export function gallerySource(gallery: { id: string; host: string | null }, appName: string): string {
  return gallery.id === PRODUCT_GALLERY ? t('From the {app} gallery', { app: appName }) : t('From the gallery at {host}', { host: gallery.host ?? '?' });
}

/** Who made it: a person here, or the gallery it comes from. One that comes with the product says nothing. */
export function byline(entry: Pick<LibraryEntry, 'starter' | 'gallery' | 'by'>, appName: string): string | null {
  if (entry.gallery) return gallerySource(entry.gallery, appName);
  return entry.starter ? null : t('by {name}', { name: entry.by.name });
}

/** The look that another one was made from, for the card of that. */
export const madeFrom = ({ title, credit }: LookAfter): string => (credit ? t('Made from “{title}” by {name}', { title, name: credit }) : t('Made from “{title}”', { title }));

/** The first sentence of what a tile says of itself: what its card shows while it is not open. */
export function firstSentence(text: string): string {
  const [first] = new Intl.Segmenter(language(), { granularity: 'sentence' }).segment(text);
  return first?.segment.trim() ?? text;
}

/**
 * What an entry or an idea with instructions for the assistant (its playbook.md) says of them: an idea
 * of the gallery shared with everyone brings them with the person's yes at the take, unless the board
 * lives on the hub; any other take leaves them out, and an entry of this server's gallery passes them
 * on only through the gallery shared with everyone. Null for one without.
 */
export function playbookSentence(entry: Pick<LibraryEntry, 'playbook' | 'gallery'>, onHub: boolean): string | null {
  if (!entry.playbook) return null;
  if (entry.gallery?.id === PRODUCT_GALLERY) {
    return onHub
      ? t('It comes without the instructions for the assistant its maker wrote for it: this board has no AI of its own, so no assistant follows them.')
      : t('It comes with instructions for your assistant, reviewed in the gallery shared with everyone. You read them when you take it and decide whether your assistant follows them.');
  }
  return entry.gallery
    ? t('It comes without the instructions for the assistant its maker wrote for it.')
    : t('It comes without the instructions for the assistant its maker wrote for it: those come only through the gallery shared with everyone.');
}

/** The same as othersPageSentence for an idea of a gallery: somebody outside this server wrote its page, by the name they gave or by none. */
function outsidePageSentence(credit: string): string {
  return credit
    ? t('This tile comes from {name}, outside this server, who may see what you type into it. Only add it if you trust them.', { name: credit })
    : t('This tile comes from someone outside this server, who may see what you type into it. Only add it if you trust them.');
}

/** Whose tile it is and what they may see, before it comes onto the person's board. */
export const whoseSentence = ({ gallery, by }: Pick<LibraryEntry, 'gallery' | 'by'>): string => (gallery ? outsidePageSentence(by.name) : othersPageSentence(by.name));

/** Where a proposal for everyone stands, in one sentence for its person and the administrators; `deciding`: the reader is an administrator, who decides a waiting one. */
export function proposalStateText(state: ProposalState, deciding: boolean): string {
  switch (state) {
    case 'waiting':
      return deciding ? t('Proposed for everyone: it waits for you to send it or decline it.') : t('Proposed for everyone: it waits for this server’s administrator.');
    case 'sending':
      return t('Being sent to the gallery.');
    case 'sent':
      return t('Proposed at the gallery: a maintainer there decides.');
    case 'merged':
      return t('In the gallery for everyone.');
    case 'closed':
      return t('Not taken: the gallery closed the proposal.');
    case 'declined':
      return t('Not taken: this server’s administrator did not send it.');
    case 'refused':
      return t('Not taken: it does not pass the gallery’s check as it is now.');
  }
}

/** Whether the proposal is on its way: the entry is not proposed again meanwhile. */
export function proposalOpen(proposal: ProposalView): boolean {
  return proposal.state === 'waiting' || proposal.state === 'sending' || proposal.state === 'sent';
}
