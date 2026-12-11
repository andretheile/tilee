// E-mail addresses and codes on the page: registering with an address
// through an invitation, a forgotten password, an address for an account that has none (or a new
// one) in the settings, and the link to the privacy notice (its page is Notices.tsx). A code only
// proves that an address is the person's; signing in stays the address or the handle with the
// password (Account.tsx).
//
// Every answer about an address is the same whether it has a board or not, so the page says the same
// too: "If … belongs to a board here, we've sent a code to it" for a forgotten password, and the code
// screen for a registration, whose mail tells an address that has a board so instead.

import { useEffect, useId, useRef, useState } from 'react';
import { DEFAULT_APP_NAME, type CodeCurrent, type CodePurpose, type CodeResent, type CodeStarted, type SigninOptions } from '@tilee/hub/shared';
import { HubError, knownSigninOptions, type BoardClient } from '../client.ts';
import { linkTo, navigate } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { AuthLayout, FormError, messageFor, PasswordField, SubmitButton } from './Account.tsx';
import { CheckIcon, SpinnerIcon } from './icons.tsx';
import { TermsBox, termsChanged, termsRefused, useAsksTerms, useTermsHash } from './Terms.tsx';

const PASSWORD_MIN = 10;
/** After this long without the right code, the page says where the mail may be (screen 3). */
const HINT_AFTER_MS = 60_000;

/** Where an error happened: the same code has other words on the address step and on the code step. */
type Where = 'address' | 'code' | 'details' | 'password' | 'account';

/** The page's sentence for an answer of the paths of mail and codes. */
function mailMessage(error: unknown, where: Where, app: string): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'invalid_address':
        return t("That doesn't look like an e-mail address. Check it for typos.");
      case 'too_many_codes':
        // Which limit: the invitation's, the account's, the code's sends, or the address's.
        if (error.details.limit === 'invitation') return t('This invitation has sent as many codes as it may for now. Try again tomorrow, or ask the person who sent it for a new one.');
        if (error.details.limit === 'account') return t("You've asked for several codes for your address today. Try again tomorrow.");
        if (error.details.limit === 'sends') return t('The code was sent as often as it can be. Use the newest e-mail, or ask for a new code.');
        return t("We've already sent several codes to this address. Use the newest one, or wait an hour and try again.");
      case 'too_many_attempts':
        if (where === 'address' || where === 'account') return t('Too many codes were asked for from here. Wait an hour, then try again.');
        return t('Too many attempts from here. Wait 15 minutes, then try again.');
      case 'mail_unavailable':
        return t("We can't send e-mails right now. Please try again in a few minutes.");
      case 'busy':
        if (error.status === 503) return t('Too many codes are waiting to be used right now. Try again in a few minutes.');
        return t('The server is busy checking other sign-ins. Try again in a moment.');
      case 'too_soon':
        return t('Wait a moment before the code is sent again.');
      case 'codes_off':
        return t('This server sends no e-mails, so no code can be sent.');
      case 'no_challenge':
        return t('This page has expired. Enter your e-mail address again to get a new code.');
      case 'code_expired':
        return error.details.reason === 'tries'
          ? t('That code no longer works, because it was typed wrong too often. Ask for a new code.')
          : t('That code has expired. Ask for a new one: it only takes a moment.');
      case 'wrong_code': {
        const left = Number(error.details.triesLeft ?? 0);
        if (left <= 0) return t('That code no longer works, because it was typed wrong too often. Ask for a new code.');
        return t("That code isn't right. You have {n} more try.|That code isn't right. You have {n} more tries.", { n: left });
      }
      case 'already_verified':
        return t('This code was used already.');
      case 'address_taken':
        return where === 'account' ? t('This address already belongs to another board on {app}.', { app }) : t('This address already has a board. Sign in instead.');
      case 'same_address':
        return t('This is your address already.');
      case 'bad_credentials':
        if (where === 'account') return t("That password isn't right.");
        break;
      case 'invalid_password':
        return t('The password must have at least {n} characters.', { n: PASSWORD_MIN });
      case 'invalid_name':
        return t('That name cannot be used: up to 40 characters, without “@” or brackets.');
      // An open sign-up refused for lack of room (MAX_ACCOUNTS), at its
      // code or at its last step, says what the sign-in page says with none left.
      case 'accounts_full':
        return noBoardLeft();
    }
  }
  return messageFor(error);
}

