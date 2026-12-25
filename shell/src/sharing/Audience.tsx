// Who sees a tile, as rows to choose from: people one by one, each with what they may do, and the person's lists with
// everyone on this server. A tile's Share dialog and a folder's have the same.

import { CloseIcon } from '../components/icons.tsx';
import { initials } from '../components/people.ts';
import { t } from '../i18n/index.ts';
import type { Audience, OwnedList, ShareAccess } from '../server/index.ts';

/** To look, or to change what is in it too, for one part of the audience. */
export function AccessSelect({ value, label, disabled, onChange }: { value: ShareAccess; label: string; disabled: boolean; onChange: (access: ShareAccess) => void }) {
  return (
    <select
      className="input share-access"
      aria-label={label}
      value={value}
      disabled={disabled}
      data-access={value}
      onChange={(event) => onChange(event.target.value === 'edit' ? 'edit' : 'view')}
    >
      <option value="view">{t('Can look')}</option>
      <option value="edit">{t('Can tick and add')}</option>
    </select>
  );
}

/** The people it is shared with by name, each with what they may do and a way to stop. */
export function PersonRows({
  persons,
  disabled,
  onAccess,
  onStop,
}: {
  persons: NonNullable<Audience['persons']>;
  disabled: boolean;
  onAccess: (handle: string, access: ShareAccess) => void;
  onStop: (handle: string) => void;
}) {
  if (persons.length === 0) return null;
  return (
    <ul className="share-options share-persons" aria-label={t('Shared with')}>
      {persons.map((person) => (
        <li key={person.handle} className="share-row share-person-row" data-handle={person.handle}>
          <span className="avatar avatar-sm" aria-hidden="true">
            {initials(person.name)}
          </span>
          <span className="member-names" title={`@${person.handle}`}>
            <span className="member-name">{person.name}</span>
            {/* Two people may have chosen the same name. */}
            {persons.some((other) => other !== person && other.name === person.name) && <span className="member-handle">@{person.handle}</span>}
          </span>
          <AccessSelect value={person.access} label={t('What {name} may do', { name: person.name })} disabled={disabled} onChange={(access) => onAccess(person.handle, access)} />
          <button
            type="button"
            className="icon-button"
            aria-label={t('Stop sharing with {name}', { name: person.name })}
            title={t('Stop sharing')}
            disabled={disabled}
            onClick={() => onStop(person.handle)}
          >
            <CloseIcon size={13} />
          </button>
        </li>
      ))}
    </ul>
  );
}

interface ListsProps {
  /** The person's lists; null while they are not here yet. */
  lists: readonly OwnedList[] | null;
  chosen: { id: string; access: ShareAccess }[];
  /** What everyone on this server may do. */
  instance: false | ShareAccess;
  disabled: boolean;
  onLists: (chosen: { id: string; access: ShareAccess }[]) => void;
  onInstance: (instance: false | ShareAccess) => void;
}

/** The person's lists and everyone on this server, each to tick, with what they may do. */
export function ListRows({ lists, chosen, instance, disabled, onLists, onInstance }: ListsProps) {
  if (lists === null) return <p className="share-hint">{t('Loading your lists…')}</p>;
  return (
    <ul className="share-options">
      {lists.map((list) => {
        const access = chosen.find((one) => one.id === list.id)?.access ?? null;
        return (
          <li key={list.id} className="share-row" data-list={list.name}>
            <label className="share-option">
              <input
                type="checkbox"
                checked={access !== null}
                disabled={disabled}
                onChange={() => onLists(access !== null ? chosen.filter((one) => one.id !== list.id) : [...chosen, { id: list.id, access: 'view' }])}
              />
              <span className="share-option-text">
                <span className="share-option-name">{list.name}</span>
                {list.members.length === 0 && <span className="share-option-meta">{t('Nobody on it yet')}</span>}
              </span>
            </label>
            {access !== null && (
              <AccessSelect
                value={access}
                label={t('What {list} may do', { list: list.name })}
                disabled={disabled}
                onChange={(next) => onLists(chosen.map((one) => (one.id === list.id ? { id: one.id, access: next } : one)))}
              />
            )}
          </li>
        );
      })}
      <li className="share-row">
        <label className="share-option">
          <input type="checkbox" checked={instance !== false} disabled={disabled} onChange={() => onInstance(instance === false ? 'view' : false)} />
          <span className="share-option-text">
            <span className="share-option-name">{t('Everyone on this server')}</span>
          </span>
        </label>
        {instance !== false && <AccessSelect value={instance} label={t('What everyone on this server may do')} disabled={disabled} onChange={onInstance} />}
      </li>
    </ul>
  );
}
