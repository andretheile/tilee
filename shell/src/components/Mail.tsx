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
import { DEFAULT_APP_NAME, type CodeCurrent, type CodePurpose, type CodeResent, type CodeStarted, type CodeVerified, type SigninOptions, type SignupIdentityResponse } from '@tilee/hub/shared';
import { HubError, knownSigninOptions, type BoardClient } from '../client.ts';
import { linkTo, navigate } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { AuthLayout, FormError, messageFor, PasswordField, SubmitButton } from './Account.tsx';
import { CheckIcon, SpinnerIcon } from './icons.tsx';
import { IdentityGone, IdentityLine, ProviderButtons, usePasswordAgain, useSignupIdentity, confirmationFor, type SignupIdentity } from './SignIns.tsx';
import { TermsBox, termsChanged, termsRefused, useAsksTerms, useTermsHash } from './Terms.tsx';

const PASSWORD_MIN = 10;
/** After this long without the right code, the page says where the mail may be. */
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

/** Fewer boards left than this, and the pages say how many. */
const FEW_BOARDS_LEFT = 20;

/**
 * How many boards are left on a server open to anyone, where the sign-in page offers "Create a board"
 * and on the sign-up's first screen: only when few are, as information for someone who is about to
 * make one; null otherwise.
 */
export function boardsLeft(n: number | null): string | null {
  return n !== null && n < FEW_BOARDS_LEFT ? t('{n} board is left on this server.|{n} boards are left on this server.', { n }) : null;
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

/** "Code from the e-mail" with "Continue", sending again, and what the answer says. */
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

/** "Your e-mail address" with "Send me a code". */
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

/** The steps every code flow shares: loading, the address, the code. */
type CodeStep =
  | { kind: 'loading' }
  | { kind: 'address'; message?: string; address?: string }
  | { kind: 'code'; address: string; sent: Pick<CodeStarted, 'resendAt' | 'sendsLeft'> };

interface CodeFlow<S> {
  purpose: 'signup' | 'reset';
  client: BoardClient;
  step: CodeStep | S;
  setStep(step: CodeStep | S): void;
  /** Sends a code to the address and shows the code's step. */
  ask(address: string): Promise<void>;
  /** The step after the right code. */
  verified(code: Pick<CodeVerified, 'address' | 'handle'>): S;
}

/**
 * A flow of an address and its code, for signing up or a forgotten password. A reloaded page goes on
 * where it was (GET /api/codes/current): at the code, or after it, while a code of this purpose is
 * open.
 */
function useCodeFlow<S>(client: BoardClient, purpose: 'signup' | 'reset', verified: CodeFlow<S>['verified'], invite?: string): CodeFlow<S> {
  const [step, setStep] = useState<CodeStep | S>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    const show = (current: CodeCurrent | null) => {
      if (!active) return;
      if (current?.purpose !== purpose) setStep({ kind: 'address' });
      else if (current.state === 'verified') setStep(verified(current));
      else setStep({ kind: 'code', address: current.address, sent: current });
    };
    client.currentCode().then(show, () => show(null));
    return () => {
      active = false;
    };
    // Once per client: the purpose and the step after the code are the page's own and do not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const ask = async (address: string) => {
    const started = await client.startCode(purpose === 'signup' ? { purpose, ...(invite !== undefined ? { invite } : {}), address } : { purpose, address });
    setStep({ kind: 'code', address: started.address, sent: started });
  };
  return { purpose, client, step, setStep, ask, verified };
}

/** "Check your e-mail" with the code's form, the code step of a flow. */
function CodeStepPage<S>({ flow, step, app, lead, above = null }: { flow: CodeFlow<S>; step: Extract<CodeStep, { kind: 'code' }>; app: string; lead: React.ReactNode; above?: React.ReactNode }) {
  const { client } = flow;
  return (
    <AuthLayout title={t('Check your e-mail')} lead={lead}>
      {above}
      <CodeForm
        purpose={flow.purpose}
        address={step.address}
        sent={step.sent}
        app={app}
        verify={async (typed) => {
          const verified = await client.verifyCode(typed);
          flow.setStep(flow.verified(verified));
        }}
        resend={() => client.resendCode()}
        again={() => flow.ask(step.address)}
        restart={(message) => {
          void client.endCode().catch(() => {});
          flow.setStep({ kind: 'address', message, address: step.address });
        }}
      />
    </AuthLayout>
  );
}

/** The link back to the sign-in page. */
function BackToSignIn() {
  return (
    <a className="auth-link" href="/" onClick={linkTo('/')}>
      {t('Back to sign in')}
    </a>
  );
}

