// The person's lists of people to share with, the lists of others that they are on, where tiles show their name, and what
// goes between servers.

import { useEffect, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { Hint, WithHint } from '../parts/Hint.tsx';
import { PlusIcon, SpinnerIcon, UsersIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { useKept, type MemberOf } from '../server/index.ts';
import { joinAnd } from '../tile/index.ts';
import { FarRecord } from './FarRecord.tsx';
import { ListCard, listError } from './ListCard.tsx';
import { NameInTiles } from './NameInTiles.tsx';
import { createList, leaveOwner, lists as myLists, removeMember } from './shares.ts';
import { useSurroundings } from './surroundings.ts';

const LISTS_PER_USER = 20;

export function Lists() {
  useEffect(() => void myLists.load(), []);
  const lists = useKept(myLists).value;
  return (
    <>
      <CreateList full={(lists?.owned.length ?? 0) >= LISTS_PER_USER} />
      {lists === null ? (
        <LoadingRows />
      ) : (
        lists.owned.length > 0 && (
          <ul className="list-cards">
            {lists.owned.map((list) => (
              <ListCard key={list.id} list={list} />
            ))}
          </ul>
        )
      )}

      {lists && lists.memberOf.length > 0 && (
        <section className="sub-section" aria-labelledby="member-of">
          <WithHint about={t('Who shares with you by name')} hint={t('People who share with you alone, or have you on a list of theirs. Only they see what a list is called.')}>
            <h2 id="member-of" className="sub-heading">
              {t('Who shares with you by name')}
            </h2>
          </WithHint>
          <ul className="rows">
            {lists.memberOf.map((way) => (
              <MemberOfRow key={way.id ?? `@${way.owner.handle}`} way={way} />
            ))}
          </ul>
        </section>
      )}

      <NameInTiles />
      <FarRecord />
    </>
  );
}

function CreateList({ full }: { full: boolean }) {
  const [name, setName] = useState('');
  const { busy, error, run, clear } = useAction(listError);
  useEffect(() => clear(), [name, clear]);
  return (
    <form
      className="inline-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        void run(() => createList(name.trim()), 'create').then((ok) => ok && setName(''));
      }}
    >
      <input
        className="input"
        placeholder={full ? t('You have {n} lists, which is the most.', { n: LISTS_PER_USER }) : t('New list, such as Family')}
        aria-label={t('Name of a new list')}
        maxLength={40}
        value={name}
        disabled={full}
        onChange={(e) => setName(e.target.value)}
      />
      <button type="submit" className="button button-primary" disabled={full || busy !== null || !name.trim()}>
        {busy ? <SpinnerIcon size={13} /> : <PlusIcon size={13} />}
        {t('Create list')}
      </button>
      <Hint about={t('Your lists')}>{t('A list is a group of people, such as your family. Share a tile with a list, and everyone on it sees it. Only you see what the list is called and who is on it.')}</Hint>
      {error && (
        <p className="form-error inline-form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** One way somebody shares with the user by name: with them alone, or through a list, whose name stays its owner's. */
function MemberOfRow({ way }: { way: MemberOf }) {
  const { handle: me } = useSurroundings();
  const { id, owner, tiles } = way;
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction(listError);
  const what = tiles.length > 0 ? joinAnd(tiles.map((tile) => t('“{title}”', { title: tile.title }))) : t('No tile now');
  return (
    <li className="row" data-owner={owner.handle} data-list-id={id ?? undefined}>
      <span className="row-icon" aria-hidden="true">
        <UsersIcon size={14} />
      </span>
      <span className="row-text">
        <span className="row-title">
          <span className="row-owner">{owner.name}</span> <span className="row-handle">@{owner.handle}</span>
        </span>
        <span className="row-meta">
          {confirming ? t('You stop seeing what they share this way.') : id === null ? t('With you alone: {tiles}', { tiles: what }) : t('Through a list: {tiles}', { tiles: what })}
        </span>
      </span>
      {confirming ? (
        <span className="row-actions">
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void run(() => (id === null ? leaveOwner(owner.handle) : removeMember(id, me)), 'leave')}>
            {busy && <SpinnerIcon size={12} />}
            {t('Leave')}
          </button>
          <button type="button" className="button button-small" onClick={() => setConfirming(false)}>
            {t('Stay')}
          </button>
        </span>
      ) : (
        <button type="button" className="button button-small" aria-label={t('Leave what {name} shares: {tiles}', { name: owner.name, tiles: what })} onClick={() => setConfirming(true)}>
          {t('Leave')}
        </button>
      )}
      {error && (
        <p className="form-error row-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
