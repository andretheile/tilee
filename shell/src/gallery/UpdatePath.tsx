// A new version of an entry offered before, as one step: the new copy told as what changed, this server's gallery with its
// consent ticked again, and, when the idea went to the gallery for everyone before (taken there, or a proposal not ended),
// the gallery for everyone with last time's card and the proposal's consent. One button offers it and proposes it; the
// version of the idea rises by itself, and a proposal that has not ended is replaced by this one.

import { useEffect, useState } from 'react';
import { SpinnerIcon } from '../parts/icons.tsx';
import { relativeTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { ContributionRequest, LibraryEntryFull, OwnEntryState, PreparedOffer, ProposalCard, ProposalView } from '../server/index.ts';
import { EveryoneConsent, ServerConsent } from './Consents.tsx';
import { CopyView } from './CopyView.tsx';
import { cardText, ideaOf, type CardText } from './idea-card.ts';
import { IdeaCardFields } from './IdeaCardFields.tsx';
import { contributionStanding, propose } from './proposals.ts';
import { Failed, Stage } from './Stage.tsx';
import type { ShownCopy } from './use-copy.ts';
import { useOffer } from './use-offer.ts';

interface Props {
  tile: string;
  title: string;
  shown: ShownCopy;
  prepared: PreparedOffer;
  entry: OwnEntryState;
  /** The entry with its proposal and card; null without proposals, or while it loads (`loading`). */
  full: LibraryEntryFull | null;
  loading: boolean;
  /** Under an answer in the chat; else in the tile's window, which "Not now" closes. */
  inChat: boolean;
  working: boolean;
  now: number;
  onFix: () => void;
  /** It is offered. `notProposed`: why it was not proposed as well; null: it was, or was not to be. */
  onDone: (notProposed: unknown) => void;
}

/** Last time's card and proposal, where the new version goes to everyone too. */
function lastTime(full: LibraryEntryFull | null): { card: ProposalCard; proposal: ProposalView } | null {
  const { proposal, proposalCard: card } = full ?? {};
  return card && proposal && ['merged', 'waiting', 'sent'].includes(proposal.state) ? { card, proposal } : null;
}

/** A project whose folder goes along needs what it is for: the gallery's sentence of it, else the project's own. */
async function purposeOf({ id, project }: LibraryEntryFull): Promise<Pick<ContributionRequest, 'purpose'>> {
  if (!project) return {};
  const { project: beside } = await contributionStanding(id);
  if (!beside || beside.kind === 'there') return {};
  if (beside.gallery) return { purpose: { en: beside.gallery.en, ...(beside.gallery.de === null ? {} : { de: beside.gallery.de }) } };
  return project.purpose ? { purpose: { en: project.purpose } } : {};
}

export function UpdatePath({ tile, title, shown, prepared, entry, full, loading, inChat, working, now, onFix, onDone }: Props) {
  const version = entry.version + 1;
  const server = useOffer(tile, { ...shown, reload: () => onDone(null) });
  const last = lastTime(full);
  const [everyone, setEveryone] = useState(false);
  const [text, setText] = useState<CardText | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setEveryone(false), [shown.changed]);
  const problems = prepared.problems.length > 0;

  const go = async () => {
    setBusy(true);
    const made = await server.offer(prepared);
    let failed: unknown = null;
    if (made && last) {
      try {
        await propose(made.id, { ...ideaOf(text ?? cardText(last.card), last.card.version, made), ...(await purposeOf(made)) });
      } catch (failure) {
        failed = failure;
      }
    }
    setBusy(false);
    if (made) onDone(failed);
  };

  return (
    <div className="copy-update" data-testid="copy-update">
      <ol className="copy-stages">
        <Stage n={1} stage="copy" state="done" title={t('A new copy, version {version}', { version })} at={relativeTime(prepared.preparedAt, now)}>
          <CopyView offer={prepared} title={title} changed={shown.changed > 0} working={working} folded={inChat} onFix={onFix} changes={prepared.changes ?? undefined} />
        </Stage>
        <Stage n={2} stage="server" state="open" title={t('Version {version} in this server’s gallery', { version })}>
          <p className="share-hint">{t('Copies people took keep their version until they say yes to this one.')}</p>
          <ServerConsent offer={server} blocked={problems} problems={problems} />
        </Stage>
        {last && (
          <Stage n={3} stage="everyone" state="open" title={t('Version {version} in the gallery for everyone', { version: last.card.version })}>
            <LastCard card={last.card} text={text} onChange={setText} />
            {last.proposal.state !== 'merged' && <p className="share-hint">{t('It takes the place of your proposal that has not ended yet.')}</p>}
            {text && <IdeaCardFields value={text} onChange={setText} nameFixed={last.card.nameFixed} />}
            <EveryoneConsent project={prepared.project} agreed={everyone} setAgreed={setEveryone} blocked={problems} />
          </Stage>
        )}
      </ol>
      <div className="copy-foot">
        {!inChat && (
          <button type="button" className="button" onClick={(event) => event.currentTarget.closest('dialog')?.close()}>
            {t('Not now')}
          </button>
        )}
        <button type="button" className="button button-primary copy-commit" disabled={!server.agreed || problems || loading || (last !== null && !everyone) || busy} onClick={() => void go()}>
          {busy && <SpinnerIcon size={13} />}
          {last ? t('Offer version {version} and propose it', { version }) : t('Offer version {version}', { version })}
        </button>
      </div>
      <Failed>{server.error}</Failed>
    </div>
  );
}

/** Which card goes with it, and the way to change it, which brings its fields. */
function LastCard({ card, text, onChange }: { card: ProposalCard; text: CardText | null; onChange: (text: CardText) => void }) {
  return (
    <p className="share-hint" data-testid="last-card">
      {card.credit
        ? t('With last time’s card: “{title}”, credited to {name}.', { title: card.en.title, name: card.credit })
        : t('With last time’s card: “{title}”, credited to nobody.', { title: card.en.title })}{' '}
      {!text && (
        <button type="button" className="link-button" onClick={() => onChange(cardText(card))}>
          {t('Change the card')}
        </button>
      )}
    </p>
  );
}
