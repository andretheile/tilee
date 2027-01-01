// The card of an idea in the gallery for everyone, as the person types it, and what is proposed with it.

import { t } from '../i18n/index.ts';
import { errorSentence, HubError, type CardWords, type ContributionRequest, type LibraryEntryFull, type ProposalCard } from '../server/index.ts';
import { GALLERY_PROPOSAL_CONSENT_VERSION } from './rules.ts';

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** What a card says in English and, if it does, in German, as its fields hold it. */
export interface WordsText {
  enTitle: string;
  enDescription: string;
  deTitle: string;
  deDescription: string;
}

/** The card as its fields hold it. */
export interface CardText extends WordsText {
  name: string;
  credit: string;
}

/** Words that were given before, in the fields. */
export const wordsText = ({ en, de }: { en: CardWords; de: CardWords | null }): WordsText => ({ enTitle: en.title, enDescription: en.description, deTitle: de?.title ?? '', deDescription: de?.description ?? '' });

/** Last time's card, in the fields. */
export const cardText = (card: ProposalCard): CardText => ({ name: card.name, credit: card.credit ?? '', ...wordsText(card) });

/** The first card of an entry: the tile's own texts, and the person's name to be credited by. */
export function firstCard({ widget, title, description }: LibraryEntryFull, credit: string): CardText {
  return { name: widget, credit, enTitle: title, enDescription: description, deTitle: '', deDescription: '' };
}

export const nameFits = (name: string): boolean => NAME.test(name);

const inGerman = ({ deTitle, deDescription }: WordsText) => deTitle.trim() !== '' || deDescription.trim() !== '';

/** Whether German has its title without its description, or the other way round. */
export const halfGerman = (text: WordsText): boolean => inGerman(text) && (text.deTitle.trim() === '' || text.deDescription.trim() === '');

/** Whether English has its title and its description, and German has both or neither. */
export const wordsReady = (text: WordsText): boolean => text.enTitle.trim() !== '' && text.enDescription.trim() !== '' && !halfGerman(text);

export const cardReady = (text: CardText): boolean => nameFits(text.name) && wordsReady(text);

/** The words as they are sent. */
export function wordsOf(text: WordsText): { en: CardWords; de?: CardWords } {
  return {
    en: { title: text.enTitle.trim(), description: text.enDescription.trim() },
    ...(inGerman(text) ? { de: { title: text.deTitle.trim(), description: text.deDescription.trim() } } : {}),
  };
}

/** What the person proposes: the card, the idea's version (never typed), the entry's version, its tags, and the project that the consent named. */
export function ideaOf(text: CardText, version: number, entry: LibraryEntryFull): ContributionRequest {
  const credit = text.credit.trim();
  return {
    consent: GALLERY_PROPOSAL_CONSENT_VERSION,
    name: text.name,
    ...(credit ? { credit } : {}),
    version,
    entryVersion: entry.version,
    ...wordsOf(text),
    tags: entry.tags,
    ...(entry.project ? { project: entry.project.digest } : {}),
  };
}

/** The version that something of this name gets in the gallery. */
export interface NextVersion {
  name: string;
  version: number;
}

/** What the hub says when the gallery has more of this name than was thought; null for any other failure. */
export function nextVersion(failure: unknown, name: string): NextVersion | null {
  if (!(failure instanceof HubError) || failure.code !== 'version') return null;
  const { version } = failure.details;
  return typeof version === 'number' && version > 1 ? { name, version } : null;
}

/** Why it could not be proposed, in the page's words. */
export function proposalError(error: unknown): string {
  switch (error instanceof HubError ? error.code : '') {
    case 'invalid_credit':
      return t('A name to be credited by is a name as you write it, at most 60 characters: no handle, no mail address, no address of a site.');
    case 'rate_limited':
      return t('You’ve tried that many times in a short while. Wait a bit, then try again.');
    case 'entry_removed':
      return t('An administrator removed this entry from the gallery here, so it can’t be shared with everyone.');
    case 'changed':
      return t('You offered a new version of this tile meanwhile. Close this and open it again to share the version that is offered now.');
    case 'proposal_sending':
      return t('The proposal is being sent right now. Try again in a moment.');
    case 'name_fixed':
    case 'version':
      return t('The gallery’s side of this idea changed meanwhile. The card says how it is now: try again.');
    case 'too_many_proposals':
      return t('Five of your proposals wait for the administrator already. Take one back, or wait until they are answered.');
    case 'proposals_full':
      return t('Many proposals wait on this server already. Try again later.');
    case 'consent_outdated':
      return t('The consent text has changed. Close this and open it again to read the current one.');
    default:
      return errorSentence(error);
  }
}
