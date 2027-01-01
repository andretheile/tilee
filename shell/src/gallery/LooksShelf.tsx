// The looks on the gallery's page: colours, corners and a font for the whole board, each drawn in light and in dark.
// "Try it" shows the page in one; the line that the page has while a look is tried says how to keep it
// (look/TryLook.tsx).

import { useId, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { CheckIcon, SpinnerIcon } from '../parts/icons.tsx';
import { LoadingCards } from '../parts/Skeleton.tsx';
import { revealNextLook } from '../parts/hooks.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { LookSamples, ownLookTitle, tryLook, useTriedLook } from '../look/index.ts';
import { errorSentence, type GalleryLook, type LookOnBoard, type SharedLook } from '../server/index.ts';
import { asItIs, drawn, lookError, offered, renewLook, useLooks, withdrawLook, withdrawLookProposal } from './looks.ts';
import { ProposalStanding, TakeBack } from './ProposalStanding.tsx';
import { looksFor, type GalleryFilter } from './search.ts';
import { ShareLook } from './ShareLook.tsx';
import { Shelf } from './Shelves.tsx';
import { Failed } from './Stage.tsx';
import { useSurroundings } from './surroundings.ts';
import { gallerySource, madeFrom } from './words.ts';

export function LooksShelf({ filter, q }: { filter: GalleryFilter; q: string }) {
  const { value, error } = useLooks();
  const alone = filter === 'looks';
  if (!alone && filter !== 'all') return null;
  if (!value) return alone ? error ? <Failed>{errorSentence(error)}</Failed> : <LoadingCards n={4} headed /> : null;
  const looks = looksFor(filter, value, q);
  return (
    <Shelf
      heading={t('Looks')}
      alone={alone}
      hint={t('Colours, corners and a font for your whole board. Trying one changes nothing: your board has its own look again once you go back.')}
      empty={q ? t('No look fits “{q}”.', { q }) : t('Nobody has shared a look yet. You can share one of yours in the settings, under Look.')}
      count={looks.length}
      id="gallery-looks"
      hideEmpty={!alone}
    >
      {looks.map((look) => (
        <LookCard key={look.id} look={look} />
      ))}
    </Shelf>
  );
}

function LookCard({ look }: { look: GalleryLook }) {
  const { theme } = useSurroundings();
  const titleId = useId();
  const { id, title, description, gallery, mine } = look;
  return (
    <article className="gallery-card look-card" aria-labelledby={titleId} data-look={id} data-mine={mine ? '' : undefined} data-gallery={gallery?.id}>
      <div className="gallery-card-head">
        <h3 id={titleId} className="gallery-card-title">
          {title}
        </h3>
      </div>
      <p className="gallery-card-desc">{description}</p>
      <LookSamples look={drawn(look)} theme={theme} />
      <Origin look={look} />
      {look.onBoard.length > 0 && <OnBoard look={look} titleId={titleId} />}
      {mine ? <Mine look={look} mine={mine} titleId={titleId} /> : <TryIt look={look} titleId={titleId} />}
    </article>
  );
}

/** Who it is from, and the look it was made from. */
function Origin({ look: { by, gallery, after } }: { look: GalleryLook }) {
  const { appName } = useSurroundings().board;
  return (
    <ul className="gallery-facts">
      <li className="gallery-by">{gallery ? gallerySource(gallery, appName) : t('by {name}', { name: by })}</li>
      {gallery && by && <li className="gallery-credit">{t('by {name}', { name: by })}</li>}
      {after && <li>{madeFrom(after)}</li>}
    </ul>
  );
}

/** One that the board has already as it is now is tried by its name there: it is not taken a second time. */
function TryIt({ look, titleId }: { look: GalleryLook; titleId: string }) {
  const { board, theme } = useSurroundings();
  const has = asItIs(look);
  const tried = useTriedLook(board);
  const trying = tried !== null && 'name' in tried && tried.name === (has?.name ?? look.id);
  if (has && theme.look === has.name) {
    return (
      <p className="look-worn">
        <CheckIcon size={13} /> {t('Your board has this look.')}
      </p>
    );
  }
  return (
    <div className="gallery-actions">
      <button
        type="button"
        className="button"
        aria-describedby={titleId}
        onClick={() => {
          revealNextLook();
          tryLook(trying ? null : (has?.name ?? offered(look)));
        }}
      >
        {trying ? t('Back') : t('Try it')}
      </button>
    </div>
  );
}

/** The looks of the board that were taken from an earlier version, each with the way to this one. */
function OnBoard({ look, titleId }: { look: GalleryLook; titleId: string }) {
  const older = look.onBoard.filter((one) => one.version < look.version);
  return (
    older.length > 0 && (
      <div className="gallery-on-board">
        {older.map((one) => (
          <Older key={one.name} look={look} one={one} titleId={titleId} />
        ))}
      </div>
    )
  );
}

function Older({ look, one, titleId }: { look: GalleryLook; one: LookOnBoard; titleId: string }) {
  const { board, theme } = useSurroundings();
  const { busy, error, clear, run } = useAction(lookError);
  const [asking, setAsking] = useState(false);
  const own = board.looks?.find(({ name }) => name === one.name);
  const version = formatNumber(look.version);
  const renew = () => void run(() => renewLook(look, one.name, theme));
  return (
    <>
      {asking ? (
        <div className="secret-confirm gallery-confirm" role="group" aria-label={t('Replace yours?')}>
          <p>{t('You changed this look. Version {version} takes the place of yours, and your changes are gone.', { version })}</p>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} autoFocus onClick={renew}>
            {busy && <SpinnerIcon size={12} />} {t('Replace it')}
          </button>
          <button
            type="button"
            className="button button-small"
            disabled={busy !== null}
            onClick={() => {
              clear();
              setAsking(false);
            }}
          >
            {t('Keep mine')}
          </button>
        </div>
      ) : (
        <p data-name={one.name}>
          <CheckIcon size={11} /> <span>{t('Your look “{title}” is version {version} of it.', { title: own ? ownLookTitle(own) : one.name, version: formatNumber(one.version) })}</span>
          <button type="button" className="button button-small" aria-describedby={titleId} disabled={busy !== null} onClick={() => (one.changed ? setAsking(true) : renew())}>
            {busy && <SpinnerIcon size={12} />} {t('Take version {version}', { version })}
          </button>
        </p>
      )}
      <Failed>{error}</Failed>
    </>
  );
}

