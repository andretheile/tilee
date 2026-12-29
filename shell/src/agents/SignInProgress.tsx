// A sign-in as it goes on. It happens on the vendor's own site, in a new tab opened without an opener. This shows
// the host of that link before the user opens it, the user code of a device-code sign-in that has one,
// and, when the CLI waits for one, a field for the code the vendor shows; that code is encrypted
// in this browser for the user's workspace (login-crypto.ts) before it leaves the page.
//
// OpenCode has no site to sign in on: the person chooses a provider and pastes their key for it, which goes the same way.
//
// Antigravity: the link goes to Google's sign-in, and the code comes from
// Antigravity's own page that Google sends the browser to; each link takes one code.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, CopyIcon, ExternalIcon, LockIcon, SpinnerIcon } from '../parts/icons.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { t } from '../i18n/index.ts';
import { toldText } from '../i18n/said.ts';
import { AGENT_SERVICES, AGENT_VENDORS } from '../shared/index.ts';
import { hasEnded, submitLoginCode, type LoginView } from './sign-in.ts';
import { DEVICE_TEXT, SIGN_IN_TEXT } from './words.ts';

function hostOf(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * A sign-in that runs: what it waits for, the link with its host, a code to
 * enter on the vendor's site, and the field for a code to paste. The sign-in dialog and /welcome show the
 * same. While the workspace wakes (`waking`), one that was started waits for it at the hub, and says so.
 */
export function SignInProgress({ login, waking }: { login: LoginView; waking: boolean }) {
  if (hasEnded(login)) return null;
  const label = AGENT_SERVICES[login.agent];
  const host = hostOf(login.url);
  const wantsCode = login.publicKey !== null || login.phase === 'sending-code' || login.phase === 'checking' || login.codeError !== null;
  const waitsToWake = login.phase === 'starting' && waking;
  return (
    <div className="signin-progress">
      {!login.url && !wantsCode && (
        <p className="signin-waiting" role="status" data-waiting={waitsToWake ? '' : undefined}>
          <SpinnerIcon size={13} /> {waitsToWake ? waitingWord() : t("Starting the sign-in of {agent}…", { agent: label })}
        </p>
      )}

      {/*
        * A page loaded again while the workspace waits for the code (as a phone does with a tab left
        * for the vendor's site) knows only the last step: the field, without the link. As the
        * connect dialog does, it shows what it has.
        */}
      {(login.url || wantsCode) && (
        <ol className="signin-steps">
          {login.url && <OpenStep login={login} url={login.url} host={host} />}
          {login.userCode && <CodeThereStep login={login} code={login.userCode} />}
          {wantsCode && (login.agent === 'opencode' ? <KeyStep login={login} /> : <PasteStep login={login} host={host} />)}
        </ol>
      )}

      {login.url && !wantsCode && (
        <p className="signin-waiting" role="status">
          <SpinnerIcon size={13} /> {t('Waiting for you to finish on {host}…', { host })}
        </p>
      )}
      {login.phase === 'waiting' && wantsCode && (
        <p className="signin-waiting" role="status">
          <SpinnerIcon size={13} /> {t('Waiting for {agent}…', { agent: label })}
        </p>
      )}
    </div>
  );
}

function Step({ at, title, children }: { at: number; title: string; children: ReactNode }) {
  return (
    <li className="signin-step">
      <span className="signin-step-num" aria-hidden="true">
        {at}
      </span>
      <div className="signin-step-body">
        <p className="signin-step-title">{title}</p>
        {children}
      </div>
    </li>
  );
}

function OpenStep({ login, url, host }: { login: LoginView; url: string; host: string }) {
  const own = SIGN_IN_TEXT[login.agent];
  const device = DEVICE_TEXT[login.agent];
  const note = own?.openNote ?? device?.openNote;
  return (
    <Step at={1} title={own?.openTitle ?? device?.openTitle ?? t('Open the sign-in page')}>
      <div className="signin-link">
        <span className="signin-host">
          <LockIcon size={12} />
          <span data-testid="signin-host">{host}</span>
        </span>
        <code className="signin-url" title={url}>
          {url}
        </code>
      </div>
      <a className="button button-primary signin-open" href={url} target="_blank" rel="noopener noreferrer">
        {t('Open {host}', { host })}
        <ExternalIcon size={13} />
      </a>
      {note && (
        <p className="signin-note" data-testid="signin-open-note">
          {note}
        </p>
      )}
    </Step>
  );
}

/** The code of a device sign-in, to enter on the vendor's site. */
function CodeThereStep({ login, code }: { login: LoginView; code: string }) {
  const [copied, setCopied] = useState(false);
  const device = DEVICE_TEXT[login.agent];
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    void navigator.clipboard.writeText(code).then(
      () => setCopied(true),
      () => {},
    );
  return (
    <Step at={2} title={device?.codeTitle ?? t('Enter this code there')}>
      <div className="signin-usercode">
        <code aria-label={t('Code to enter')}>{code}</code>
        <button type="button" className="button button-small" onClick={copy}>
          {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
          {copied ? t('Copied') : t('Copy')}
        </button>
      </div>
      <p className="signin-note" data-testid="signin-code-note">
        {device?.codeNote ?? t('Nothing comes back through this page: {agent} notices by itself when you are done there.', { agent: AGENT_SERVICES[login.agent] })}
      </p>
    </Step>
  );
}

/** What the person pastes, and its field: with a fresh key the runner asks (again), so the field starts empty and gets the focus. */
function usePasted(login: LoginView) {
  const field = useRef<HTMLInputElement>(null);
  const [pasted, setPasted] = useState('');
  const key = login.publicKey?.x;
  useEffect(() => {
    if (!key) return;
    setPasted('');
    field.current?.focus();
  }, [key]);
  return { field, pasted, setPasted, sending: login.phase === 'sending-code' || login.phase === 'checking', ready: login.phase === 'need-code' };
}

const Sends = ({ sending, disabled }: { sending: boolean; disabled: boolean }) => (
  <button type="submit" className="button button-primary" disabled={disabled}>
    {sending && <SpinnerIcon size={13} />}
    {sending ? t('Checking') : t('Continue')}
  </button>
);

/** Where most people have a key, or can make one. The name is OpenCode's own for it. */
const PROVIDERS: readonly { name: string; label: string; keys: string }[] = [
  { name: 'openrouter', label: 'OpenRouter', keys: 'https://openrouter.ai/keys' },
  { name: 'anthropic', label: 'Anthropic', keys: 'https://platform.claude.com/keys/api-keys' },
  { name: 'openai', label: 'OpenAI', keys: 'https://platform.openai.com/api-keys' },
  { name: 'google', label: 'Google', keys: 'https://aistudio.google.com/apikey' },
  { name: 'mistral', label: 'Mistral', keys: 'https://console.mistral.ai/api-keys' }, // i18n-ignore: a name
];

/** A provider and the key for it, for an AI that has no account of its own. They go to the workspace as one line, `<provider> <key>`. */
function KeyStep({ login }: { login: LoginView }) {
  const { field, pasted, setPasted, sending, ready } = usePasted(login);
  const [chosen, setChosen] = useState(PROVIDERS[0]!.name);
  const [other, setOther] = useState('');
  const known = PROVIDERS.find(({ name }) => name === chosen);
  const provider = known?.name ?? other.trim().toLowerCase();
  const complete = /^[a-z0-9-]{1,60}$/.test(provider) && pasted.trim() !== '';
  const own = SIGN_IN_TEXT[login.agent]!;
  return (
    <Step at={1} title={own.codeTitle}>
      <form
        className="signin-key-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (complete && ready) void submitLoginCode(`${provider} ${pasted.trim()}`);
        }}
      >
        <select className="input" aria-label={t('Provider')} value={chosen} disabled={!ready} onChange={(event) => setChosen(event.target.value)}>
          {PROVIDERS.map(({ name, label }) => (
            <option key={name} value={name}>
              {label}
            </option>
          ))}
          <option value="">{t('Another provider')}</option>
        </select>
        {known ? (
          <a className="signin-keys" href={known.keys} target="_blank" rel="noopener noreferrer">
            {t('Make a key at {host}', { host: hostOf(known.keys) })}
            <ExternalIcon size={13} />
          </a>
        ) : (
          <>
            <input
              className="input"
              aria-label={t('Its name at OpenCode')}
              placeholder={t('Its name, such as deepseek')}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={60}
              value={other}
              disabled={!ready}
              onChange={(event) => setOther(event.target.value)}
            />
            <a className="signin-keys" href="https://models.dev" target="_blank" rel="noopener noreferrer">
              {t('The names are at {host}', { host: 'models.dev' })}
              <ExternalIcon size={13} />
            </a>
          </>
        )}
        <div className="signin-code-form">
          <input
            ref={field}
            type="password"
            className="input"
            aria-label={t('Key#provider')}
            placeholder={t('Paste the key here')}
            autoComplete="off"
            maxLength={1024}
            value={pasted}
            disabled={!ready}
            onChange={(event) => setPasted(event.target.value)}
          />
          <Sends sending={sending} disabled={!ready || !complete} />
        </div>
      </form>
      {login.codeError && (
        <p className="form-error" role="alert">
          {toldText(login.codeError)}
        </p>
      )}
      <p className="signin-note" data-testid="signin-code-note">
        {own.codeNote}
      </p>
      <p className="signin-note signin-where">
        <LockIcon size={11} /> {t('The key is encrypted here in your browser, and the server passes it on unread. It is kept only where your AI runs.')}
      </p>
    </Step>
  );
}

