// The rows of the keys in the settings, for the workspace's and for each connector's alike: a key that a tile wants with its
// field, one that is stored, and the form for one more. No field is ever filled with a stored value.

import { useId, useState } from 'react';
import { useAction } from '../action.ts';
import { WithHint } from '../components/Hint.tsx';
import { CheckIcon, KeyIcon, PlusIcon, SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { useUnsaved } from '../components/settings-foot.tsx';
import { waitingWord } from '../components/Waking.tsx';
import { fullTime } from '../hooks.ts';
import { secretNameText } from '../i18n/errors.ts';
import { t } from '../i18n/index.ts';
import type { Secrets } from '../server/index.ts';
import { joinAnd, useTitleOf } from '../tile/index.ts';
import { useWaking } from '../workspace/index.ts';
import type { KeyPlace } from './key-place.ts';

type Wanted = Secrets['wanted'][number];
type Stored = Secrets['secrets'][number];

/** A field for one value, with its button and what came of it. A tile's set-up card and the chat use it too. */
export function ValueForm({
  name,
  place,
  noteId,
  action,
  onDone,
  autoFocus = false,
}: {
  name: string;
  place: KeyPlace;
  /** The line that says where the value goes, where one stands beside the field. */
  noteId?: string;
  action: 'Set' | 'Replace';
  onDone?: () => void;
  autoFocus?: boolean;
}) {
  const [value, setValue] = useState('');
  const [stored, setStored] = useState(false);
  const { busy, error, clear, run } = useAction(place.setError);
  const waking = useWaking();
  const sending = busy !== null;
  useUnsaved(!sending && value !== '');
  const send = async () => {
    setStored(false);
    await place.set(name, value);
    setValue('');
    setStored(true);
    onDone?.();
  };
  return (
    <>
      <form
        className="secret-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) void run(send);
        }}
      >
        <input
          className="input"
          type="password"
          aria-label={t('Value of {name}', { name })}
          aria-describedby={noteId}
          placeholder={t('Paste the value')}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus={autoFocus}
          value={value}
          disabled={sending}
          onChange={(event) => {
            setValue(event.target.value);
            clear();
          }}
        />
        <button type="submit" className="button" disabled={sending || !value.trim()} data-waiting={sending && waking ? '' : undefined}>
          {sending ? <SpinnerIcon size={12} /> : <KeyIcon size={12} />}
          {sending && waking ? waitingWord() : sending ? t('Sending') : action === 'Set' ? t('Set') : t('Replace')}
        </button>
      </form>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : (
        stored && (
          <p className="secret-status" role="status">
            <CheckIcon size={12} /> {place.connector === null ? t('Stored.') : t('Stored at your connector “{name}”.', { name: place.connector })}
          </p>
        )
      )}
    </>
  );
}

/** A key that tiles want and that is not stored yet. */
export function WantedKey({ name, widgets, place, ready }: Wanted & { place: KeyPlace; ready: boolean }) {
  const titleOf = useTitleOf();
  return (
    <li className="secret-row" data-name={name} data-state="wanted">
      <div className="secret-head">
        <code className="secret-name">{name}</code>
        <span className="secret-meta">{t('Needed by {widgets}', { widgets: joinAnd(widgets.map(titleOf)) })}</span>
      </div>
      {ready && <ValueForm name={name} place={place} action="Set" />}
    </li>
  );
}

