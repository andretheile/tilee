// The windows of wishes: in one, whoever has somebody else's tile wishes for a change of it and sees what became of what
// they wished before; in the other, the tile's owner has all wishes for it.
//
// A wish is somebody's own words: shown as text and nothing else.

import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../i18n/index.ts';
import { useAction } from '../parts/action.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { Facts } from '../parts/Facts.tsx';
import { fullTime } from '../parts/hooks.ts';
import { SpinnerIcon } from '../parts/icons.tsx';
import type { TileWish } from '../server/index.ts';
import { WISH_MAX } from '../shared/index.ts';
import { WishAnswers } from './TileWishes.tsx';
import { dropWish, sendWish, stopWishes, useWishes } from './wishes.ts';

interface WindowProps {
  /** The tile as this person's board names it. */
  dataKey: string;
  title: string;
  onClose: () => void;
}

/** `owner`: the name of whose tile it is. */
export function WishWindow({ dataKey, title, owner, onClose }: WindowProps & { owner: string }) {
  const modal = useModal(onClose);
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, clear, run } = useAction();
  const wishes = useWishes(dataKey);
  useEffect(() => field.current?.focus(), []);
  const isEmpty = text.trim() === '';
  const send = async () => {
    if (!(await run(() => sendWish(dataKey, text), 'send'))) return;
    setText('');
    setSent(true);
  };
  return (
    <dialog {...modal} className="dialog" aria-labelledby={`${id}-title`} data-testid="wish-window">
      <form
        className="dialog-body"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!isEmpty && busy === null) void send();
        }}
      >
        <Head
          id={`${id}-title`}
          title={t('Wish for a change')}
          lead={t('Of the tile “{title}”. Only {name} reads it, and decides whether it is built. Then everybody who has the tile gets it.', { title, name: owner })}
          onClose={onClose}
        />
        <div className="field">
          <label className="field-label" htmlFor={`${id}-text`}>
            {t('What should be different?')}
          </label>
          <textarea
            ref={field}
            id={`${id}-text`}
            className="input ask-text"
            rows={3}
            maxLength={WISH_MAX}
            placeholder={t('Show who has the key')}
            value={text}
            onChange={(event) => {
              clear();
              setSent(false);
              setText(event.target.value);
            }}
            // One line of text: Enter sends nothing and writes no second line.
            onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
          />
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <p role="status" className="share-hint">
          {sent ? t('{name} has your wish. You’ll hear when it is in the tile.', { name: owner }) : ''}
        </p>
        {wishes.length > 0 && (
          <section className="dialog-part" aria-labelledby={`${id}-yours`}>
            <h3 className="dialog-part-title" id={`${id}-yours`}>
              {t('Your wishes for this tile')}
            </h3>
            <ul className="ask-list">
              {wishes.map((wish) => (
                <OwnWish key={wish.id} wish={wish} />
              ))}
            </ul>
          </section>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Close')}
          </button>
          <button type="submit" className="button button-primary" disabled={isEmpty || busy !== null} data-testid="wish-send">
            {busy === 'send' && <SpinnerIcon size={13} />}
            {t('Send the wish')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

/** How far a wish is, for whoever has it. */
const FAR: Record<TileWish['state'], (name: string) => string> = {
  open: (name) => t('{name} hasn’t answered yet.', { name }),
  taken: (name) => t('{name} is having it built.', { name }),
  in: () => t('It is in the tile.'),
  declined: (name) => t('{name} says: not now.', { name }),
};

function OwnWish({ wish }: { wish: TileWish }) {
  const headId = useId();
  const { busy, error, run } = useAction();
  return (
    <li className="ask-item" aria-labelledby={headId} data-wish={wish.id} data-state={wish.state}>
      <p className="tile-ask-text" id={headId}>
        {wish.text}
      </p>
      <p className="ask-state">{FAR[wish.state](wish.with.name)}</p>
      {wish.state !== 'taken' && (
        <div className="ask-actions">
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => dropWish(wish.id), 'drop')}>
            {busy === 'drop' && <SpinnerIcon size={12} />} {wish.state === 'open' ? t('Take the wish back') : t('Remove from the list')}
          </button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** All wishes for one of the person's own tiles. */
export function WishesDialog({ dataKey, title, onClose }: WindowProps) {
  const modal = useModal(onClose);
  const titleId = useId();
  const wishes = useWishes(dataKey);
  return (
    <dialog {...modal} className="dialog" aria-labelledby={titleId} data-testid="wishes-dialog">
      <div className="dialog-body">
        <Head id={titleId} title={t('Wishes for “{title}”', { title })} onClose={onClose} />
        {wishes.length === 0 ? (
          <p className="share-hint" role="status">
            {t('There is no wish here any more.')}
          </p>
        ) : (
          <ul className="ask-list">
            {wishes.map((wish) => (
              <WishOfAnother key={wish.id} wish={wish} />
            ))}
          </ul>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Close')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

/** How far a wish is, for the tile's owner; one that waits has its answers instead. */
const DONE: Record<Exclude<TileWish['state'], 'open'>, () => string> = {
  taken: () => t('Your builder has it.'),
  in: () => t('It is in the tile.'),
  declined: () => t('You said: not now.'),
};

function WishOfAnother({ wish }: { wish: TileWish }) {
  const headId = useId();
  const action = useAction();
  const { busy, error, run } = action;
  const [sure, setSure] = useState(false);
  const { state } = wish;
  return (
    <li className="ask-item" aria-labelledby={headId} data-wish={wish.id} data-state={state}>
      <p className="tile-ask-who">
        <Facts of={[t('{name} wishes', { name: wish.with.name }), <time dateTime={wish.at}>{fullTime(wish.at)}</time>]} />
      </p>
      <h3 className="tile-ask-text" id={headId}>
        {wish.text}
      </h3>
      {state !== 'open' && <p className="ask-state">{DONE[state]()}</p>}
      {(state === 'open' || state === 'declined') && <WishAnswers wish={wish} action={action} />}
      {state === 'open' && (
        <p className="share-hint">
          <button type="button" className="link-button" disabled={busy !== null} onClick={() => (sure ? void run(() => stopWishes(wish.id), 'stop') : setSure(true))}>
            {sure ? t('No wishes and no questions from {name} any more: press again', { name: wish.with.name }) : t('No more from {name}…', { name: wish.with.name })}
          </button>
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
