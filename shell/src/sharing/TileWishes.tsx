// The wishes at the top of one of the person's own tiles: the one that waits for them, with its answers as buttons, and
// what the builder made of others, which only they have until they give it to everybody.

import { useState } from 'react';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { useAction, type Action } from '../parts/action.ts';
import { Facts } from '../parts/Facts.tsx';
import { ChevronIcon, SpinnerIcon } from '../parts/icons.tsx';
import type { OwnTile, TileAddition } from '../parts/tile-additions.ts';
import { toChat } from '../parts/to-chat.ts';
import { wall } from '../parts/wall.ts';
import type { TileWish } from '../server/index.ts';
import { WishesDialog } from './windows.ts';
import { buildWish, canBuild, giveToAll, settleWish, takeBack, useWishes } from './wishes.ts';

/** For one of the person's own tiles, on the board as only they see it. */
export function useWishesFor({ name, title, board, info }: OwnTile): TileAddition {
  const wishes = useWishes(name);
  const [listed, setListed] = useState(false);
  const { acting } = session.use();
  if (board.mode !== 'server' || wall || acting || !info || (board.view ?? 'draft') !== 'draft') return {};
  const open = wishes.filter((wish) => wish.state === 'open');
  const { withheld } = info;
  if (!withheld && open.length === 0 && !listed) return {};
  return {
    strips: (
      <>
        {withheld && <Withheld tile={name} revision={info.revision} withheld={withheld} taken={wishes.filter((wish) => wish.state === 'taken')} />}
        {open[0] && (withheld ? <WishLine wishes={open} onOpen={() => setListed(true)} /> : <WaitingWish wish={open[0]} more={open.length - 1} onList={() => setListed(true)} />)}
      </>
    ),
    windows: listed && <WishesDialog dataKey={name} title={title} onClose={() => setListed(false)} />,
  };
}

/** The wish that waits for the person longest is not the first: the newest is, as the list has them. */
function WaitingWish({ wish, more, onList }: { wish: TileWish; more: number; onList: () => void }) {
  const action = useAction();
  return (
    <section className="tile-ask" aria-label={t('A wish for this tile')} data-wish={wish.id} data-testid="tile-wish">
      <p className="tile-ask-who">
        <Facts of={[t('{name} wishes', { name: wish.with.name }), more > 0 && t('{n} more after this|{n} more after this', { n: more })]} />
      </p>
      <p className="tile-ask-text">{wish.text}</p>
      <WishAnswers wish={wish} action={action} />
      <p className="tile-ask-note">
        {canBuild(session.get()) && <>{t('You see the new version first. The others get it when you release it.')} </>}
        <button type="button" className="link-button" aria-haspopup="dialog" onClick={onList}>
          {t('All wishes…')}
        </button>
      </p>
      <Failed error={action.error} />
    </section>
  );
}

/** What the owner says to a wish that waits: one press each. */
export function WishAnswers({ wish, action: { busy, run } }: { wish: TileWish; action: Pick<Action, 'busy' | 'run'> }) {
  const builds = canBuild(session.use());
  return (
    <div className="ask-answers" role="group" aria-label={t('Your answer')}>
      <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void run(() => (builds ? buildWish(wish) : settleWish(wish.id, 'in')), 'yes')}>
        {busy === 'yes' && <SpinnerIcon size={12} />}
        {builds ? t('Have it built') : t('It’s in the tile')}
      </button>
      {wish.state === 'open' && (
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => settleWish(wish.id, 'declined'), 'no')}>
          {busy === 'no' && <SpinnerIcon size={12} />}
          {t('Not now')}
        </button>
      )}
    </div>
  );
}

/** The wishes that wait beside a new version, in one line that opens them. */
function WishLine({ wishes, onOpen }: { wishes: readonly TileWish[]; onOpen: () => void }) {
  const [first] = wishes;
  return (
    <button type="button" className="tile-ask-line" aria-haspopup="dialog" onClick={onOpen} data-testid="tile-wish-line">
      <span className="tile-ask-line-text">
        {wishes.length === 1 && first ? t('{name} wishes: {text}', { name: first.with.name, text: first.text }) : t('{n} open wish|{n} open wishes', { n: wishes.length })}
      </span>
      <ChevronIcon size={12} />
    </button>
  );
}

interface WithheldProps {
  tile: string;
  /** Of the version that the person sees. */
  revision: string;
  withheld: NonNullable<NonNullable<OwnTile['info']>['withheld']>;
  /** What the builder was given. */
  taken: readonly TileWish[];
}

/** What changes in the tile is the person's alone: whether there is something new, and what is to become of it. */
function Withheld({ tile, revision, withheld: { differs, goesBack, canGoBack }, taken }: WithheldProps) {
  const { busy, error, run } = useAction();
  const give = (label: string) => (
    <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void run(() => giveToAll(tile, revision), 'give')}>
      {busy === 'give' && <SpinnerIcon size={12} />}
      {label}
    </button>
  );
  const back = (label: string) => (
    <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => takeBack(tile), 'back')}>
      {busy === 'back' && <SpinnerIcon size={12} />}
      {label}
    </button>
  );
  const said = () => {
    if (goesBack) return { what: t('The version before is on its way back.'), buttons: null };
    if (differs) {
      return {
        what: t('Only you have the new version'),
        note: canGoBack ? t('The others still have the previous one.') : t('The others still have the previous one. It is in the tile’s history.'),
        buttons: (
          <>
            {give(t('Give it to everybody'))}
            {canGoBack && back(t('Take it back'))}
          </>
        ),
      };
    }
    if (taken.length === 0) return { what: t('Changes to this tile are only for you until you give them to everybody.'), buttons: give(t('Everybody gets changes at once')) };
    return {
      what: t('Your builder has the wish'),
      note: t('You see the new version first. The others get it when you release it.'),
      buttons: (
        <>
          <button type="button" className="button button-small" onClick={() => toChat.open('builder')}>
            {t('Look into the chat')}
          </button>
          {back(t('Let it wait again'))}
        </>
      ),
    };
  };
  const { what, note, buttons } = said();
  return (
    <section className="tile-ask" aria-label={t('A new version of this tile')} data-differs={differs ? '' : undefined} data-testid="tile-withheld">
      <p className="tile-ask-text">{what}</p>
      {taken.map((wish) => (
        <p key={wish.id} className="tile-ask-who">
          {t('{name} wishes: {text}', { name: wish.with.name, text: wish.text })}
        </p>
      ))}
      {buttons && <div className="ask-answers">{buttons}</div>}
      {note && <p className="tile-ask-note">{note}</p>}
      <Failed error={error} />
    </section>
  );
}

function Failed({ error }: { error: string | null }) {
  return (
    error && (
      <p className="form-error" role="alert">
        {error}
      </p>
    )
  );
}