/** A stored key: when it was set, which tiles use it, a new value in its place, and deleting it. */
export function StoredKey({ name, updatedAt, usedBy, place, ready }: Stored & { place: KeyPlace; ready: boolean }) {
  const [mode, setMode] = useState<'idle' | 'replace' | 'delete'>('idle');
  const { busy, error, run } = useAction(place.removeError);
  const waking = useWaking();
  const titleOf = useTitleOf();
  const deleting = busy !== null;
  const remove = async () => {
    try {
      await place.remove(name);
    } catch (failure) {
      setMode('idle');
      throw failure;
    }
  };
  return (
    <li className="secret-row" data-name={name} data-state="set">
      <div className="secret-head">
        <code className="secret-name">{name}</code>
        <span className="secret-meta" title={t('Set {when}', { when: fullTime(updatedAt) })}>
          {usedBy.length === 0 ? t('Used by no tile') : t('Used by {widgets}', { widgets: joinAnd(usedBy.map(titleOf)) })}
        </span>
        {ready && mode === 'idle' && (
          <span className="secret-actions">
            <button type="button" className="button button-small" onClick={() => setMode('replace')}>
              {t('Replace')}
            </button>
            <button type="button" className="button button-small button-danger" aria-label={t('Delete {name}', { name })} onClick={() => setMode('delete')}>
              <TrashIcon size={12} />
            </button>
          </span>
        )}
      </div>
      {ready && mode === 'replace' && (
        <div className="secret-replace">
          <ValueForm name={name} place={place} action="Replace" autoFocus onDone={() => setMode('idle')} />
          <button type="button" className="button button-small" onClick={() => setMode('idle')}>
            {t('Keep the stored one')}
          </button>
        </div>
      )}
      {ready && mode === 'delete' && (
        <div className="secret-confirm" role="group" aria-label={t('Delete {name}?', { name })}>
          <p>{t('Delete {name}? Scripts that use it no longer get it.', { name })}</p>
          <button type="button" className="button button-small button-danger" disabled={deleting} data-waiting={deleting && waking ? '' : undefined} onClick={() => void run(remove)}>
            {deleting ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />} {deleting && waking ? waitingWord() : t('Delete')}
          </button>
          <button type="button" className="button button-small" disabled={deleting} onClick={() => setMode('idle')}>
            {t('Keep it')}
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

/** A key that no tile asks for yet: a name and a value, which stay typed when the form is closed. */
export function AddKey({ place, taken }: { place: KeyPlace; taken: ReadonlySet<string> }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(EMPTY);
  const [added, setAdded] = useState<string | null>(null);
  const words = place.connector === null ? t('Add key') : t('New key at your connector');
  if (open) {
    return (
      <AddKeyForm
        words={words}
        place={place}
        taken={taken}
        typed={typed}
        onType={setTyped}
        onAdded={() => {
          setAdded(typed.name);
          setTyped(EMPTY);
          setOpen(false);
        }}
        onCancel={() => setOpen(false)}
      />
    );
  }
  return (
    <div>
      <button type="button" className="button" onClick={() => setOpen(true)}>
        <PlusIcon size={13} /> {words}
      </button>
      {added !== null && (
        <p className="secret-status" role="status">
          <CheckIcon size={12} /> {place.connector === null ? t('{name} is stored.', { name: added }) : t('{name} is stored at your connector “{connector}”.', { name: added, connector: place.connector })}
        </p>
      )}
    </div>
  );
}

const EMPTY = { name: '', value: '' };

interface AddKeyFormProps {
  words: string;
  place: KeyPlace;
  /** The names in the lists above. */
  taken: ReadonlySet<string>;
  typed: typeof EMPTY;
  onType: (typed: typeof EMPTY) => void;
  onAdded: () => void;
  onCancel: () => void;
}

function AddKeyForm({ words, place, taken, typed: { name, value }, onType, onAdded, onCancel }: AddKeyFormProps) {
  const ids = { name: useId(), value: useId() };
  const { busy, error, clear, run } = useAction(place.setError);
  /** A name that cannot be stored from here. */
  const [refused, setRefused] = useState<string | null>(null);
  const waking = useWaking();
  const sending = busy !== null;
  useUnsaved(!sending && (name !== '' || value !== ''));
  const wrong = refused === null ? null : (secretNameText(refused) ?? t('{name} is in the list above: set or replace it there.', { name: refused }));
  const submit = () => {
    if (secretNameText(name) !== null || taken.has(name)) {
      clear();
      setRefused(name);
      return;
    }
    setRefused(null);
    void run(() => place.set(name, value).then(onAdded));
  };
  return (
    <section className="settings-section">
      <WithHint about={words} hint={t('A tile’s script gets a key only when the tile names it. Ask the builder to name it there.')}>
        <h3 className="settings-heading">{words}</h3>
      </WithHint>
      <form
        className="secret-add"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label className="field" htmlFor={ids.name}>
          <span className="field-label">{t('Name')}</span>
          <input
            id={ids.name}
            className="input secret-name-input"
            // i18n-ignore: an example of a name, which is the same in every language.
            placeholder="WEATHER_API_KEY"
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
            value={name}
            disabled={sending}
            onChange={(event) => onType({ name: event.target.value.toUpperCase().replace(/[\s-]/g, '_'), value })}
          />
        </label>
        <label className="field" htmlFor={ids.value}>
          <span className="field-label">{t('Value')}</span>
          <input
            id={ids.value}
            className="input"
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={value}
            disabled={sending}
            onChange={(event) => onType({ name, value: event.target.value })}
          />
        </label>
        <div className="secret-add-actions">
          <button type="button" className="button" disabled={sending} onClick={onCancel}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button button-primary" disabled={sending || !name || !value.trim()} data-waiting={sending && waking ? '' : undefined}>
            {sending ? <SpinnerIcon size={12} /> : <KeyIcon size={12} />}
            {sending && waking ? waitingWord() : sending ? t('Sending') : t('Add')}
          </button>
        </div>
      </form>
      {(wrong ?? error) && (
        <p className="form-error" role="alert">
          {wrong ?? error}
        </p>
      )}
    </section>
  );
}