/** Whether an answer means the code is over and a new one is needed. */
function codeIsOver(error: unknown): boolean {
  return error instanceof HubError && (error.code === 'code_expired' || (error.code === 'wrong_code' && Number(error.details.triesLeft ?? 0) <= 0));
}

/**
 * APP_NAME as the sign-in options last said it, for the brand of the pages without a session
 * (AuthLayout): the default name until a page of this visit has loaded them. It asks for nothing.
 * Whatever asks for the options (this page's `useSigninOptions`, the foot, the operator's texts, the
 * help) fills the one store in client.ts, so every page names the product from the same answer.
 */
export function knownAppName(): string {
  return knownSigninOptions()?.appName || DEFAULT_APP_NAME;
}

/**
 * How many boards are left on a server open to anyone, where the sign-in
 * page offers "Create a board" and on the sign-up's first screen. Information, not an advertisement.
 */
export function boardsLeft(n: number): string {
  return t('{n} board is left on this server.|{n} boards are left on this server.', { n });
}

/** The same with none left: the sign-in page, the sign-up page, and a sign-up refused for lack of room (`accounts_full`). */
export function noBoardLeft(): string {
  return t('No board is left on this server right now.');
}

/** The sign-in page's offers, once loaded; null while they load or when the hub does not answer. */
export function useSigninOptions(client: BoardClient): SigninOptions | null {
  const [options, setOptions] = useState<SigninOptions | null>(null);
  useEffect(() => {
    let active = true;
    client.signinOptions().then(
      (answer) => {
        if (active) setOptions(answer);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [client]);
  return options;
}

/** "How we use your address": the privacy notice, on every page that asks for an address. */
function PrivacyLink({ options }: { options: SigninOptions | null }) {
  if (!options?.privacy) return null;
  return (
    <a className="auth-link" href="/privacy" target="_blank" rel="noopener">
      {t('How we use your address')}
    </a>
  );
}

/** Seconds until `at`, counted down once a second; 0 once it is there. */
function useSecondsUntil(at: string | null): number {
  const target = at ? Date.parse(at) : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!target || target <= Date.now()) return;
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

/** "Code from the e-mail" with "Continue", sending again, and what the answer says (screen 3). */
function CodeForm({ purpose, address, sent, app, verify, resend, again, restart }: CodeFormProps) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [state, setState] = useState(sent);
  const wait = useSecondsUntil(state.resendAt);
  const late = useAfter(HINT_AFTER_MS);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const over = codeIsOver(failed);
  useEffect(() => setState(sent), [sent]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || over) return;
    setBusy(true);
    setFailed(null);
    setNotice(null);
    try {
      await verify(code);
    } catch (error) {
      if (error instanceof HubError && error.code === 'no_challenge') return restart(mailMessage(error, 'code', app));
      setFailed(error);
      setBusy(false);
      input.current?.select();
    }
  };
  const sendAgain = async () => {
    setFailed(null);
    setNotice(null);
    try {
      setState(await resend());
      setNotice(t('We sent the same code again.'));
    } catch (error) {
      if (error instanceof HubError && error.code === 'no_challenge') return restart(mailMessage(error, 'code', app));
      setFailed(error);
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

  return (
    <form className="auth-form" onSubmit={(e) => void submit(e)} noValidate>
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
          onChange={(e) => {
            setCode(e.target.value);
            if (!over) setFailed(null);
          }}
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
        {!over && state.sendsLeft > 0 && (
          <button type="button" className="link-button" disabled={wait > 0} onClick={() => void sendAgain()}>
            {wait > 0 ? t('Send the code again in {n} second|Send the code again in {n} seconds', { n: wait }) : t('Send the code again')}
          </button>
        )}
        <button type="button" className="link-button" onClick={() => restart()}>
          {t('Use a different address')}
        </button>
      </div>
      {late && purpose !== 'address' && (
        <p className="auth-note" data-testid="code-hint">
          {purpose === 'signup'
            ? t('No e-mail yet? Look in your spam folder, and check the address for typos. If the e-mail says this address already has a board, sign in instead.')
            : t('No e-mail yet? Look in your spam folder. Codes only go to addresses that belong to a board here.')}
        </p>
      )}
    </form>
  );
}

interface AddressFormProps {
  /** The button's words and what happens: "Send me a code". */
  start(address: string): Promise<void>;
  app: string;
  options: SigninOptions | null;
  hint?: string;
  initial?: string;
  /** A sentence from a step that sent the person back here. */
  message?: string;
}

/** "Your e-mail address" with "Send me a code" (screens 2 and 12). */
function AddressForm({ start, app, options, hint, initial = '', message }: AddressFormProps) {
  const [address, setAddress] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await start(address);
    } catch (error) {
      setFailed(error);
      setBusy(false);
    }
  };
  return (
    <form className="auth-form" onSubmit={(e) => void submit(e)} noValidate>
      {message && !failed && (
        <p className="form-note" role="status">
          {message}
        </p>
      )}
      <label className="field">
        <span className="field-label">{t('Your e-mail address')}</span>
        <input
          className="input"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
          autoFocus
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setFailed(null);
          }}
        />
        {hint && <span className="field-hint">{hint}</span>}
      </label>
      <FormError message={failed ? mailMessage(failed, 'address', app) : null} />
      <SubmitButton busy={busy}>{t('Send me a code')}</SubmitButton>
      <PrivacyLink options={options} />
    </form>
  );
}