/** What the person can do with a look that they share, and where its proposal for everyone stands. */
function Mine({ look, mine, titleId }: { look: GalleryLook; mine: SharedLook; titleId: string }) {
  const { board } = useSurroundings();
  const { busy, error, run } = useAction(lookError);
  const [open, setOpen] = useState<'withdraw' | 'share' | null>(null);
  // The one of the board that it was made of, while it is there.
  const own = board.looks?.find(({ name }) => name === mine.name);
  const proposal = mine.proposed?.proposal ?? null;
  return (
    <>
      {mine.isRemoved && <p className="gallery-proposal-reason">{t('An administrator took this look out of the gallery. Only you still see it here.')}</p>}
      <div className="gallery-actions">
        {open === 'withdraw' ? (
          <div className="secret-confirm gallery-confirm" role="group" aria-label={t('Withdraw “{title}”?', { title: look.title })}>
            <p>{t('Withdraw “{title}” from the gallery? Whoever took it keeps theirs, and yours stays on your board.', { title: look.title })}</p>
            <button type="button" className="button button-small button-danger" disabled={busy !== null} autoFocus onClick={() => void run(() => withdrawLook(look.id))}>
              {busy && <SpinnerIcon size={12} />} {t('Withdraw')}
            </button>
            <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setOpen(null)}>
              {t('Keep it')}
            </button>
          </div>
        ) : (
          <>
            <button type="button" className="button" aria-describedby={titleId} onClick={() => setOpen('withdraw')}>
              {t('Withdraw')}
            </button>
            {own && !mine.isRemoved && (
              <button type="button" className="button" aria-describedby={titleId} onClick={() => setOpen('share')}>
                {t('Share this look…')}
              </button>
            )}
          </>
        )}
      </div>
      {proposal && (
        <ProposalStanding proposal={proposal} className="gallery-proposal">
          <TakeBack takeBack={() => withdrawLookProposal(look.id)} waits={proposal.state === 'waiting'} describedBy={titleId} />
        </ProposalStanding>
      )}
      <Failed>{error}</Failed>
      {open === 'share' && own && <ShareLook look={own} onClose={() => setOpen(null)} />}
    </>
  );
}
