// The form that connects a mailbox: a provider's preset fills the server, the user name and the app password are sealed here
// for the runner that is connected now, and the password leaves the page's memory once it is sealed. It is never shown
// again: no field is ever filled with it.

import { useId, useState } from 'react';
import { useAction } from '../action.ts';
import { WithHint } from '../components/Hint.tsx';
import { MailIcon, SpinnerIcon } from '../components/icons.tsx';
import { useUnsaved } from '../components/settings-foot.tsx';
import { waitingWord } from '../components/Waking.tsx';
import { t } from '../i18n/index.ts';
import type { Told } from '../i18n/said.ts';
import type { MailboxHeld } from '../server/index.ts';
import { useWaking } from '../workspace/index.ts';
import { PROVIDERS, type Provider } from './mail-providers.ts';
import { connectMailbox, mailboxErrorText } from './mailbox.ts';

/**
 * A server's name as a mailbox takes it, checked before it is sent: a host name with a letter in its last
 * part, in lower case (no address, no wildcard, no port: the port is 993 with TLS).
 */
const MAIL_SERVER_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

interface FormProps {
  /** The mailbox that this one takes the place of; one whose sign-in the server refused is asked for anew. */
  held: MailboxHeld | null;
  onCancel: (() => void) | null;
  onDone: (said: Told | null) => void;
}

export function MailboxForm({ held, onCancel, onDone }: FormProps) {
  const id = useId();
  const [server, setServer] = useState(held?.server ?? PROVIDERS[0]!.server ?? '');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [wrongServer, setWrongServer] = useState(false);
  const { busy, error, clear, run } = useAction(mailboxErrorText);
  const waking = useWaking();
  const sending = busy !== null;
  const host = server.trim().toLowerCase();
  useUnsaved(!sending && (user !== '' || password !== ''));
  const submit = () => {
    const known = MAIL_SERVER_PATTERN.test(host);
    clear();
    setWrongServer(!known);
    if (!known || !user.trim() || !password.trim()) return;
    // The password leaves the page's state now; it lives on only until it is sealed.
    setPassword('');
    void run(async () => {
      const said = await connectMailbox(host, user, password);
      setUser('');
      onDone(said);
    });
  };
  const wrong = wrongServer ? t('The mail server is a host name, such as imap.example.org.') : error;
  return (
    <section className="settings-section" aria-labelledby={id}>
      <h3 className="settings-heading" id={id}>
        {held?.refused ? t('Enter the sign-in anew') : held ? t('Connect a mailbox in its place') : t('Connect your mailbox')}
      </h3>
      <form
        className="mailbox-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <SignInFields
          held={held}
          disabled={sending}
          onServer={setServer}
          user={user}
          onUser={setUser}
          password={password}
          onPassword={(typed) => {
            setPassword(typed);
            clear();
            setWrongServer(false);
          }}
        />
        <div className="secret-add-actions">
          {onCancel && (
            <button type="button" className="button" disabled={sending} onClick={onCancel}>
              {t('Cancel')}
            </button>
          )}
          <button type="submit" className="button button-primary" disabled={sending || !host || !user.trim() || !password.trim()} data-waiting={sending && waking ? '' : undefined}>
            {sending ? <SpinnerIcon size={12} /> : <MailIcon size={12} />}
            {sending && waking ? waitingWord() : sending ? t('Sending') : held ? t('Replace') : t('Connect')}
          </button>
        </div>
      </form>
      {wrong && (
        <p className="form-error" role="alert">
          {wrong}
        </p>
      )}
    </section>
  );
}

interface FieldsProps {
  held: MailboxHeld | null;
  disabled: boolean;
  onServer: (server: string) => void;
  user: string;
  onUser: (user: string) => void;
  password: string;
  onPassword: (password: string) => void;
}

/** The provider or a server, the user name and the app password. */
function SignInFields({ held, disabled, onServer, user, onUser, password, onPassword }: FieldsProps) {
  const ids = { provider: useId(), server: useId(), user: useId() };
  const [provider, setProvider] = useState<Provider>(() => PROVIDERS.find((one) => one.server === (held ? held.server : PROVIDERS[0]!.server)) ?? PROVIDERS.at(-1)!);
  const [typed, setTyped] = useState(provider.server === null ? (held?.server ?? '') : '');
  const choose = (id: string) => {
    const next = PROVIDERS.find((one) => one.id === id)!;
    setProvider(next);
    onServer(next.server ?? typed);
  };
  const plain = { autoComplete: 'off', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false, disabled } as const;
  return (
    <>
      <label className="field" htmlFor={ids.provider}>
        <span className="field-label">{t('Provider')}</span>
        <select id={ids.provider} className="input" value={provider.id} disabled={disabled} onChange={(event) => choose(event.target.value)}>
          {PROVIDERS.map((one) => (
            <option key={one.id} value={one.id}>
              {one.server === null ? t('Other: type the server') : one.label}
            </option>
          ))}
          <option value="outlook" disabled>
            {t('Outlook.com: not possible yet')}
          </option>
        </select>
      </label>
      {provider.server === null && (
        <label className="field" htmlFor={ids.server}>
          <span className="field-label">{t('Mail server (IMAP)')}</span>
          <input
            id={ids.server}
            className="input mailbox-mono"
            // i18n-ignore: an example of a server's name, which is the same in every language.
            placeholder="imap.example.org"
            maxLength={253}
            {...plain}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              onServer(event.target.value);
            }}
          />
        </label>
      )}
      {provider.first && <p className="field-hint mailbox-first">{provider.first()}</p>}
      <label className="field" htmlFor={ids.user}>
        <span className="field-label">{t('User name')}</span>
        <input id={ids.user} className="input" placeholder={t('Usually your mail address')} maxLength={320} {...plain} value={user} onChange={(event) => onUser(event.target.value)} />
      </label>
      <AppPassword provider={provider} disabled={disabled} value={password} onChange={onPassword} />
    </>
  );
}

function AppPassword({ provider, disabled, value, onChange }: { provider: Provider; disabled: boolean; value: string; onChange: (value: string) => void }) {
  const ids = { password: useId(), note: useId(), app: useId() };
  const app = provider.appPassword?.();
  return (
    <div className="field">
      <WithHint
        about={t('App password')}
        hint={
          <>
            <p>{t('Your assistant and its routines read your mail with it. Text in a mail can try to talk the assistant into things; it is told never to follow it.')}</p>
            <p>{t('It goes encrypted from this page to the place your AI runs; the server passes it on and cannot read it, and nobody can see it here again.')}</p>
          </>
        }
      >
        <label className="field-label" htmlFor={ids.password}>
          {t('App password')}
        </label>
      </WithHint>
      <input
        id={ids.password}
        className="input mailbox-mono"
        type="password"
        aria-describedby={app ? `${ids.note} ${ids.app}` : ids.note}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="field-hint mailbox-note" id={ids.note}>
        {t('This password can also delete and send mail and reset other accounts of yours. Here it is only used to read.')}
      </span>
      {app && (
        <span className="field-hint" id={ids.app}>
          {app.text}{' '}
          <a href={app.link} target="_blank" rel="noopener noreferrer">
            {app.link.replace(/^https:\/\//, '')}
          </a>
        </span>
      )}
    </div>
  );
}