// --- registering with an address -------------------------------------------------

type InviteStep =
  | { kind: 'loading' }
  | { kind: 'address'; message?: string; address?: string }
  | { kind: 'code'; address: string; sent: Pick<CodeStarted, 'resendAt' | 'sendsLeft'> }
  | { kind: 'details'; address: string; handle: string | null };

/** The steps of screen 2 to 5: the address, the code, then name, handle and password. */
export function InviteWithAddress({ code, fixed, client }: { code: string; fixed: string | null; client: BoardClient }) {
  const options = useSigninOptions(client);
  const app = options?.appName ?? '';
  const [step, setStep] = useState<InviteStep>({ kind: 'loading' });

  // A reloaded page goes on where it was (GET /api/codes/current).
  useEffect(() => {
    let active = true;
    const show = (current: CodeCurrent | null) => {
      if (!active) return;
      if (current?.purpose !== 'signup') setStep({ kind: 'address' });
      else if (current.state === 'verified') setStep({ kind: 'details', address: current.address, handle: current.handle });
      else setStep({ kind: 'code', address: current.address, sent: current });
    };
    client.currentCode().then(show, () => show(null));
    return () => {
      active = false;
    };
  }, [client]);

  const ask = async (address: string) => {
    const started = await client.startCode({ purpose: 'signup', invite: code, address });
    setStep({ kind: 'code', address: started.address, sent: started });
  };

  if (step.kind === 'loading') return <AuthLayout title={t('Checking your invitation…')}>{null}</AuthLayout>;
  if (step.kind === 'address') {
    return (
      <AuthLayout title={t("You're invited")} lead={app ? t('Someone made room for you on {app}. Start with your e-mail address: you’ll use it to sign in.', { app }) : null}>
        <AddressForm start={ask} app={app} options={options} hint={t("We'll send you a code to make sure the address is yours.")} initial={step.address} message={step.message} />
      </AuthLayout>
    );
  }
  if (step.kind === 'code') {
    return (
      <AuthLayout title={t('Check your e-mail')} lead={tx("We've sent an e-mail to {address}. Enter the code from it.", { address: <strong>{step.address}</strong> })}>
        <CodeForm
          purpose="signup"
          address={step.address}
          sent={step.sent}
          app={app}
          verify={async (typed) => {
            const verified = await client.verifyCode(typed);
            setStep({ kind: 'details', address: verified.address, handle: verified.handle });
          }}
          resend={() => client.resendCode()}
          again={() => ask(step.address)}
          restart={(message) => {
            void client.endCode().catch(() => {});
            setStep({ kind: 'address', message, address: step.address });
          }}
        />
      </AuthLayout>
    );
  }
  return <SignupDetails address={step.address} fixed={step.handle ?? fixed} app={app} options={options} client={client} onExpired={(message) => setStep({ kind: 'address', message, address: step.address })} />;
}