/** The field for the code that the vendor shows. */
function PasteStep({ login, host }: { login: LoginView; host: string }) {
  const { field, pasted: code, setPasted: setCode, sending, ready } = usePasted(login);
  const own = SIGN_IN_TEXT[login.agent];

  return (
    <Step at={login.url ? 2 : 1} title={own?.codeTitle ?? t('Paste the code shown after you sign in')}>
      <form
        className="signin-code-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (code.trim() && ready) void submitLoginCode(code);
        }}
      >
        <input
          ref={field}
          className="input"
          aria-label={t('Code from {source}', { source: own?.codeFrom ?? (host || AGENT_VENDORS[login.agent]) })}
          placeholder={t('Paste the code here')}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={1024}
          value={code}
          disabled={!ready}
          onChange={(e) => setCode(e.target.value)}
        />
        <Sends sending={sending} disabled={!ready || !code.trim()} />
      </form>
      {login.codeError && (
        <p className="form-error" role="alert">
          {toldText(login.codeError)}
        </p>
      )}
      {own && (
        <p className="signin-note" data-testid="signin-code-note">
          {own.codeNote}
        </p>
      )}
      <p className="signin-note signin-where">
        <LockIcon size={11} />{' '}
        {t('The code is encrypted here in your browser so that only your AI can read it; the server passes it on unread, and nothing stores it.')}
      </p>
    </Step>
  );
}
