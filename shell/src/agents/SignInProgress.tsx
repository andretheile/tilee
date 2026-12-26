// A sign-in as it goes on. It happens on the vendor's own site, in a new tab opened without an opener. This shows
// the host of that link before the user opens it, the user code of a device-code sign-in that has one,
// and, when the CLI waits for one, a field for the code the vendor shows; that code is encrypted
// in this browser for the user's workspace (login-crypto.ts) before it leaves the page.
//
// Antigravity: the link goes to Google's sign-in, and the code comes from
// Antigravity's own page that Google sends the browser to; each link takes one code.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, CopyIcon, ExternalIcon, LockIcon, SpinnerIcon } from '../components/icons.tsx';
import { waitingWord } from '../components/Waking.tsx';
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
          {wantsCode && <PasteStep login={login} host={host} />}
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

/** The field for the code that the vendor shows. */
function PasteStep({ login, host }: { login: LoginView; host: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const own = SIGN_IN_TEXT[login.agent];
  const sending = login.phase === 'sending-code' || login.phase === 'checking';
  const ready = login.phase === 'need-code';

  // A fresh key means the runner asks (again): the field starts empty and gets the focus.
  const key = login.publicKey?.x;
  useEffect(() => {
    if (!key) return;
    setCode('');
    field.current?.focus();
  }, [key]);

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
        <button type="submit" className="button button-primary" disabled={!ready || !code.trim()}>
          {sending && <SpinnerIcon size={13} />}
          {sending ? t('Checking') : t('Continue')}
        </button>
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