/** /signup: open registration with an e-mail address and its code. */
export function SignupPage({ client }: { client: BoardClient }) {
  const options = useSigninOptions(client);
  const app = options?.appName ?? '';
  const [step, setStep] = useState<InviteStep>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    const show = (current: CodeCurrent | null) => {
      if (!active) return;
      if (current?.purpose !== 'signup') setStep({ kind: 'address' });
      else if (current.state === 'verified') setStep({ kind: 'details', address: current.address, handle: current.handle });
      else setStep({ kind: 'code', address: current.address, sent: current });
    };
    client.currentCode().then(show, () => show(null));
    return () => {
      active = false;
    };
  }, [client]);

  const ask = async (address: string) => {
    const started = await client.startCode({ purpose: 'signup', address });
    setStep({ kind: 'code', address: started.address, sent: started });
  };
  const back = (
    <a className="auth-link" href="/" onClick={linkTo('/')}>
      {t('Back to sign in')}
    </a>
  );

  if (step.kind === 'loading' || !options) return <AuthLayout title={t('Create your board')}>{null}</AuthLayout>;
  if (options.registration !== 'open' || !options.codes) {
    return (
      <AuthLayout title={t('Create your board')} lead={t('Open sign-up is not enabled on this server. Ask the person who runs {app} for an invite.', { app })}>
        <div className="auth-links">{back}</div>
      </AuthLayout>
    );
  }
  if (step.kind === 'address') {
    // With none left, no field for an address, also for this page opened directly.
    if (options.accountsLeft === 0) {
      return (
        <AuthLayout title={t('Create your board')} lead={<span data-testid="accounts-left">{noBoardLeft()}</span>}>
          <div className="auth-links">{back}</div>
        </AuthLayout>
      );
    }
    const start = app ? t('Start with your e-mail address to create your board on {app}.', { app }) : null;
    const left = options.accountsLeft === null ? null : <span data-testid="accounts-left">{boardsLeft(options.accountsLeft)}</span>;
    return (
      <AuthLayout title={t('Create your board')} lead={start && left ? <>{start} {left}</> : (start ?? left)}>
        <AddressForm start={ask} app={app} options={options} hint={t("We'll send you a code to make sure the address is yours.")} initial={step.address} message={step.message} />
        <div className="auth-links">{back}</div>
      </AuthLayout>
    );
  }
  if (step.kind === 'code') {
    return (
      <AuthLayout title={t('Check your e-mail')} lead={tx("We've sent an e-mail to {address}. Enter the code from it.", { address: <strong>{step.address}</strong> })}>
        <CodeForm
          purpose="signup"
          address={step.address}
          sent={step.sent}
          app={app}
          verify={async (typed) => {
            const verified = await client.verifyCode(typed);
            setStep({ kind: 'details', address: verified.address, handle: verified.handle });
          }}
          resend={() => client.resendCode()}
          again={() => ask(step.address)}
          restart={(message) => {
            void client.endCode().catch(() => {});
            setStep({ kind: 'address', message, address: step.address });
          }}
        />
      </AuthLayout>
    );
  }
  return <SignupDetails address={step.address} fixed={step.handle} app={app} options={options} client={client} onExpired={(message) => setStep({ kind: 'address', message, address: step.address })} />;
}

type HandleState = { handle: string; text: string; ok: boolean } | null;

