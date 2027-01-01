// The card of an entry or a starter in the gallery, with what a person can do with it: take it, or, for one of their own,
// withdraw it and share its copy further.

import { useEffect, useId, useRef, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { CheckIcon, SpinnerIcon } from '../parts/icons.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { goToFirstSteps, session, useAccount } from '../entry/index.ts';
import { linkTo, navigate } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { openSettings } from '../parts/settings-window.ts';
import { toBoard } from '../parts/to-board.ts';
import { toChat } from '../parts/to-chat.ts';
import { HubError, type LibraryEntry, type LibraryEntryFull, type TakenTile } from '../server/index.ts';
import { useSigninOptions } from '../server/index.ts';
import { offersOwnWorkspace } from '../words/settings-place.ts';
import { changeRequest, updateLabel } from '../words/taken-tiles.ts';
import { CardFace, type CardsHere } from './CardFace.tsx';
import { loadFull, withdrawEntry } from './library.ts';
import { canShareWithEveryone, needsWorkspace } from './needs.ts';
import { OpenedEntry } from './OpenedEntry.tsx';
import { ProposalStanding, TakeBack } from './ProposalStanding.tsx';
import { withdrawProposal } from './proposals.ts';
import { useSurroundings } from './surroundings.ts';
import { onBoardLine } from './take-words.ts';
import { TileUpdateDialog } from './TileUpdate.tsx';
import { useTrying } from './trying.ts';
import { Installing, takeLabel, useTake, type Take, type TakeAction } from './use-take.tsx';

interface Props {
  entry: LibraryEntry;
  cards: CardsHere;
  /** The person chose it before they signed up: it is marked once. */
  chosen: boolean;
  /** The entry is another one now, or gone: the list loads again. */
  onGone: () => void;
}

export function EntryCard({ entry, cards, chosen, onGone }: Props) {
  const { onHub, noBuilder } = session.use();
  // Said before the press, so that a take can no longer fail after it for want of a workspace.
  const needs = needsWorkspace(entry, onHub);
  const open = useTrying(entry.id);
  const full = useFull(entry, open || cards.live.ids.has(entry.id), onGone);
  const titleId = useId();
  const card = useRef<HTMLElement>(null);
  const take = useTake({
    entry,
    where: 'gallery',
    full,
    onGone,
    onTaken: (action, widget) => {
      if (action !== 'start') return;
      // The builder's chat on the board, with the request begun and nothing sent; the copy named by the name the take
      // gave it, never by a text of the entry.
      toChat.askBuilder(changeRequest(widget));
      navigate('/');
    },
  });
  const shown = { ...cards, entry, example: full && { value: full.example, wide: full.wide }, needsWorkspace: needs, onHub };
  /** What can be done with it. `opened`: in the tile's window, where the builder can start from it too. */
  const taking = (opened: boolean) => (
    <>
      <div className="gallery-actions">
        {take.state.phase === 'done' && take.state.action === 'add' ? (
          <Added widget={take.state.widget} card={card} />
        ) : needs ? (
          <ConnectFirst titleId={titleId} />
        ) : (
          <>
            {opened && !noBuilder && <TakeButton action="start" titleId={titleId} take={take} />}
            <TakeButton action="add" titleId={titleId} take={take} primary={opened} again={(entry.onBoard ?? []).length > 0} />
          </>
        )}
      </div>
      {/* Said once, where the person is. */}
      {opened === open && <TakeStanding take={take} title={entry.title} />}
    </>
  );
  return (
    <>
      <article
        ref={card}
        className="gallery-card"
        aria-labelledby={titleId}
        data-entry={entry.id}
        data-starter={entry.starter ? '' : undefined}
        data-mine={entry.mine ? '' : undefined}
        data-gallery={entry.gallery ? entry.gallery.id : undefined}
        data-chosen={chosen ? '' : undefined}
      >
        <CardFace {...shown} titleId={titleId} />
        {chosen && (
          <p className="gallery-chosen" role="status">
            {t('You chose this tile before you signed up. Add it to your board when you like.')}
          </p>
        )}
        {entry.onBoard && entry.onBoard.length > 0 && <OnBoard entry={entry} tiles={entry.onBoard} titleId={titleId} onUpdated={onGone} />}
        {entry.mine ? <OwnEntry entry={entry} titleId={titleId} onGone={onGone} /> : taking(false)}
        {take.dialog}
      </article>
      <OpenedEntry {...shown}>{!entry.mine && taking(true)}</OpenedEntry>
    </>
  );
}

/** The entry with its files and example in the version the card shows, loaded once its preview may be live; null before. */
function useFull(entry: LibraryEntry, live: boolean, onGone: () => void): LibraryEntryFull | null {
  const [full, setFull] = useState<LibraryEntryFull | null>(null);
  const current = full?.version === entry.version ? full : null;
  useEffect(() => {
    if (!live || current) return;
    let there = true;
    loadFull(entry).then(
      (loaded) => there && setFull(loaded),
      (failure: unknown) => {
        if (there && failure instanceof HubError && failure.code === 'unknown_entry') onGone();
      },
    );
    return () => {
      there = false;
    };
  }, [live, current, entry, onGone]);
  return current;
}

/** A link to the board, which goes to the tile where it is opened here and not in a tab of its own. */
const toTile = (widget: string) => ({
  href: '/',
  onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
    linkTo('/')(event);
    if (event.defaultPrevented) toBoard.showTile(widget);
  },
});

