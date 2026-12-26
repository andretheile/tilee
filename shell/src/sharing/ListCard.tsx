// One of the person's lists: its name, what it sees, who is on it, and what can be done with it.

import { useEffect, useState } from 'react';
import { useAction, type Action } from '../action.ts';
import { CloseIcon, PencilIcon, PlusIcon, SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { initials } from '../components/people.ts';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { useKept, type OwnedList } from '../server/index.ts';
import { PERSON_ADDRESS_MAX } from '../shared/index.ts';
import { joinAnd, shownTitle } from '../tile/index.ts';
import { unknownSentence } from './PersonField.tsx';
import { addMember, deleteList, removeMember, renameList, shares } from './shares.ts';
import { useSurroundings } from './surroundings.ts';

/** What went wrong with a list, in a sentence. */
export function listError(error: unknown): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'unknown_user':
        return unknownSentence();
      case 'own_list':
        return t('You always see your own tiles; add other people.');
      case 'list_name_taken':
        return t('You already have a list with that name.');
    }
  }
  // The page's sentence for any other code, else the hub's message.
  return errorSentence(error);
}

/** The titles of the tiles that people on the list see. */
function useTilesOf(list: OwnedList): string[] {
  const { board } = useSurroundings();
  return Object.entries(useKept(shares).value?.widgets ?? {})
    .filter(([, audience]) => audience.lists.some((l) => l.id === list.id))
    .map(([name]) => shownTitle(board.widgets[name]?.manifest) ?? name);
}

export function ListCard({ list }: { list: OwnedList }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [handle, setHandle] = useState('');
  const action = useAction(listError);
  const { busy, error, run, clear } = action;
  useEffect(() => clear(), [handle, renaming, clear]);
  const tiles = useTilesOf(list);
  return (
    <li className="list-card" data-list={list.name}>
      <header className="list-card-head">
        {renaming !== null ? (
          <Rename list={list} name={renaming} onName={setRenaming} action={action} />
        ) : (
          <>
            <div className="list-card-title">
              <h2 className="list-name">{list.name}</h2>
              {list.members.length === 0 && <p className="list-meta">{t('Nobody on it yet')}</p>}
              {tiles.length > 0 && <p className="list-meta">{t('Sees {widgets}', { widgets: joinAnd(tiles) })}</p>}
            </div>
            <div className="list-card-actions">
              <button type="button" className="icon-button" aria-label={t('Rename {name}', { name: list.name })} title={t('Rename')} onClick={() => setRenaming(list.name)}>
                <PencilIcon size={14} />
              </button>
              <button type="button" className="icon-button" aria-label={t('Delete {name}', { name: list.name })} title={t('Delete')} onClick={() => setConfirmDelete(true)}>
                <TrashIcon size={14} />
              </button>
            </div>
          </>
        )}
      </header>

      {confirmDelete && (
        <div className="confirm" role="group" aria-label={t('Delete {name}', { name: list.name })}>
          <p>
            {tiles.length > 0
              ? t('Delete “{name}”? Everyone on it stops seeing what you share with it.', { name: list.name })
              : t('Delete “{name}”? Nothing is shared with it.', { name: list.name })}
          </p>
          <div className="confirm-actions">
            <button type="button" className="button button-danger" disabled={busy !== null} onClick={() => void run(() => deleteList(list.id), 'delete')}>
              {busy === 'delete' && <SpinnerIcon size={13} />}
              {t('Delete list')}
            </button>
            <button type="button" className="button" onClick={() => setConfirmDelete(false)}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}

      {list.members.length > 0 && <Members list={list} action={action} />}
      <form
        className="inline-form inline-form-small"
        onSubmit={(event) => {
          event.preventDefault();
          if (!handle.trim()) return;
          void run(() => addMember(list.id, handle), 'add').then((ok) => ok && setHandle(''));
        }}
      >
        <input
          className="input"
          aria-label={t('Add someone to {list} by handle', { list: list.name })}
          placeholder={t('Add someone by handle')}
          autoCapitalize="none"
          spellCheck={false}
          maxLength={PERSON_ADDRESS_MAX}
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
        />
        <button type="submit" className="button" disabled={busy !== null || !handle.trim()}>
          {busy === 'add' ? <SpinnerIcon size={13} /> : <PlusIcon size={13} />}
          {t('Add')}
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** Its new name in place of the old one; null: the person is done with that. */
function Rename({ list, name, onName, action: { busy, run } }: { list: OwnedList; name: string; onName: (name: string | null) => void; action: Action }) {
  return (
    <form
      className="list-rename"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => renameList(list.id, name.trim()), 'rename').then((ok) => ok && onName(null));
      }}
    >
      <input
        className="input"
        aria-label={t('New name for {name}', { name: list.name })}
        maxLength={40}
        value={name}
        autoFocus
        onChange={(e) => onName(e.target.value)}
        // Escape ends the renaming only, not the settings window it is in.
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          onName(null);
        }}
      />
      <button type="submit" className="button button-small" disabled={busy !== null || !name.trim()}>
        {t('Save')}
      </button>
      <button type="button" className="button button-small" onClick={() => onName(null)}>
        {t('Cancel')}
      </button>
    </form>
  );
}

function Members({ list, action: { busy, run } }: { list: OwnedList; action: Action }) {
  return (
    <ul className="members">
      {list.members.map((member) => (
        <li key={member.handle} className="member">
          <span className="avatar avatar-sm" aria-hidden="true">
            {initials(member.name)}
          </span>
          <span className="member-names" title={`@${member.handle}`}>
            <span className="member-name">{member.name}</span>
            {list.members.some((other) => other !== member && other.name === member.name) && <span className="member-handle">@{member.handle}</span>}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label={t('Remove {person} from {list}', { person: member.name, list: list.name })}
            title={t('Remove from the list')}
            disabled={busy !== null}
            onClick={() => void run(() => removeMember(list.id, member.handle), `remove:${member.handle}`)}
          >
            {busy === `remove:${member.handle}` ? <SpinnerIcon size={12} /> : <CloseIcon size={12} />}
          </button>
        </li>
      ))}
    </ul>
  );
}