/** Name, handle and password, after the right code (screen 5). */
function SignupDetails({ address, fixed, app, options, client, onExpired }: { address: string; fixed: string | null; app: string; options: SigninOptions | null; client: BoardClient; onExpired: (message: string) => void }) {
  const [name, setName] = useState('');
  const [handle, setHandle] = useState(fixed ?? '');
  const [password, setPassword] = useState('');
  const [checked, setChecked] = useState<HandleState>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  // The box, where the server has terms of use; never ticked beforehand.
  const [accepted, setAccepted] = useState(false);
  const terms = useAsksTerms(options, failed);
  const shownTerms = useTermsHash(client, terms);

  // Whether the handle can be had, a moment after typing stops.
  useEffect(() => {
    if (fixed !== null || handle === '') {
      setChecked(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      client.checkHandle(handle).then(
        (answer) => {
          if (!active) return;
          const shown = `@${answer.handle}`;
          if (answer.available) setChecked({ handle: answer.handle, ok: true, text: t('{handle} is free', { handle: shown }) });
          else if (answer.problem === 'taken') setChecked({ handle: answer.handle, ok: false, text: t('{handle} is taken. Try another one.', { handle: shown }) });
          else if (answer.problem === 'reserved' && answer.handle.length >= 3) setChecked({ handle: answer.handle, ok: false, text: t('{handle} is reserved. Try another one.', { handle: shown }) });
          else setChecked({ handle: answer.handle, ok: false, text: t('A handle needs at least 3 characters: lowercase letters, digits, - and _, starting with a letter or a digit.') });
        },
        () => active && setChecked(null),
      );
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [handle, fixed, client]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < PASSWORD_MIN) {
      setFailed(new HubError('invalid_password', 'invalid_password', 400));
      return;
    }
    if (terms && !accepted) {
      setFailed(termsRefused());
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      const hash = terms ? await shownTerms.current() : undefined;
      await client.signUp({ handle: fixed ?? handle, name, password, ...(hash ? { terms: hash } : {}) });
      navigate('/', { replace: true });
    } catch (error) {
      if (error instanceof HubError && error.code === 'no_challenge') return onExpired(mailMessage(error, 'details', app));
      // The server has another text of the terms now: the page takes it, the box is to be ticked
      // again for it, and the sentence says why; everything typed stays.
      if (termsChanged(error)) {
        shownTerms.reload();
        setAccepted(false);
      }
      setFailed(error);
      setBusy(false);
    }
  };
  const taken = failed instanceof HubError && failed.code === 'address_taken';

  return (
    <AuthLayout title={t('Create your board')} lead={tx('Your address {address} is confirmed. Now choose how you appear and how you sign in.', { address: <strong>{address}</strong> })}>
      <form className="auth-form" onSubmit={(e) => void submit(e)} noValidate>
        <input type="email" name="email" autoComplete="username" value={address} readOnly hidden />
        <label className="field">
          <span className="field-label">{t('Your name')}</span>
          <input className="input" name="name" autoComplete="name" maxLength={40} required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          <span className="field-hint">{t('People you share with see it. Up to 40 characters, without “@” or brackets.')}</span>
        </label>
        <label className="field">
          <span className="field-label">{t('Your handle')}</span>
          <input
            className="input"
            name="handle"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
            required
            readOnly={fixed !== null}
            value={handle}
            onChange={(e) => setHandle(e.target.value.toLowerCase().trim())}
            aria-describedby="handle-check"
          />
          <span id="handle-check" className={checked ? (checked.ok ? 'field-hint field-ok' : 'field-hint field-bad') : 'field-hint'} aria-live="polite">
            {checked && checked.handle === handle ? (
              <>
                {checked.ok && <CheckIcon size={11} />} {checked.text}
              </>
            ) : null}
          </span>
          <span className="field-hint">
            {fixed !== null
              ? t('Set by your invitation. Your public name here, in the address of your page and next to everything you share.')
              : t("Your public name here, in the address of your page and next to everything you share. Lowercase letters, digits, - and _. It can't be changed later.")}
          </span>
        </label>
        <PasswordField value={password} onChange={setPassword} label={t('Choose a password')} hint={t("At least 10 characters. You'll sign in with your e-mail address or your handle, and this password.")} />
        {terms && (
          <TermsBox
            checked={accepted}
            onChange={(on) => {
              setAccepted(on);
              // The refusal goes once the box is ticked, which is what it asks for.
              if (on && failed instanceof HubError && (failed.code === 'terms_required' || failed.code === 'terms_changed')) setFailed(null);
            }}
          />
        )}
        <FormError message={failed ? mailMessage(failed, 'details', app) : null} />
        {taken && (
          <a className="button button-block" href="/" onClick={(e) => (e.preventDefault(), navigate('/', { replace: true }))}>
            {t('Sign in')}
          </a>
        )}
        <SubmitButton busy={busy}>{t('Create my board')}</SubmitButton>
      </form>
      <p className="auth-note">
        {app ? t('{app} keeps your e-mail address so that you can sign in with it and set a new password yourself, and to write to you about your account. Nothing else.', { app }) : null} <PrivacyLink options={options} />
      </p>
    </AuthLayout>
  );
}

// --- a forgotten password ---------------------------------------------------------

type ForgotStep =
  | { kind: 'loading' }
  | { kind: 'address'; message?: string; address?: string }
  | { kind: 'code'; address: string; sent: Pick<CodeStarted, 'resendAt' | 'sendsLeft'> }
  | { kind: 'password'; handle: string | null };

/** /forgot: the address, the code, a new password (screens 12, 3 and 13). */
export function ForgotPage({ client }: { client: BoardClient }) {
  const options = useSigninOptions(client);
  const app = options?.appName ?? '';
  const [step, setStep] = useState<ForgotStep>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    const show = (current: CodeCurrent | null) => {
      if (!active) return;
      if (current?.purpose !== 'reset') setStep({ kind: 'address' });
      else if (current.state === 'verified') setStep({ kind: 'password', handle: current.handle });
      else setStep({ kind: 'code', address: current.address, sent: current });
    };
    client.currentCode().then(show, () => show(null));
    return () => {
      active = false;
    };
  }, [client]);

  const ask = async (address: string) => {
    const started = await client.startCode({ purpose: 'reset', address });
    setStep({ kind: 'code', address: started.address, sent: started });
  };
  const back = (
    <a className="auth-link" href="/" onClick={linkTo('/')}>
      {t('Back to sign in')}
    </a>
  );

  if (step.kind === 'loading' || !options) return <AuthLayout title={t('Forgot your password?')}>{null}</AuthLayout>;
  if (!options.codes) {
    return (
      <AuthLayout title={t('Forgot your password?')} lead={t('To set a new password, ask the person who runs {app} for a link.', { app })}>
        <div className="auth-links">{back}</div>
      </AuthLayout>
    );
  }
  if (step.kind === 'address') {
    return (
      <AuthLayout title={t('Forgot your password?')} lead={t("Enter the e-mail address of your board. We'll send you a code, and then you choose a new password.")}>
        <AddressForm start={ask} app={app} options={options} initial={step.address} message={step.message} />
        <div className="auth-links">{back}</div>
        <p className="auth-note">{t('Your board has no e-mail address? Ask the person who runs {app} for a link to set a new password.', { app })}</p>
      </AuthLayout>
    );
  }
  if (step.kind === 'code') {
    return (
      <AuthLayout title={t('Check your e-mail')} lead={tx("If {address} belongs to a board here, we've sent a code to it.", { address: <strong>{step.address}</strong> })}>
        <CodeForm
          purpose="reset"
          address={step.address}
          sent={step.sent}
          app={app}
          verify={async (typed) => {
            const verified = await client.verifyCode(typed);
            setStep({ kind: 'password', handle: verified.handle });
          }}
          resend={() => client.resendCode()}
          again={() => ask(step.address)}
          restart={(message) => {
            void client.endCode().catch(() => {});
            setStep({ kind: 'address', message, address: step.address });
          }}
        />
      </AuthLayout>
    );
  }
  return <NewPassword handle={step.handle} app={app} client={client} onExpired={(message) => setStep({ kind: 'address', message })} />;
}