type SignupDone = { kind: 'details'; address: string; handle: string | null };
const signupDone = ({ address, handle }: Pick<CodeVerified, 'address' | 'handle'>): SignupDone => ({ kind: 'details', address, handle });

/**
 * Signing up through an invitation: the address, the code, then name, handle and password. With a
 * sign-in through another service that waits (`identity`), its line stands on each step and the
 * last asks for no password.
 */
export function InviteWithAddress({ code, fixed, client, identity: waiting, over }: { code: string; fixed: string | null; client: BoardClient; identity: SignupIdentity; over: (error: unknown) => boolean }) {
  const options = useSigninOptions(client);
  const app = options?.appName ?? '';
  const flow = useCodeFlow(client, 'signup', signupDone, code);
  const { step, setStep, ask } = flow;
  const identity = waiting.kind === 'ready' ? waiting.identity : null;
  const above = (
    <>
      {waiting.kind === 'gone' && <IdentityGone message={waiting.message} />}
      {identity && <IdentityLine identity={identity} />}
    </>
  );

  if (step.kind === 'loading') return <AuthLayout title={t('Checking your invitation…')}>{null}</AuthLayout>;
  if (step.kind === 'address') {
    return (
      <AuthLayout title={t("You're invited")} lead={app ? t('Someone made room for you on {app}. Start with your e-mail address: you’ll use it to sign in.', { app }) : null}>
        {above}
        <AddressForm start={ask} app={app} options={options} hint={t("We'll send you a code to make sure the address is yours.")} initial={step.address} message={step.message} />
        {!identity && <ProviderButtons client={client} providers={options?.providers} invite={code} />}
      </AuthLayout>
    );
  }
  if (step.kind === 'code') {
    return <CodeStepPage flow={flow} step={step} app={app} above={above} lead={tx("We've sent an e-mail to {address}. Enter the code from it.", { address: <strong>{step.address}</strong> })} />;
  }
  return <SignupDetails address={step.address} fixed={step.handle ?? fixed} app={app} options={options} client={client} identity={identity} over={over} onExpired={(message) => setStep({ kind: 'address', message, address: step.address })} />;
}

/**
 * /signup: open registration with an e-mail address and its code. Back from another service
 * (`?with=`), the account is made with that sign-in: where the service proved the address, straight
 * to the last step; otherwise the address and its code first. The last step asks for no password then.
 */
export function SignupPage({ client }: { client: BoardClient }) {
  const options = useSigninOptions(client);
  const app = options?.appName ?? '';
  const flow = useCodeFlow(client, 'signup', signupDone);
  const { step, setStep, ask } = flow;
  const { identity: waiting, over } = useSignupIdentity(client);
  const identity = waiting.kind === 'ready' ? waiting.identity : null;
  const back = <BackToSignIn />;
  const above = (
    <>
      {waiting.kind === 'gone' && <IdentityGone message={waiting.message} />}
      {identity && <IdentityLine identity={identity} />}
    </>
  );

  if (step.kind === 'loading' || !options || waiting.kind === 'loading') return <AuthLayout title={t('Create your board')}>{null}</AuthLayout>;
  // The address the service proved needs no code.
  if (identity && !identity.code && identity.address) {
    return <SignupDetails address={identity.address} fixed={null} app={app} options={options} client={client} identity={identity} over={over} onExpired={(message) => setStep({ kind: 'address', message })} />;
  }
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
    const few = boardsLeft(options.accountsLeft);
    const left = few === null ? null : <span data-testid="accounts-left">{few}</span>;
    return (
      <AuthLayout title={t('Create your board')} lead={start && left ? <>{start} {left}</> : (start ?? left)}>
        {above}
        <AddressForm start={ask} app={app} options={options} hint={t("We'll send you a code to make sure the address is yours.")} initial={step.address} message={step.message} />
        {!identity && <ProviderButtons client={client} providers={options.providers} />}
        <div className="auth-links">{back}</div>
      </AuthLayout>
    );
  }
  if (step.kind === 'code') {
    return <CodeStepPage flow={flow} step={step} app={app} above={above} lead={tx("We've sent an e-mail to {address}. Enter the code from it.", { address: <strong>{step.address}</strong> })} />;
  }
  return <SignupDetails address={step.address} fixed={step.handle} app={app} options={options} client={client} identity={identity} over={over} onExpired={(message) => setStep({ kind: 'address', message, address: step.address })} />;
}

type HandleState = { handle: string; text: string; ok: boolean } | null;

