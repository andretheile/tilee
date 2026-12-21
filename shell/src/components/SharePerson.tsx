// Sharing with one person: the field for a name or a handle with what they may do beside it, and the
// people a tile is shared with as rows. A tile's Share dialog and a folder's have the same two.
//
// The field suggests only people the owner knows already: whom they share a tile with, and who is on
// one of their lists. The page asks the hub about nobody else while the person types, so it cannot
// tell who has an account here; anyone else is named by their exact handle, and one that nobody has
// is answered as on the lists page.

import { useId, useState, type RefObject } from 'react';
import type { AccountUser, Audience, ShareAccess } from '@tilee/hub/shared';
import { errorSentence, HubError, type ClientState } from '../client.ts';
import { t } from '../i18n/index.ts';
import { CloseIcon, SpinnerIcon } from './icons.tsx';
import { initials } from './people.ts';

/** How many people the field suggests at once; typing narrows them. */
const SUGGESTED = 5;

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

/** The people the user shares a tile with by name or has on a list, each once, by name. */
export function knownPeople(state: ClientState): AccountUser[] {
  const all = new Map<string, AccountUser>();
  for (const list of state.lists?.owned ?? []) for (const member of list.members) all.set(member.id, { id: member.id, name: member.name });
  for (const audience of Object.values(state.shares?.widgets ?? {})) for (const person of audience.persons ?? []) all.set(person.id, { id: person.id, name: person.name });
  return [...all.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const handleOf = (text: string) => text.trim().replace(/^@/, '').toLowerCase();

/** Who is meant: the handle typed, or the one known person of exactly this name; null for words no handle can be. */
function whoIsMeant(text: string, known: readonly AccountUser[]): string | null {
  const wanted = text.trim().toLowerCase();
  const named = known.filter((person) => person.name.toLowerCase() === wanted);
  if (named.length === 1) return named[0]!.id;
  const handle = handleOf(text);
  return handle === '' || /\s/.test(handle) ? null : handle;
}

function matching(text: string, known: readonly AccountUser[]): AccountUser[] {
  const wanted = handleOf(text);
  if (known.some((person) => person.id === wanted)) return [];
  return known.filter((person) => wanted === '' || person.id.includes(wanted) || person.name.toLowerCase().includes(wanted)).slice(0, SUGGESTED);
}

/** What the hub answered about a person, in the words of this field. */
function whyNot(error: unknown): string {
  if (error instanceof HubError && error.code === 'unknown_user') return unknownSentence();
  return errorSentence(error);
}

export function unknownSentence(): string {
  return t('Nobody here has that handle. Ask them for it: it starts with @.');
}

interface PersonFieldProps {
  /** Whom to suggest: people the user knows and does not share this with yet. */
  suggest: readonly AccountUser[];
  /** Everyone the user knows, so that a name typed in full is understood. */
  known: readonly AccountUser[];
  disabled: boolean;
  /** Shares with them; it rejects with the hub's error. */
  onShare: (handle: string, access: ShareAccess) => Promise<void>;
  /** The button's word. */
  action: string;
  field: RefObject<HTMLInputElement | null>;
}

/** A name or handle, what they may do, and the button that shares: the first thing in the dialog. */
export function PersonField({ suggest, known, disabled, onShare, action, field }: PersonFieldProps) {
  const id = useId();
  const [text, setText] = useState('');
  const [access, setAccess] = useState<ShareAccess>('view');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const suggestions = matching(text, suggest);
  const share = async () => {
    const who = whoIsMeant(text, known);
    if (who === null) {
      setFailed(unknownSentence());
      field.current?.focus();
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await onShare(who, access);
      setText('');
      setAccess('view');
    } catch (error) {
      setFailed(whyNot(error));
    } finally {
      setBusy(false);
      field.current?.focus();
    }
  };
  return (
    <form
      className="share-person"
      data-testid="share-person"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() !== '' && !busy && !disabled) void share();
      }}
    >
      <label className="share-person-label" htmlFor={`${id}-who`}>
        {t('Name or handle')}
      </label>
      <input
        ref={field}
        id={`${id}-who`}
        className="input"
        placeholder={t('@handle')}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={80}
        value={text}
        disabled={disabled}
        aria-invalid={failed !== null || undefined}
        aria-describedby={failed ? `${id}-why` : undefined}
        onChange={(event) => {
          setText(event.target.value);
          setFailed(null);
        }}
      />
      {failed && (
        <p className="form-error" role="alert" id={`${id}-why`}>
          {failed}
        </p>
      )}
      {suggestions.length > 0 && !disabled && (
        <div className="share-suggestions" role="group" aria-label={t('People you know here')}>
          {suggestions.map((person) => (
            <button
              key={person.id}
              type="button"
              className="share-suggestion"
              data-handle={person.id}
              onClick={() => {
                setText(`@${person.id}`);
                setFailed(null);
                // The next thing to choose is what they may do.
                document.getElementById(`${id}-view`)?.focus();
              }}
            >
              <span className="avatar avatar-sm" aria-hidden="true">
                {initials(person.name)}
              </span>
              <span className="share-suggestion-name">{person.name}</span>
              <span className="share-suggestion-handle">@{person.id}</span>
            </button>
          ))}
        </div>
      )}
      <div className="share-person-do">
        <div className="segmented" role="radiogroup" aria-label={t('What they may do')}>
          <label>
            <input type="radio" id={`${id}-view`} name={`${id}-access`} checked={access === 'view'} disabled={disabled} onChange={() => setAccess('view')} />
            <span>{t('Can look')}</span>
          </label>
          <label>
            <input type="radio" name={`${id}-access`} checked={access === 'edit'} disabled={disabled} onChange={() => setAccess('edit')} />
            <span>{t('Can tick and add')}</span>
          </label>
        </div>
        {/* Not switched off while it works: the focus stays, and a second press does nothing (onSubmit). */}
        <button type="submit" className="button button-primary" disabled={disabled || text.trim() === ''} aria-busy={busy || undefined}>
          {busy && <SpinnerIcon size={13} />}
          {action}
        </button>
      </div>
    </form>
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
        <li key={person.id} className="share-row share-person-row" data-handle={person.id}>
          <span className="avatar avatar-sm" aria-hidden="true">
            {initials(person.name)}
          </span>
          <span className="member-names">
            <span className="member-name">{person.name}</span>
            <span className="member-handle">@{person.id}</span>
          </span>
          <AccessSelect value={person.access} label={t('What {name} may do', { name: person.name })} disabled={disabled} onChange={(access) => onAccess(person.id, access)} />
          <button
            type="button"
            className="icon-button"
            aria-label={t('Stop sharing with {name}', { name: person.name })}
            title={t('Stop sharing')}
            disabled={disabled}
            onClick={() => onStop(person.id)}
          >
            <CloseIcon size={13} />
          </button>
        </li>
      ))}
    </ul>
  );
}