/** "Choose a new password", after the right code (screen 13). */
function NewPassword({ handle, app, client, onExpired }: { handle: string | null; app: string; client: BoardClient; onExpired: (message: string) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < PASSWORD_MIN) {
      setFailed(new HubError('invalid_password', 'invalid_password', 400));
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await client.setNewPassword(password);
      navigate('/', { replace: true });
    } catch (error) {
      if (error instanceof HubError && error.code === 'no_challenge') return onExpired(mailMessage(error, 'password', app));
      setFailed(error);
      setBusy(false);
    }
  };
  return (
    <AuthLayout title={t('Choose a new password')} lead={tx("for {handle}. You'll be signed out on your other devices.", { handle: <strong>@{handle}</strong> })}>
      <form className="auth-form" onSubmit={(e) => void submit(e)} noValidate>
        <input type="text" name="username" autoComplete="username" value={handle ?? ''} readOnly hidden />
        <PasswordField value={password} onChange={setPassword} label={t('New password')} autoFocus />
        <FormError message={failed ? mailMessage(failed, 'password', app) : null} />
        <SubmitButton busy={busy}>{t('Save and sign in')}</SubmitButton>
      </form>
    </AuthLayout>
  );
}

// --- an address for an existing account -------------------------------------------

type DialogStep = { kind: 'show' } | { kind: 'form'; message?: string } | { kind: 'code'; address: string; sent: Pick<CodeStarted, 'resendAt' | 'sendsLeft'> } | { kind: 'done'; address: string };

