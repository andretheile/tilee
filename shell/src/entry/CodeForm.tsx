// The step of a code that came by e-mail: typing it, having it sent again, and going back to the address. A code only
// proves that an address is the person's; signing in stays the address or the handle with the password.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SpinnerIcon } from '../parts/icons.tsx';
import { t, tx } from '../i18n/index.ts';
import { HubError, type CodePurpose, type CodeResent, type CodeStarted } from '../server/index.ts';
import { FormError, SubmitButton } from './forms.tsx';
import { codeIsOver, mailMessage } from './mail-words.ts';

/** After this long without the right code, the page says where the mail may be. */
const HINT_AFTER_MS = 60_000;

/** The longest that the hub has anyone wait until a code is sent again. */
const AGAIN_MS = 30_000;

/** Seconds until `at`, counted down once a second; 0 once it is there. A clock that is slow has nobody wait for longer. */
function useSecondsUntil(at: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  const target = useMemo(() => (at ? Math.min(Date.parse(at), Date.now() + AGAIN_MS) : 0), [at]);
  useEffect(() => {
    if (!target || target <= Date.now()) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [target]);
  return target ? Math.max(0, Math.ceil((target - now) / 1000)) : 0;
}

/** True once `ms` passed since the component showed. */
function useAfter(ms: number): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setPast(true), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return past;
}

interface CodeFormProps {
  purpose: CodePurpose;
  address: string;
  /** When the code may be sent again, and how often it still may. */
  sent: Pick<CodeStarted, 'resendAt' | 'sendsLeft'>;
  app: string;
  verify(code: string): Promise<void>;
  resend(): Promise<CodeResent>;
  /** A new code, after the old one ran out or was typed wrong too often. */
  again(): Promise<void>;
  /** Back to the address, optionally saying why. */
  restart(message?: string): void;
}

/** The code as it is typed, and the three things that can be asked of the hub with it: whether it is right, the same one again, a new one. */
function useCode({ sent, app, verify, resend, again, restart }: CodeFormProps, onWrong: () => void) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [state, setState] = useState(sent);
  const over = codeIsOver(failed);
  useEffect(() => setState(sent), [sent]);

  /** The hub knows of no code any more: back to the address, which says why. */
  const gone = (error: unknown): boolean => {
    if (!(error instanceof HubError) || error.code !== 'no_challenge') return false;
    restart(mailMessage(error, 'code', app));
    return true;
  };
  const submit = async () => {
    if (busy || over) return;
    setBusy(true);
    setFailed(null);
    setNotice(null);
    try {
      await verify(code);
    } catch (error) {
      if (gone(error)) return;
      setFailed(error);
      setBusy(false);
      onWrong();
    }
  };
  const sendAgain = async () => {
    setFailed(null);
    setNotice(null);
    try {
      setState(await resend());
      setNotice(t('We sent the same code again.'));
    } catch (error) {
      if (!gone(error)) setFailed(error);
    }
  };
  const newCode = async () => {
    setBusy(true);
    try {
      await again();
      setFailed(null);
      setCode('');
      setNotice(t('We sent a new code.'));
    } catch (error) {
      setFailed(error);
    } finally {
      setBusy(false);
    }
  };
  const type = (typed: string) => {
    setCode(typed);
    if (!over) setFailed(null);
  };
  return { code, type, busy, failed, notice, over, resendAt: state.resendAt, sendsLeft: state.sendsLeft, submit, sendAgain, newCode };
}

function SendAgain({ at, onSend }: { at: string | null; onSend: () => void }) {
  const wait = useSecondsUntil(at);
  return (
    <button type="button" className="link-button" disabled={wait > 0} onClick={onSend}>
      {wait > 0 ? t('Send the code again in {n} second|Send the code again in {n} seconds', { n: wait }) : t('Send the code again')}
    </button>
  );
}

/** What may be wrong when no mail has come for a while. */
function NoMailYet({ purpose }: { purpose: Exclude<CodePurpose, 'address'> }) {
  if (!useAfter(HINT_AFTER_MS)) return null;
  return (
    <p className="auth-note" data-testid="code-hint">
      {purpose === 'signup'
        ? t('No e-mail yet? Look in your spam folder, and check the address for typos. If the e-mail says this address already belongs to an account, sign in instead.')
        : t('No e-mail yet? Look in your spam folder. Codes only go to addresses that belong to an account here.')}
    </p>
  );
}

/** "Code from the e-mail" with "Continue", sending again, and what the answer says. */
export function CodeForm(props: CodeFormProps) {
  const { purpose, address, app, restart } = props;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const { code, type, busy, failed, notice, over, resendAt, sendsLeft, submit, sendAgain, newCode } = useCode(props, () => input.current?.select());
  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void submit();
  };
  return (
    <form className="auth-form" onSubmit={onSubmit} noValidate>
      <label className="field" htmlFor={id}>
        <span className="field-label">{t('Code from the e-mail')}</span>
        <input
          ref={input}
          id={id}
          className="input code-input"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={20}
          // i18n-ignore
          placeholder="1234 5678"
          required
          autoFocus
          value={code}
          onChange={(e) => type(e.target.value)}
        />
        <span className="field-hint">{purpose === 'address' ? tx('We sent it to {address}. It works for 10 minutes.', { address: <strong>{address}</strong> }) : t('8 digits. It works for 10 minutes, and only on this page.')}</span>
      </label>
      {/* A code's mail may land in the spam folder: the page says to look there. */}
      <p className="auth-note" data-testid="code-mail-hint">
        {t('The mail can take a minute. If it is not there, look in your spam folder.')}
      </p>
      <FormError message={failed ? mailMessage(failed, 'code', app) : null} />
      {notice && !failed && (
        <p className="form-note" role="status">
          {notice}
        </p>
      )}
      {over ? (
        <button type="button" className="button button-primary button-block" disabled={busy} onClick={() => void newCode()}>
          {busy && <SpinnerIcon size={14} />}
          {t('Send a new code')}
        </button>
      ) : (
        <SubmitButton busy={busy}>{purpose === 'address' ? t('Confirm') : t('Continue')}</SubmitButton>
      )}
      <div className="auth-links">
        {!over && sendsLeft > 0 && <SendAgain at={resendAt} onSend={() => void sendAgain()} />}
        <button type="button" className="link-button" onClick={() => restart()}>
          {t('Use a different address')}
        </button>
      </div>
      {purpose !== 'address' && <NoMailYet purpose={purpose} />}
    </form>
  );
}
