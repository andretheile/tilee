// What a tile's buttons do outside of it, before the person allows them and whenever they look later: each action by its
// title, the hosts and the keys, "Allow", and switching them off. All of it is from the tile's `widget.json`, which the hub
// reads itself, and stands here as text.

import { useEffect, useId, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { fullTime, relativeTime, useNow } from '../parts/hooks.ts';
import { CheckIcon, SpinnerIcon } from '../parts/icons.tsx';
import { Hosts } from '../parts/ProjectParts.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { useKept, type ActionsOfTile } from '../server/index.ts';
import { actionErrorText, actions, actionsBlocked, allowActions, switchActionsOff, useActionsOf } from './actions.ts';

/** The window may come up at a press in the tile: no button of it takes the second half of a double one. */
const SETTLE_MS = 1000;

export function ActionsDialog({ tile, title, onClose }: { tile: string; title: string; onClose: () => void }) {
  const modal = useModal(onClose);
  const id = useId();
  const { value } = useKept(actions);
  const its = useActionsOf(tile);
  const { busy, error, run } = useAction(actionErrorText);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [its?.digest]);
  const blocked = actionsBlocked(value?.reason);
  const allows = its && its.stand !== 'allowed';
  return (
    <dialog {...modal} className="dialog tile-setup-dialog" aria-labelledby={id} data-testid="actions-dialog" data-stand={its?.stand}>
      <div className="dialog-body">
        <Head id={id} title={t('What the buttons of “{title}” may do', { title })} onClose={onClose} />
        {its ? <Asked its={its} /> : value ? <p>{t('This tile has no such buttons any more.')}</p> : <LoadingRows />}
        {blocked && <p className="field-hint project-caution">{blocked}</p>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {its && (
          <footer className="dialog-foot">
            <button type="button" className="button" onClick={onClose}>
              {its.stand === 'waiting' ? t('Not now') : t('Close')}
            </button>
            {allows ? (
              <button type="button" className="button button-primary" disabled={busy !== null || !settled} onClick={() => void run(() => allowActions(tile, its.digest)).then((done) => done && onClose())}>
                {busy ? <SpinnerIcon size={13} /> : <CheckIcon size={13} />}
                {its.stand === 'off' ? t('Switch on') : t('Allow')}
              </button>
            ) : (
              <button type="button" className="button" disabled={busy !== null || !settled} onClick={() => void run(() => switchActionsOff(tile)).then((done) => done && onClose())}>
                {busy && <SpinnerIcon size={13} />}
                {t('Switch the buttons off')}
              </button>
            )}
          </footer>
        )}
      </div>
    </dialog>
  );
}

/** Where the yes stands, in a sentence. */
function Stands({ its: { stand, at } }: { its: ActionsOfTile }) {
  const now = useNow(60_000);
  const when = at ? relativeTime(at, now) : '';
  const words =
    stand === 'off'
      ? t('You switched them off {when}.', { when })
      : stand === 'allowed'
        ? t('You allowed this {when}.', { when })
        : at
          ? t('This tile asks for more than you allowed. Until you allow it again its buttons do nothing.')
          : t('This tile has buttons that do something outside of Tilee. They do nothing until you allow them.');
  return (
    <p className="dialog-lead" title={at ? fullTime(at) : undefined}>
      {words}
    </p>
  );
}

function Asked({ its }: { its: ActionsOfTile }) {
  const heading = useId();
  // Nothing is marked as new while everything is.
  const added = its.added;
  const isNew = (name: string) => added?.actions.includes(name) === true;
  return (
    <div className="tile-actions">
      <Stands its={its} />
      <h3 className="tile-run-heading" id={heading}>
        {t('They may do this')}
      </h3>
      <ul className="tile-actions-list" aria-labelledby={heading}>
        {its.actions.map(({ name, title, reads }) => (
          <li key={name} data-action={name}>
            <span>{title}</span>
            {isNew(name) && <strong className="tile-actions-new">{t('New#action')}</strong>}
            {reads && <span className="field-hint">{t('also by itself, while you look at the tile')}</span>}
          </li>
        ))}
      </ul>
      <Hosts hosts={its.hosts} before={added && its.hosts.filter((host) => !added.hosts.includes(host))} />
      <p className="field-hint">
        {its.secrets.length > 0 ? t('Your keys that go along: {names}', { names: its.secrets.map((name) => (added?.secrets.includes(name) ? t('{name} (new)', { name }) : name)).join(', ') }) : t('None of your keys goes along.')}
      </p>
      <p className="field-hint">{t('Only you can press them. Whoever you share the tile with sees neither the buttons nor their answers.')}</p>
      <p className="field-hint">{t('You are asked again when an action, a key or an address is added, but not when the tile gets a new look or a repaired script. What a key allows at a service, a script can do there.')}</p>
    </div>
  );
}