/** The settings' E-mail address: the address, and adding or changing it with the password, then the code (screen 15). */
export function AddressPanel({ address, appName, client, nudge }: { address: string | null; appName: string; client: BoardClient; nudge: React.ReactNode }) {
  const [step, setStep] = useState<DialogStep>(address ? { kind: 'show' } : { kind: 'form' });
  // The field takes the focus when the form comes after a press in the panel, not when the entry opens with it.
  const opening = useRef(true);
  useEffect(() => {
    opening.current = false;
  }, []);
  const [typed, setTyped] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const started = await client.startAddress(typed, password);
      setPassword('');
      setStep({ kind: 'code', address: started.address, sent: started });
    } catch (error) {
      setFailed(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-body address-panel">
      {nudge}
      {step.kind === 'show' && address && (
        <div>
          <p className="address-current">
            <CheckIcon size={13} /> <strong>{address}</strong>
          </p>
          <p className="field-hint">{t('Confirmed. You can sign in with it, and get a new password by e-mail.')}</p>
          <div className="entry-actions">
            <button type="button" className="button button-primary" onClick={() => setStep({ kind: 'form' })}>
              {t('Change')}
            </button>
          </div>
        </div>
      )}
      {step.kind === 'done' && (
        <div>
          <p className="address-current">
            <CheckIcon size={13} /> <strong>{step.address}</strong>
          </p>
          <p className="field-hint" role="status">
            {t('Confirmed. You can sign in with it, and get a new password by e-mail.')}
          </p>
        </div>
      )}
      {step.kind === 'form' && (
        <form className="auth-form" onSubmit={(e) => void start(e)} noValidate>
          {step.message && <p className="form-note">{step.message}</p>}
          <label className="field">
            <span className="field-label">{t('E-mail address')}</span>
            <input className="input" name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} required autoFocus={!opening.current} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <PasswordField value={password} onChange={setPassword} label={t('Your password')} hint={t("To check that it's you.")} />
          <FormError message={failed ? mailMessage(failed, 'account', appName) : null} />
          <div className="entry-actions">
            {address && (
              <button type="button" className="button" onClick={() => setStep({ kind: 'show' })}>
                {t('Cancel')}
              </button>
            )}
            <button type="submit" className="button button-primary" disabled={busy}>
              {busy && <SpinnerIcon size={13} />}
              {t('Send a code')}
            </button>
          </div>
        </form>
      )}
      {step.kind === 'code' && (
        <CodeForm
          purpose="address"
          address={step.address}
          sent={step.sent}
          app={appName}
          verify={async (code) => {
            try {
              const confirmed = await client.verifyAddress(code);
              setStep({ kind: 'done', address: confirmed });
            } catch (error) {
              if (error instanceof HubError && error.code === 'address_taken') {
                setStep({ kind: 'form', message: mailMessage(error, 'account', appName) });
                return;
              }
              throw error;
            }
          }}
          resend={() => client.resendAddress()}
          again={async () => setStep({ kind: 'form', message: t('Enter your password again for a new code.') })}
          restart={(message) => setStep({ kind: 'form', message })}
        />
      )}
    </div>
  );
}

const NUDGE_KEY = 'board-address-hint';

/** Whether the hint about an address was dismissed in this browser, for `handle`. */
export function nudgeDismissed(handle: string): boolean {
  try {
    return window.localStorage.getItem(`${NUDGE_KEY}:${handle}`) === 'dismissed';
  } catch {
    return false;
  }
}

/** Shown at the settings' E-mail address, until dismissed; the window and the account menu mark it meanwhile. */
export function AddressNudge({ handle, onDismiss }: { handle: string; onDismiss: () => void }) {
  return (
    <div className="address-nudge" data-testid="address-nudge">
      <p>{t('Add an e-mail address, so that you can set a new password yourself if you forget yours.')}</p>
      <div className="address-nudge-actions">
        <button
          type="button"
          className="button button-small"
          onClick={() => {
            try {
              window.localStorage.setItem(`${NUDGE_KEY}:${handle}`, 'dismissed');
            } catch {
              // Storage may be blocked: the hint then goes away for this page only.
            }
            onDismiss();
          }}
        >
          {t('Dismiss')}
        </button>
      </div>
    </div>
  );
}