interface SignupDetailsProps {
  address: string;
  fixed: string | null;
  app: string;
  options: SigninOptions | null;
  client: BoardClient;
  /** The sign-in through another service the account is made with: then no password is asked. */
  identity: SignupIdentityResponse | null;
  /** Takes an answer that ends the waiting sign-in (useSignupIdentity). */
  over: (error: unknown) => boolean;
  onExpired: (message: string) => void;
}

/** Name, handle and password (or the sign-in it is made with), after the right code. */
function SignupDetails({ address, fixed, app, options, client, identity, over, onExpired }: SignupDetailsProps) {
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
    if (!identity && password.length < PASSWORD_MIN) {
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
      await client.signUp({ handle: fixed ?? handle, name, ...(identity ? {} : { password }), ...(hash ? { terms: hash } : {}) });
      navigate('/', { replace: true });
    } catch (error) {
      if (over(error)) return setBusy(false);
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
  // A sign-in through another service is never tied to a board by its address: the person signs in
  // there and adds it.
  const message =
    taken && identity
      ? t('This address already has a board. Sign in there with your password, and add the sign-in with {name} in {place}.', { name: identity.provider.name, place: settingsPlace('sign-ins') })
      : failed
        ? mailMessage(failed, 'details', app)
        : null;

  return (
    <AuthLayout
      title={t('Create your board')}
      lead={
        // The line of the sign-in names the address the service proved.
        identity?.address
          ? t('Choose how you appear.')
          : identity
            ? tx('Your address {address} is confirmed. Now choose how you appear.', { address: <strong>{address}</strong> })
          : tx('Your address {address} is confirmed. Now choose how you appear and how you sign in.', { address: <strong>{address}</strong> })
      }
    >
      {identity && <IdentityLine identity={identity} />}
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
        {!identity && <PasswordField value={password} onChange={setPassword} label={t('Choose a password')} hint={t("At least 10 characters. You'll sign in with your e-mail address or your handle, and this password.")} />}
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
        <FormError message={message} />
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

type ForgotDone = { kind: 'password'; handle: string | null };
const forgotDone = ({ handle }: Pick<CodeVerified, 'address' | 'handle'>): ForgotDone => ({ kind: 'password', handle });

/** /forgot: the address, the code, a new password. */
export function ForgotPage({ client }: { client: BoardClient }) {
  const options = useSigninOptions(client);
  const app = options?.appName ?? '';
  const flow = useCodeFlow(client, 'reset', forgotDone);
  const { step, setStep, ask } = flow;
  const back = <BackToSignIn />;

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
    return <CodeStepPage flow={flow} step={step} app={app} lead={tx("If {address} belongs to a board here, we've sent a code to it.", { address: <strong>{step.address}</strong> })} />;
  }
  return <NewPassword handle={step.handle} app={app} client={client} onExpired={(message) => setStep({ kind: 'address', message })} />;
}

/** "Choose a new password", after the right code. */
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

/** The settings' E-mail address: the address, and adding or changing it with the password, then the code. */
export function AddressPanel({ address, appName, client, nudge }: { address: string | null; appName: string; client: BoardClient; nudge: React.ReactNode }) {
  // Back from confirming through another service: the form again, with the address typed before.
  const [back] = useState(() => confirmationFor<{ address: string }>('address')?.remember ?? null);
  const [step, setStep] = useState<DialogStep>(address && !back ? { kind: 'show' } : { kind: 'form' });
  // The field takes the focus when the form comes after a press in the panel, not when the entry opens with it.
  const opening = useRef(true);
  useEffect(() => {
    opening.current = false;
  }, []);
  const [typed, setTyped] = useState(back?.address ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const asked = usePasswordAgain(client, 'address', () => ({ address: typed }));

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const started = await client.startAddress(typed, password);
      asked.done();
      setPassword('');
      setStep({ kind: 'code', address: started.address, sent: started });
    } catch (error) {
      asked.refused(error);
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
          {asked.without ? asked.field : <PasswordField value={password} onChange={setPassword} label={t('Your password')} hint={t("To check that it's you.")} />}
          <FormError message={failed ? mailMessage(failed, 'account', appName) : null} />
          <div className="entry-actions">
            {address && (
              <button type="button" className="button" onClick={() => setStep({ kind: 'show' })}>
                {t('Cancel')}
              </button>
            )}
            <button type="submit" className="button button-primary" disabled={busy || (asked.without && !asked.ready(''))}>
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
          again={async () => setStep({ kind: 'form', message: asked.without ? t('Confirm again for a new code.') : t('Enter your password again for a new code.') })}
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
