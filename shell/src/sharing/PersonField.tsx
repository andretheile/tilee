// The field for a person by their name or handle, with what they may do beside it. A tile's Share dialog and a folder's
// have it; showing notes has it too, where people can only look.
//
// The field suggests only people the owner knows already: whom they share a tile with, and who is on
// one of their lists. The page asks the hub about nobody else while the person types, so it cannot
// tell who has an account here; anyone else is named by their exact handle, and one that nobody has
// is answered as on the lists page.

import { useId, useState, type RefObject } from 'react';
import { SpinnerIcon } from '../components/icons.tsx';
import { initials } from '../components/people.ts';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import type { ShareAccess } from '../server/index.ts';
import { parsePersonAddress, personAddress, PERSON_ADDRESS_MAX, type AccountUser } from '../shared/index.ts';

/** How many people the field suggests at once; typing narrows them. */
const SUGGESTED = 5;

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
        <Suggestions
          people={suggestions}
          onPick={(handle) => {
            // Nothing is left to choose about somebody who can only look.
            if (only) return void onShare(handle, 'view');
            type(`@${handle}`);
            // The next thing to choose is what they may do.
            document.getElementById(`${id}-view`)?.focus();
          }}
        />
      )}
      {far && <p className="share-hint">{t('That is somebody on another server. They can only look, and you see everything once more before it is shared.')}</p>}
      <div className="share-person-do">
        {!only && <AccessChoice id={id} access={far ? 'view' : access} onlyLook={far} disabled={disabled} onChange={setAccess} />}
        {/* Not switched off while it works: the focus stays, and a second press does nothing (onSubmit). */}
        <button type="submit" className="button button-primary" disabled={disabled || text.trim() === ''} aria-busy={busy || undefined}>
          {busy && <SpinnerIcon size={13} />}
          {action}
        </button>
      </div>
    </form>
  );
}

/** `onlyLook`: more is not possible for whoever is named. The first choice is found by `id`. */
function AccessChoice({ id, access, onlyLook, disabled, onChange }: { id: string; access: ShareAccess; onlyLook: boolean; disabled: boolean; onChange: (access: ShareAccess) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={t('What they may do')}>
      <label>
        <input type="radio" id={`${id}-view`} name={`${id}-access`} checked={access === 'view'} disabled={disabled} onChange={() => onChange('view')} />
        <span>{t('Can look')}</span>
      </label>
      <label>
        <input type="radio" name={`${id}-access`} checked={access === 'edit'} disabled={disabled || onlyLook} onChange={() => onChange('edit')} />
        <span>{t('Can tick and add')}</span>
      </label>
    </div>
  );
}

function Suggestions({ people, onPick }: { people: readonly AccountUser[]; onPick: (handle: string) => void }) {
  return (
    <div className="share-suggestions" role="group" aria-label={t('People you know here')}>
      {people.map((person) => (
        <button key={person.handle} type="button" className="share-suggestion" data-handle={person.handle} onClick={() => onPick(person.handle)}>
          <span className="avatar avatar-sm" aria-hidden="true">
            {initials(person.name)}
          </span>
          <span className="share-suggestion-name">{person.name}</span>
          <span className="share-suggestion-handle">@{person.handle}</span>
        </button>
      ))}
    </div>
  );
}
