// Sharing with one person: the field for a name or a handle with what they may do beside it, and the
// people a tile is shared with as rows. A tile's Share dialog and a folder's have the same two; showing
// notes (notes/ShowDialog.tsx) has the field alone, where people can only look.
//
// The field suggests only people the owner knows already: whom they share a tile with, and who is on
// one of their lists. The page asks the hub about nobody else while the person types, so it cannot
// tell who has an account here; anyone else is named by their exact handle, and one that nobody has
// is answered as on the lists page.

import { useId, useState, type RefObject } from 'react';
import { parsePersonAddress, personAddress, PERSON_ADDRESS_MAX, type AccountUser, type Audience, type ShareAccess } from '../shared/index.ts';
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
  for (const list of state.lists?.owned ?? []) for (const member of list.members) all.set(member.handle, { handle: member.handle, name: member.name });
  for (const audience of Object.values(state.shares?.widgets ?? {})) for (const person of audience.persons ?? []) all.set(person.handle, { handle: person.handle, name: person.name });
  return [...all.values()].sort((a, b) => a.name.localeCompare(b.name) || a.handle.localeCompare(b.handle));
}

/** The handle in what was typed; a full address with this server's name is that person's handle, and any other stays whole. */
function handleOf(text: string, serverName: string | null): string {
  const person = parsePersonAddress(text, serverName ?? '');
  return person ? personAddress(person.handle, person.server) : text.trim().replace(/^@/, '').toLowerCase();
}

/** Who is meant by what was typed: a handle, or a name to pick from, or nobody that a handle could be. */
type Meant = { handle: string } | { pick: AccountUser[] } | null;

/**
 * Only a handle says who is meant. Everyone chooses their own name, also one that is somebody else's
 * handle, so a name decides nothing: the user picks the person, whose handle then stands in the field.
 * It asks from what the page knows alone, so it does not tell whether a stranger has that handle.
 */
function whoIsMeant(text: string, known: readonly AccountUser[], serverName: string | null): Meant {
  const wanted = text.trim().toLowerCase();
  const handle = handleOf(text, serverName);
  if (!wanted.startsWith('@')) {
    const named = known.filter((person) => person.handle !== handle && person.name.trim().toLowerCase() === wanted);
    // Whoever has it as their handle stands first.
    if (named.length > 0) return { pick: [...known.filter((person) => person.handle === handle), ...named] };
  }
  return handle === '' || /\s/.test(handle) ? null : { handle };
}

function matching(text: string, known: readonly AccountUser[], serverName: string | null): AccountUser[] {
  const wanted = handleOf(text, serverName);
  if (known.some((person) => person.handle === wanted)) return [];
  return known.filter((person) => wanted === '' || person.handle.includes(wanted) || person.name.toLowerCase().includes(wanted)).slice(0, SUGGESTED);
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
  /** Everyone the user knows, so that a name typed in full asks which person is meant. */
  known: readonly AccountUser[];
  /** This server's name, so that a full address is read as the handle it is here. */
  serverName: string | null;
  disabled: boolean;
  /** Shares with them, or goes on with them where they can only look; it rejects with the hub's error. */
  onShare: (handle: string, access: ShareAccess) => Promise<void>;
  /** The same for somebody on another server, by their full address, where that is possible: they can only look. */
  onShareFar?: (address: string) => Promise<void>;
  /** The button's word. */
  action: string;
  /** Left out: what they may do is chosen here as well. `view`: they can only look, and nothing is asked. */
  only?: 'view';
  field: RefObject<HTMLInputElement | null>;
}

/** A name or handle, what they may do, and the button that shares: the first thing in the dialog. */
export function PersonField({ suggest, known, serverName, disabled, onShare, onShareFar, action, only, field }: PersonFieldProps) {
  const id = useId();
  const [text, setText] = useState('');
  const [access, setAccess] = useState<ShareAccess>('view');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Asked which person is meant: they stay to pick from until something else is typed.
  const [asked, setAsked] = useState<AccountUser[]>([]);
  const suggestions = asked.length > 0 ? asked : matching(text, suggest, serverName);
  const far = onShareFar !== undefined && Boolean(parsePersonAddress(text, serverName ?? '')?.server);
  const type = (next: string) => {
    setText(next);
    setFailed(null);
    setAsked([]);
  };
  const share = async () => {
    const meant = whoIsMeant(text, known, serverName);
    if (meant === null || 'pick' in meant) {
      setAsked(meant?.pick ?? []);
      setFailed(meant === null ? unknownSentence() : t('Everyone chooses their own name. Pick the person below, or type their handle with @ in front.'));
      field.current?.focus();
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await (far ? onShareFar(meant.handle) : onShare(meant.handle, access));
      type('');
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
        maxLength={PERSON_ADDRESS_MAX}
        value={text}
        disabled={disabled}
        aria-invalid={failed !== null || undefined}
        aria-describedby={failed ? `${id}-why` : undefined}
        onChange={(event) => type(event.target.value)}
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
              key={person.handle}
              type="button"
              className="share-suggestion"
              data-handle={person.handle}
              onClick={() => {
                // Nothing is left to choose about somebody who can only look.
                if (only) return void onShare(person.handle, 'view');
                type(`@${person.handle}`);
                // The next thing to choose is what they may do.
                document.getElementById(`${id}-view`)?.focus();
              }}
            >
              <span className="avatar avatar-sm" aria-hidden="true">
                {initials(person.name)}
              </span>
              <span className="share-suggestion-name">{person.name}</span>
              <span className="share-suggestion-handle">@{person.handle}</span>
            </button>
          ))}
        </div>
      )}
      {far && <p className="share-hint">{t('That is somebody on another server. They can only look, and you see everything once more before it is shared.')}</p>}
      <div className="share-person-do">
        {!only && (
          <div className="segmented" role="radiogroup" aria-label={t('What they may do')}>
            <label>
              <input type="radio" id={`${id}-view`} name={`${id}-access`} checked={far || access === 'view'} disabled={disabled} onChange={() => setAccess('view')} />
              <span>{t('Can look')}</span>
            </label>
            <label>
              <input type="radio" name={`${id}-access`} checked={!far && access === 'edit'} disabled={disabled || far} onChange={() => setAccess('edit')} />
              <span>{t('Can tick and add')}</span>
            </label>
          </div>
        )}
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