/** The tile is on the board now: the way there takes the focus that the card's button had. */
function Added({ widget, card }: { widget: string; card: React.RefObject<HTMLElement | null> }) {
  const boardLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const focused = document.activeElement;
    if (!focused || focused === document.body || card.current?.contains(focused)) boardLink.current?.focus();
  }, [card]);
  return (
    <p className="gallery-added" role="status">
      <CheckIcon size={13} />
      <span>{t('Added.')}</span>
      <a ref={boardLink} className="button button-small" {...toTile(widget)}>
        {t('Open my board')}
      </a>
    </p>
  );
}

/** Leads to where the person gets an AI of their own: the settings have every way to one; a server that offers none has no such entry there, and the First steps card says so. */
function ConnectFirst({ titleId }: { titleId: string }) {
  const own = offersOwnWorkspace({ me: useAccount(), options: useSigninOptions() });
  return (
    <button type="button" className="button" aria-describedby={titleId} onClick={() => (own ? openSettings('workspace') : goToFirstSteps('ai'))}>
      {t('Connect your AI first')}
    </button>
  );
}

/** `titleId`: the card's title: a list of buttons that say the same tells them apart by it. `primary`: what its window is for. `again`: there is one of it on the board. */
function TakeButton({ action, titleId, take, primary = false, again = false }: { action: TakeAction; titleId: string; take: Take; primary?: boolean; again?: boolean }) {
  const mine = take.busy === action;
  return (
    <button type="button" className={primary ? 'button button-primary' : 'button'} disabled={take.busy !== null || take.waiting} aria-describedby={titleId} onClick={() => take.start(action)}>
      {mine && <SpinnerIcon size={13} />}
      {mine && take.wakes ? waitingWord() : takeLabel(action, 'gallery', again)}
    </button>
  );
}

/** How the take is going, or why there was none. */
function TakeStanding({ take, title }: { take: Take; title: string }) {
  if (take.state.phase === 'failed') {
    return (
      <p className="form-error" role="alert">
        {take.state.error}
      </p>
    );
  }
  if (take.installing) return <Installing />;
  return (
    take.busy && (
      <span className="sr-only" role="status">
        {take.busy === 'add' ? t('Adding “{title}” to your board…', { title }) : t('Taking “{title}”…', { title })}
      </span>
    )
  );
}

/**
 * What the person can do with their own entry, and where its proposal for everyone stands. Taking back one that waits
 * is among the tile's copies for others, where the card leads; where it cannot (the tile is not on the board, or the
 * person has no builder), it is here.
 */
function OwnEntry({ entry, titleId, onGone }: { entry: LibraryEntry; titleId: string; onGone: () => void }) {
  const { board, showCopies } = useSurroundings();
  const { noBuilder } = session.use();
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();
  const leadsToCopies = board.widgets[entry.widget] !== undefined && !entry.widget.startsWith('@') && !noBuilder;
  const withdraw = async () => {
    if (await run(() => withdrawEntry(entry.id))) onGone();
  };
  return (
    <>
      <div className="gallery-actions">
        {confirming ? (
          <div className="secret-confirm gallery-confirm" role="group" aria-label={t('Withdraw “{title}”?', { title: entry.title })}>
            <p>{t('Withdraw “{title}” from the gallery? Copies others took stay with them.', { title: entry.title })}</p>
            <button type="button" className="button button-small button-danger" disabled={busy !== null} autoFocus onClick={() => void withdraw()}>
              {busy && <SpinnerIcon size={12} />} {t('Withdraw')}
            </button>
            <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setConfirming(false)}>
              {t('Keep it')}
            </button>
          </div>
        ) : (
          <>
            <button type="button" className="button" aria-describedby={titleId} onClick={() => setConfirming(true)}>
              {t('Withdraw')}
            </button>
            {canShareWithEveryone(entry) && leadsToCopies && (
              <button type="button" className="button" aria-describedby={titleId} onClick={() => showCopies(entry.widget)}>
                {t('Copies for others')}
              </button>
            )}
          </>
        )}
      </div>
      {entry.proposal && (
        <ProposalStanding proposal={entry.proposal} className="gallery-proposal">
          <TakeBack takeBack={() => withdrawProposal(entry.id)} waits={!leadsToCopies && entry.proposal.state === 'waiting'} describedBy={titleId} />
        </ProposalStanding>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * The person's tiles taken from this card's source, by their record: which version each has, the way to
 * it, and for one whose source has a newer version the way to update it, which opens the update's window.
 */
function OnBoard({ entry, tiles, titleId, onUpdated }: { entry: LibraryEntry; tiles: TakenTile[]; titleId: string; onUpdated: () => void }) {
  const [open, setOpen] = useState<TakenTile | null>(null);
  return (
    <div className="gallery-on-board" data-testid="gallery-on-board">
      {tiles.map((tile) => (
        <p key={tile.widget} data-widget={tile.widget}>
          <CheckIcon size={11} /> <span>{onBoardLine(tile, tiles.length > 1)}</span>
          <a className="link-button" aria-label={t('Show it: {title}', { title: tile.title })} {...toTile(tile.widget)}>
            {t('Show it')}
          </a>
          {tile.newer && (
            <button type="button" className="button button-small" aria-describedby={titleId} onClick={() => setOpen(tile)}>
              {updateLabel(entry.starter ? null : entry.version)}
            </button>
          )}
        </p>
      ))}
      {open && <TileUpdateDialog widget={open.widget} title={open.title} onClose={() => setOpen(null)} onUpdated={onUpdated} />}
    </div>
  );
}
