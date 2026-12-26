// Settings, "Passkeys": add one with the password, name it, remove it after asking.

import { useState } from 'react';
import { startRegistration, type PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import { Field } from '../../components/Hint.tsx';
import { CheckIcon, CloseIcon, PencilIcon, PlusIcon, SpinnerIcon, TrashIcon, WarningIcon } from '../../components/icons.tsx';
import { useUnsaved } from '../../components/settings-foot.tsx';
import { LoadingRows } from '../../components/Skeleton.tsx';
import { errorSentence } from '../../error-sentence.ts';
import { formatDate, t, tx } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import { ask, askOnce, kept, useLoaded, type PasskeyInfo } from '../../server/index.ts';
import { checkPasskeyName, PASSKEY_NAME_MAX } from '../../shared/index.ts';
import { passkeyErrorText, passkeyProblemText, passkeysSupported } from '../passkeys.ts';
import { confirmationFor, usePasswordAgain } from '../password-again.tsx';

const passkeys = kept('GET /api/passkeys');

async function remove(id: string): Promise<void> {
  await ask('DELETE /api/passkeys/{id}', { id });
  passkeys.change((list) => ({ ...list, passkeys: list.passkeys.filter((passkey) => passkey.id !== id) }));
  void passkeys.load();
}

/** A name to start from for a new passkey: the kind of device, as the browser says it. */
function suggestedName(): string {
  const agent = navigator.userAgent;
  const system = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android' : /Mac OS X|Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : ''; // i18n-ignore
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : ''; // i18n-ignore
  if (system && browser) return t('{browser} on {system}', { browser, system });
  return system || browser || t('My passkey');
}

/** Settings, "Passkeys". */
export function PasskeysSettings() {
  const { value: list, error } = useLoaded(passkeys);
  if (!list) return error ? <p className="share-hint settings-body">{passkeyErrorText(error)}</p> : <LoadingRows />;
  const supported = passkeysSupported();
  const full = list.passkeys.length >= list.max;
  return (
    <div className="settings-body passkeys-settings" data-testid="passkeys-settings">
      {!supported && <p className="field-hint">{t("This browser can't make passkeys. You can still remove the ones you have.")}</p>}
      {list.passkeys.length > 0 && (
        <ul className="passkey-list" aria-label={t('Your passkeys')}>
          {list.passkeys.map((passkey) => (
            <PasskeyRow key={passkey.id} passkey={passkey} address={list.address} />
          ))}
        </ul>
      )}
      {supported && (full ? <p className="field-hint">{t('A board has at most 10 passkeys. Remove one to add another.')}</p> : <AddPasskey />)}
    </div>
  );
}

function PasskeyRow({ passkey, address }: { passkey: PasskeyInfo; address: string }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(passkey.name);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = passkeyProblemText(passkey, address);
  const act = async (step: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
      setRenaming(false);
      setConfirming(false);
    } catch (failure) {
      setError(passkeyErrorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="passkey-item" data-testid="passkey" data-fits={passkey.fits ? '' : undefined}>
      {renaming ? (
        <form
          className="passkey-rename"
          onSubmit={(event) => {
            event.preventDefault();
            const checked = checkPasskeyName(name);
            if (!checked.ok) return setError(t('A name has 1 to {max} characters, and no invisible ones.', { max: PASSKEY_NAME_MAX }));
            void act(async () => {
              await ask('PATCH /api/passkeys/{id}', { id: passkey.id, body: { name: checked.name } });
              void passkeys.load();
            });
          }}
        >
          <input className="input" aria-label={t('Name of the passkey')} maxLength={PASSKEY_NAME_MAX * 2} value={name} autoFocus onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="icon-button" aria-label={t('Save the name')} disabled={busy}>
            {busy ? <SpinnerIcon size={14} /> : <CheckIcon size={14} />}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('Cancel')}
            onClick={() => {
              setRenaming(false);
              setName(passkey.name);
              setError(null);
            }}
          >
            <CloseIcon size={14} />
          </button>
        </form>
      ) : (
        <div className="passkey-head">
          <span className="passkey-name">{passkey.name}</span>
          <span className="passkey-actions">
            <button type="button" className="icon-button" aria-label={t('Rename {name}', { name: passkey.name })} onClick={() => setRenaming(true)}>
              <PencilIcon size={14} />
            </button>
            <button type="button" className="icon-button" aria-label={t('Remove {name}', { name: passkey.name })} onClick={() => setConfirming(true)}>
              <TrashIcon size={14} />
            </button>
          </span>
        </div>
      )}
      <p className="passkey-meta">
        <span title={t('Added {date}', { date: formatDate(passkey.createdAt, { dateStyle: 'medium' }) })}>
          {passkey.lastUsedAt ? t('Last used {date}', { date: formatDate(passkey.lastUsedAt, { dateStyle: 'medium' }) }) : t('Not used yet')}
        </span>
        {passkey.synced && <span>{t('Synced to your other devices')}</span>}
      </p>
      {problem && (
        <p className="passkey-problem">
          <WarningIcon size={14} />
          {problem}
        </p>
      )}
      {confirming && (
        <div className="passkey-confirm" role="group" aria-label={t('Remove {name}', { name: passkey.name })}>
          <p>{tx('Remove the passkey {name}? It no longer signs you in. Your password stays.', { name: <strong>{passkey.name}</strong> })}</p>
          <div className="passkey-confirm-buttons">
            <button type="button" className="button" onClick={() => setConfirming(false)} disabled={busy}>
              {t('Keep it')}
            </button>
            <button type="button" className="button button-danger" onClick={() => void act(() => remove(passkey.id))} disabled={busy} aria-busy={busy}>
              {busy && <SpinnerIcon size={14} />}
              {t('Remove')}
            </button>
          </div>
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

/** A name, the password again (or, without one, a confirmation through a sign-in), then the device. */
function AddPasskey() {
  // Back from confirming: the form again, with the name typed before.
  const [back] = useState(() => confirmationFor<{ name: string }>('passkeys')?.remember ?? null);
  const [open, setOpen] = useState(back !== null);
  const [name, setName] = useState(() => back?.name ?? suggestedName());
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const asked = usePasswordAgain('passkeys', () => ({ name }));
  useUnsaved(!busy && open && (password !== '' || name !== suggestedName()));
  if (!open) {
    return (
      <div className="passkey-add">
        {added && (
          <p className="field-hint" role="status">
            {t('Added: {name}. It signs you in on this board from now on.', { name: added })}
          </p>
        )}
        <button type="button" className="button" onClick={() => setOpen(true)}>
          <PlusIcon size={14} />
          {t('Add a passkey')}
        </button>
      </div>
    );
  }
  return (
    <form
      className="passkey-add-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const checked = checkPasskeyName(name);
        if (!checked.ok) return setError(t('A name has 1 to {max} characters, and no invisible ones.', { max: PASSKEY_NAME_MAX }));
        if (!asked.ready(password)) return setError(asked.without ? errorSentence(new HubError('confirmation_required', 'confirmation_required', 401)) : t('Enter your password: adding a passkey asks for it every time.'));
        setBusy(true);
        setError(null);
        void (async () => {
          try {
            let options;
            try {
              ({ options } = await askOnce('POST /api/passkeys/registration', { body: { password } }));
            } catch (failure) {
              asked.refused(failure);
              throw failure;
            }
            asked.done();
            const response = await startRegistration({ optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON });
            const { passkey } = await askOnce('POST /api/passkeys', { body: { name: checked.name, response } });
            void passkeys.load();
            setAdded(passkey.name);
            setOpen(false);
            setPassword('');
            setName(suggestedName());
          } catch (failure) {
            setError(passkeyErrorText(failure));
          } finally {
            setBusy(false);
          }
        })();
      }}
    >
      <h3 className="settings-heading">{t('Add a passkey')}</h3>
      <Field label={t('Name of the passkey')} hint={t('So that you know it again, such as the device it is on.')}>
        {(id) => <input id={id} className="input" name="passkey-name" maxLength={PASSKEY_NAME_MAX * 2} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      {asked.without ? (
        asked.field
      ) : (
        <label className="field">
          <span className="field-label">{t('Your password')}</span>
          <input className="input" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="passkey-confirm-buttons">
        <button
          type="button"
          className="button"
          onClick={() => {
            setOpen(false);
            setError(null);
            setPassword('');
          }}
          disabled={busy}
        >
          {t('Cancel')}
        </button>
        <button type="submit" className="button button-primary" disabled={busy} aria-busy={busy}>
          {busy && <SpinnerIcon size={14} />}
          {t('Add')}
        </button>
      </div>
    </form>
  );
}
