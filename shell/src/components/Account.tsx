// Server mode only: signing in, accepting an invite, setting a new password from a reset link, the
// account menu, and the settings' Time zone. A local hub never shows any of this. Signing in takes an
// address or a handle; the screens of addresses and codes are in Mail.tsx.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { GALLERY_REPOSITORY_URL, SOURCE_REPOSITORY_URL, type AccountUser, type LinkInfo, type StorageResponse } from '@tilee/hub/shared';
import { browserTimeZone, errorSentence, HubError, justDeleted, UnreachableError, type BoardClient } from '../client.ts';
import { linkTo, navigate, useDismiss } from '../hooks.ts';
import { formatDate, formatFixed, formatNumber, t, tx } from '../i18n/index.ts';
import { BoardMark, ClockIcon, HelpIcon, PlayIcon, SettingsIcon, SignOutIcon, SpinnerIcon, SwitchIcon } from './icons.tsx';
import { HELP_PATH, PageFoot, useServerOptions } from './Foot.tsx';
import { boardsLeft, InviteWithAddress, knownAppName, noBoardLeft, useSigninOptions } from './Mail.tsx';
import { PasskeySignIn } from './Passkeys.tsx';
import { IdentityGone, IdentityLine, ProviderButtons, signinFailureText, useSigninFailure, useSignupIdentity } from './SignIns.tsx';
import { TermsBox, termsChanged, termsRefused, useAsksTerms, useTermsHash } from './Terms.tsx';
import { initials } from './people.ts';

const HANDLE_PATTERN = '[a-z0-9][a-z0-9_\\-]{0,39}';
const PASSWORD_MIN = 10;

/** A password shorter than the hub takes, found before anything is sent. */
const PASSWORD_TOO_SHORT = 'password_too_short';

export function messageFor(error: unknown): string {
  if (error instanceof UnreachableError) return t('The server is restarting. Try again in a moment.');
  if (error instanceof HubError) {
    switch (error.code) {
      case 'bad_credentials':
        return t("That handle and password don't match.");
      case 'too_many_attempts':
        // Two limits: per address, and per handle and address.
        return t('Too many attempts from here. Wait 15 minutes, then try again.');
      case 'busy':
        // At most two passwords are checked at once; a moment later there is room again.
        return t('The server is busy checking other sign-ins. Try again in a moment.');
      case 'handle_taken':
        return t('That handle is taken. Pick another one.');
      case 'handle_mismatch':
        return t('This invite is for a different handle.');
      // The server takes no new accounts, or has no room for one.
      case 'registration_closed':
        return t("New boards can't be made on this server right now. Ask the person who sent you the link.");
      case 'no_places_left':
        return t("There's no room for a new board on this server right now. Ask the person who sent you the link.");
      case PASSWORD_TOO_SHORT:
        return t('The password must have at least {n} characters.', { n: PASSWORD_MIN });
    }
  }
  // The page's sentence for any other code, else the hub's message.
  return errorSentence(error);
}

export function AuthLayout({ title, lead, children, wide = false }: { title: string; lead?: React.ReactNode; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className="auth-page">
      <div className="auth-column">
        <div className={wide ? 'auth-shell auth-shell-wide' : 'auth-shell'}>
          <aside className="auth-aside">
            <div className="auth-brand">
              <BoardMark size={26} />
              <span className="auth-brand-name">{knownAppName()}</span>
              <a className="auth-help" href={HELP_PATH} onClick={linkTo(HELP_PATH)} aria-label={t('Help')} title={t('Help')}>
                <span aria-hidden="true">?</span>
              </a>
            </div>
            <div className="auth-about">
              <div className="auth-specimen">
                <p className="auth-kicker">{t('Personal living board')}</p>
                <p className="auth-text">{t('Your agent builds small, durable instruments for your day and clears what is temporary when it passes.')}</p>
              </div>
              {/* role="list": Safari leaves a list without its markers out of the list semantics. */}
              <ul className="auth-points" role="list">
                <li>{t('Ready-made tiles work without any AI.')}</li>
                <li>{t('Your own agent builds new tiles the way you want them.')}</li>
                <li>{t('Tiles keep themselves current with small scripts, not with AI.')}</li>
                <li>{t('Share a single tile instead of your whole board.')}</li>
                <li>{t('Open source, and yours to run on your own server.')}</li>
              </ul>
            </div>
            <RepositoryLinks className="auth-links" />
          </aside>
          <main className={wide ? 'auth-card auth-card-wide' : 'auth-card'}>
            <span className="auth-mark" aria-hidden="true">
              <BoardMark size={22} />
            </span>
            <h1 className="auth-title">{title}</h1>
            {lead && <p className="auth-lead">{lead}</p>}
            {children}
          </main>
        </div>
        {/* Where the panel is not shown (narrow screens), its links stand under the card. */}
        <RepositoryLinks className="auth-links auth-links-below" />
      </div>
      {/* The server's links and, as none of these pages has a session, the language switch. */}
      <PageFoot language />
    </div>
  );
}

/** The product's source and its gallery, each opened in a new tab. */
function RepositoryLinks({ className }: { className: string }) {
  return (
    <div className={className}>
      <a href={SOURCE_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
        {t('Source on GitHub')}
      </a>
      <a href={GALLERY_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
        {t('Gallery on GitHub')}
      </a>
    </div>
  );
}

export function SubmitButton({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button type="submit" className="button button-primary button-block" disabled={busy} aria-busy={busy}>
      {busy && <SpinnerIcon size={14} />}
      {children}
    </button>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="form-error" role="alert">
      {message}
    </p>
  );
}

/**
 * Runs a form submission with a busy state and an error message, in the page's language as it is
 * now. An action that answers `false` went nowhere: the form is there again, without an error.
 */
function useSubmit(action: () => Promise<void | false>, message: (error: unknown) => string = messageFor) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const clear = useCallback(() => setFailed(null), []);
  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      if ((await action()) === false) setBusy(false);
    } catch (failure) {
      setFailed({ error: failure });
      setBusy(false);
    }
  };
  return { busy, error: failed ? message(failed.error) : null, failure: failed?.error ?? null, onSubmit, clear };
}

// --- sign in -------------------------------------------------------------------------------

export function SignInPage({ client }: { client: BoardClient }) {
  // An address or a handle once some account has an address.
  const options = useSigninOptions(client);
  const addresses = options?.addresses ?? false;
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  // Where the server has passkeys on, they are always offered.
  const passkeys = options?.passkeys === true;
  const { busy, error, onSubmit } = useSubmit(
    () => client.signIn(handle, password, passkeys),
    (failure) => (addresses && failure instanceof HubError && failure.code === 'bad_credentials' ? t("That address or handle and that password don't match.") : messageFor(failure)),
  );

  // Right after this page deleted the account, the sign-in page says so, once.
  const [deleted] = useState(justDeleted);
  // A sign-in through another service that failed there, once.
  const [failure] = useSigninFailure();
  return (
    <AuthLayout title={t('Sign in')} lead={t('to your board')}>
      {deleted && (
        <p className="dialog-notice" role="status" data-testid="account-deleted">
          {t('Your account @{handle} was deleted.', { handle: deleted })}
        </p>
      )}
      {failure && options && (
        <p className="dialog-notice" role="alert" data-testid="signin-failure">
          {signinFailureText(failure, options.registration)}
        </p>
      )}
      <form className="auth-form" onSubmit={(e) => void onSubmit(e)} noValidate>
        <label className="field">
          <span className="field-label">{addresses ? t('E-mail address or handle') : t('Handle')}</span>
          <input
            className="input"
            name="handle"
            // The browser's passkeys in this field's autofill, only where the server has them on.
            autoComplete={passkeys ? 'username webauthn' : 'username'}
            autoCapitalize="none"
            spellCheck={false}
            required
            autoFocus
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">{t('Password')}</span>
          <input
            className="input"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <FormError message={error} />
        <SubmitButton busy={busy}>{t('Sign in')}</SubmitButton>
      </form>
      {passkeys && <PasskeySignIn client={client} disabled={busy} />}
      <ProviderButtons client={client} providers={options?.providers} divider={!passkeys} disabled={busy} />
      {options && (
        <div className="auth-links">
          {options.codes ? (
            <a className="auth-link" href="/forgot" onClick={linkTo('/forgot')}>
              {t('Forgot your password?')}
            </a>
          ) : (
            <button type="button" className="link-button" aria-expanded={forgot} onClick={() => setForgot(true)}>
              {t('Forgot your password?')}
            </button>
          )}
        </div>
      )}
      {forgot && options && (
        <p className="auth-note" role="status">
          {t('To set a new password, ask the person who runs {app} for a link.', { app: options.appName })}
        </p>
      )}
      {options?.registration === 'open' && options.codes ? (
        // How many boards are left, under "Create a board"; with none left, only that.
        options.accountsLeft === 0 ? (
          <p className="auth-note" data-testid="accounts-left">
            {noBoardLeft()}
          </p>
        ) : (
          <p className="auth-note">
            {t('New here?')}{' '}
            <a className="auth-link" href="/signup" onClick={linkTo('/signup')}>
              {t('Create a board')}
            </a>
            {options.accountsLeft !== null && (
              <span className="auth-note-line" data-testid="accounts-left">
                {boardsLeft(options.accountsLeft)}
              </span>
            )}
          </p>
        )
      ) : (
        <p className="auth-note">{t('There is no sign-up here. To join, ask the person who runs this board for an invite.')}</p>
      )}
    </AuthLayout>
  );
}

// --- invite and reset links ----------------------------------------------------------------

type LinkState = { kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; info: LinkInfo };

function useLinkInfo(load: () => Promise<LinkInfo>, code: string): LinkState {
  const [state, setState] = useState<LinkState>({ kind: 'loading' });
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let active = true;
    setState({ kind: 'loading' });
    loadRef.current().then(
      (info) => active && setState({ kind: 'ready', info }),
      (error: unknown) => active && setState({ kind: 'error', error }),
    );
    return () => {
      active = false;
    };
  }, [code]);
  return state;
}

function LinkUnusable({ title, text }: { title: string; text: string }) {
  return (
    <AuthLayout title={title} lead={text}>
      <a className="button button-block" href="/" onClick={(e) => (e.preventDefault(), navigate('/', { replace: true }))}>
        {t('Go to sign in')}
      </a>
    </AuthLayout>
  );
}

export function PasswordField({ value, onChange, label = t('Password'), hint = t('At least {n} characters.', { n: PASSWORD_MIN }), autoFocus = false }: { value: string; onChange: (v: string) => void; label?: string; hint?: string; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        className="input"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN}
        required
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="field-hint">{hint}</span>
    </label>
  );
}

export function InvitePage({ code, client }: { code: string; client: BoardClient }) {
  const link = useLinkInfo(() => client.inviteInfo(code), code);
  // Back from another service (`?with=`): the account is made with that sign-in, without a password.
  const { identity: waiting, over } = useSignupIdentity(client);
  const identity = waiting.kind === 'ready' ? waiting.identity : null;
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  // The box, where the server has terms of use; never ticked beforehand.
  const [accepted, setAccepted] = useState(false);
  const options = useServerOptions();
  const fixed = link.kind === 'ready' ? link.info.handle : null;
  const { busy, error, failure, onSubmit, clear } = useSubmit(async () => {
    if (!identity && password.length < PASSWORD_MIN) throw new HubError(PASSWORD_TOO_SHORT, PASSWORD_TOO_SHORT, 400);
    if (terms && !accepted) throw termsRefused();
    const hash = terms ? await shownTerms.current() : undefined;
    try {
      await client.acceptInvite(code, { handle: fixed ?? handle, name, ...(identity ? {} : { password }), ...(hash ? { terms: hash } : {}) });
    } catch (failure) {
      // The waiting sign-in is over: the ordinary page says to start again; what was typed stays.
      if (over(failure)) return false;
      // The server has another text of the terms now: the page takes it, the box is to be ticked
      // again for it, and the sentence says why; everything typed stays.
      if (termsChanged(failure)) {
        shownTerms.reload();
        setAccepted(false);
      }
      throw failure;
    }
    navigate('/', { replace: true });
  });
  const terms = useAsksTerms(options, failure);
  const shownTerms = useTermsHash(client, terms);
  useEffect(() => clear(), [handle, name, password, clear]);
  // The refusal stays until the box is ticked, which is what it asks for.
  useEffect(() => {
    if (accepted) clear();
  }, [accepted, clear]);

  if (link.kind === 'loading' || waiting.kind === 'loading') return <AuthLayout title={t('Checking your invitation…')}>{null}</AuthLayout>;
  if (link.kind === 'error') return <LinkUnusable title={t('Something went wrong')} text={messageFor(link.error)} />;
  if (!link.info.valid) {
    return <LinkUnusable title={t("This invitation doesn't work")} text={t('It may have been used already, withdrawn, or it ran out. Ask the person who sent it for a new one.')} />;
  }
  // While mail is set up, the address and its code come first.
  if (link.info.address) return <InviteWithAddress code={code} fixed={fixed} client={client} identity={waiting} over={over} />;

  // Without mail: the name, the handle and a password (or the sign-in it is made with) on one screen.
  return (
    <AuthLayout
      title={t("You're invited")}
      lead={identity ? t('Choose your name and your handle. Your board is yours alone until you share something.') : t('Choose your name, your handle and a password. Your board is yours alone until you share something.')}
    >
      {waiting.kind === 'gone' && <IdentityGone message={waiting.message} />}
      {identity && <IdentityLine identity={identity} />}
      <form className="auth-form" onSubmit={(e) => void onSubmit(e)} noValidate>
        <label className="field">
          <span className="field-label">{t('Your name')}</span>
          <input className="input" name="name" autoComplete="name" maxLength={40} required value={name} onChange={(e) => setName(e.target.value)} />
          <span className="field-hint">{t('People you share with see it. Up to 40 characters, without “@” or brackets.')}</span>
        </label>
        <label className="field">
          <span className="field-label">{t('Your handle')}</span>
          <input
            className="input"
            name="handle"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            pattern={HANDLE_PATTERN}
            maxLength={40}
            required
            readOnly={fixed !== null}
            value={fixed ?? handle}
            onChange={(e) => setHandle(e.target.value.toLowerCase())}
          />
          <span className="field-hint">
            {fixed !== null
              ? t('Set by your invitation. Your public name here, in the address of your page and next to everything you share.')
              : t("Your public name here, in the address of your page and next to everything you share. Lowercase letters, digits, - and _. It can't be changed later.")}
          </span>
        </label>
        {!identity && <PasswordField value={password} onChange={setPassword} hint={t("At least 10 characters. You'll sign in with your handle and this password.")} />}
        {terms && <TermsBox checked={accepted} onChange={setAccepted} />}
        <FormError message={error} />
        <SubmitButton busy={busy}>{t('Create my board')}</SubmitButton>
      </form>
      {!identity && <ProviderButtons client={client} providers={options?.providers} invite={code} />}
    </AuthLayout>
  );
}

export function ResetPage({ code, client }: { code: string; client: BoardClient }) {
  const link = useLinkInfo(() => client.resetInfo(code), code);
  const [password, setPassword] = useState('');
  const { busy, error, onSubmit } = useSubmit(async () => {
    if (password.length < PASSWORD_MIN) throw new HubError(PASSWORD_TOO_SHORT, PASSWORD_TOO_SHORT, 400);
    await client.resetPassword(code, password);
    navigate('/', { replace: true });
  });

  if (link.kind === 'loading') return <AuthLayout title={t('Checking your link…')}>{null}</AuthLayout>;
  if (link.kind === 'error') return <LinkUnusable title={t('Something went wrong')} text={messageFor(link.error)} />;
  if (!link.info.valid) {
    return <LinkUnusable title={t("This link doesn't work")} text={t('It may have been used already, or it expired. Ask for a new one.')} />;
  }

  return (
    <AuthLayout title={t('Set a new password')} lead={tx('for {handle}. You will be signed out everywhere else.', { handle: <strong>@{link.info.handle}</strong> })}>
      <form className="auth-form" onSubmit={(e) => void onSubmit(e)} noValidate>
        <input type="text" name="username" autoComplete="username" value={link.info.handle ?? ''} readOnly hidden />
        <PasswordField value={password} onChange={setPassword} label={t('New password')} />
        <FormError message={error} />
        <SubmitButton busy={busy}>{t('Set password and sign in')}</SubmitButton>
      </form>
    </AuthLayout>
  );
}

// --- account menu --------------------------------------------------------------------------

interface AccountMenuProps {
  user: string;
  me: AccountUser | null;
  client: BoardClient;
  /** Opens the settings window. */
  onSettings: () => void;
  /** The hint to add an e-mail address is waiting in the settings: "Settings" is marked. */
  nudge: boolean;
  /** Shows the First steps card on the board; only on the person's own board. */
  onFirstSteps?: () => void;
  /** While the session acts for a page account: the person signed in. */
  actor?: AccountUser | null;
}

export function AccountMenu({ user, me, client, onSettings, nudge, onFirstSteps, actor = null }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const name = me?.name ?? user;
  return (
    <div className="account">
      <button
        type="button"
        className="account-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={actor ? t('Account: {name}, a page account (you are {actor})', { name, actor: actor.name }) : t('Account: {name}', { name })}
        title={name}
        data-acting={actor ? '' : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={actor ? 'avatar avatar-square' : 'avatar'} aria-hidden="true">
          {initials(name)}
        </span>
      </button>
      {open && (
        <AccountPopover
          ref={ref}
          name={name}
          user={user}
          busy={busy}
          onClose={close}
          onSettings={onSettings}
          nudge={nudge}
          onFirstSteps={actor ? undefined : onFirstSteps}
          actor={actor}
          client={client}
          onBack={() => {
            setBusy(true);
            void client.actAs(null).catch(() => setBusy(false));
          }}
          onSignOut={() => {
            setBusy(true);
            void client.signOut().finally(() => {
              setBusy(false);
              navigate('/', { replace: true });
            });
          }}
        />
      )}
    </div>
  );
}

interface PopoverProps {
  ref: React.RefObject<HTMLDivElement | null>;
  name: string;
  user: string;
  busy: boolean;
  onClose: () => void;
  onSignOut: () => void;
  onSettings: () => void;
  nudge: boolean;
  onFirstSteps?: () => void;
  actor: AccountUser | null;
  onBack: () => void;
  client: BoardClient;
}

/** A whole number as Math.round writes it, in the page's digits: no grouping. */
function whole(value: number): string {
  return formatNumber(Math.round(value), { useGrouping: false });
}

/** "3.2 MB", "180 MB" ("3,2 MB" in German): how much widget data takes, for one line of the settings. */
function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? formatFixed(mb, 1) : whole(mb)} MB`;
}

/** "48 KB", "640 MB", "1.2 GB", "8 GB": the file space, the database and its tables. */
export function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${whole(Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024)))} KB`;
  const gb = bytes / 1024 ** 3;
  if (gb < 1) return megabytes(bytes);
  return `${gb < 10 && !Number.isInteger(gb) ? formatFixed(gb, 1) : whole(gb)} GB`;
}

/** How much of its limits the account's data takes, read once while `active`; null until known. */
export function useStorage(client: BoardClient, active = true): StorageResponse | null {
  const [storage, setStorage] = useState<StorageResponse | null>(null);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void client.storage().then((answer) => current && setStorage(answer));
    return () => {
      current = false;
    };
  }, [client, active]);
  return storage;
}

/** The lines of how much the tiles' data and the workspace take, under the settings' Data. */
export function StorageNote({ storage }: { storage: StorageResponse }) {
  return (
    <div className="settings-storage">
      <p className="menu-storage" data-testid="storage" title={t('The data your tiles keep on this server, of what it keeps for you')}>
        {t('Tile data: {used} of {limit}', { used: megabytes(storage.used), limit: megabytes(storage.limit) })}
      </p>
      {storage.workspace && (
        <p className="menu-storage" data-testid="workspace-usage" data-over={storage.workspace.over ? '' : undefined} title={t("Your workspace's files and database together, of its allowance")}>
          {storage.workspace.databasePresent === false
            ? t('Files: {used} of {limit} (no database yet)', { used: sizeText(storage.workspace.files), limit: sizeText(storage.workspace.limit) })
            : t('Files and database: {used} of {limit}', { used: sizeText(storage.workspace.files + storage.workspace.database), limit: sizeText(storage.workspace.limit) })}
          {storage.workspace.over && <span className="menu-storage-over">{t('Over the allowance: scripts that write files and jobs wait until you make room.')}</span>}
        </p>
      )}
    </div>
  );
}

/** A mark beside an entry that asks for the person's attention, said to a screen reader. */
export function AttentionMark({ testId }: { testId?: string }) {
  return (
    <span className="attention-mark" data-testid={testId}>
      <span className="sr-only">{t('Needs your attention')}</span>
    </span>
  );
}

/**
 * The account menu: the head, then "Settings", "First steps", "Help" and "Sign out". The operator's
 * texts are in the board's foot (Foot.tsx).
 * Every setting is in the settings window, which lists them all. Arrow up and down, Home and End
 * move through the entries.
 */
function AccountPopover({ ref, name, user, busy, onClose, onSignOut, onSettings, nudge, onFirstSteps, actor, onBack, client }: PopoverProps) {
  // Over the workspace's allowance: "Settings" is marked, as the entry in the window is.
  const storage = useStorage(client);
  const attention = nudge || storage?.workspace?.over === true;
  useDismiss(ref, onClose, '.account-button');
  useEffect(() => ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus(), [ref]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const menu = ref.current;
    if (!menu) return;
    const shown = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter((el) => !(el instanceof HTMLButtonElement && el.disabled));
    const current = document.activeElement instanceof HTMLElement ? shown.indexOf(document.activeElement) : -1;
    const move = (to: number) => {
      event.preventDefault();
      shown[(to + shown.length) % shown.length]?.focus();
    };
    if (event.key === 'ArrowDown') move(current + 1);
    else if (event.key === 'ArrowUp') move(current < 0 ? -1 : current - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(-1);
  };

  return (
    <div className="menu account-menu" role="menu" aria-label={t('Account')} ref={ref} onKeyDown={onKeyDown}>
      <div className="menu-head">
        <p className="menu-name">{name}</p>
        <p className="menu-handle">{actor ? t('@{handle} · page account', { handle: user }) : `@${user}`}</p>
        {actor && <p className="menu-actor">{tx('You are {name} {handle}', { name: actor.name, handle: <span className="menu-actor-handle">@{actor.id}</span> })}</p>}
      </div>
      {actor && (
        <button type="button" role="menuitem" className="menu-item" onClick={onBack} disabled={busy}>
          <SwitchIcon size={14} />
          {t('Back to your own board')}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className="menu-item"
        onClick={() => {
          onClose();
          onSettings();
        }}
      >
        <SettingsIcon size={14} />
        <span className="menu-item-name">{t('Settings')}</span>
        {attention && <AttentionMark testId="settings-mark" />}
      </button>
      {onFirstSteps && (
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => {
            onClose();
            onFirstSteps();
          }}
        >
          <PlayIcon size={14} />
          {t('First steps')}
        </button>
      )}
      <hr className="menu-divider" role="separator" />
      {/* Opened inside the page, which keeps the account's language, as from the foot. */}
      <a
        role="menuitem"
        className="menu-item"
        href={HELP_PATH}
        data-testid="menu-help"
        onClick={(event) => {
          linkTo(HELP_PATH)(event);
          onClose();
        }}
      >
        <HelpIcon size={14} />
        {t('Help')}
      </a>
      <hr className="menu-divider" role="separator" />
      <button type="button" role="menuitem" className="menu-item" onClick={onSignOut} disabled={busy}>
        <SignOutIcon size={14} />
        {t('Sign out')}
      </button>
    </div>
  );
}

// --- the time zone ---------------------------------------------------

/** "Europe/Berlin" reads as "Berlin", beside the entry in the settings; the full name is in the entry. */
export function zoneLabel(timezone: string): string {
  return (timezone.split('/').at(-1) ?? timezone).replace(/_/g, ' ');
}

function timeZones(current: string | null): string[] {
  let zones: string[];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  const all = new Set(['UTC', ...zones]);
  if (current) all.add(current);
  const device = browserTimeZone();
  if (device) all.add(device);
  return [...all].sort((a, b) => (a === 'UTC' ? -1 : b === 'UTC' ? 1 : a.localeCompare(b)));
}

function clockIn(timezone: string): string {
  try {
    return formatDate(new Date(), { timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

/** The settings' Time zone: the account's, which routines that run at a time of day keep. */
export function TimezonePanel({ timezone, client }: { timezone: string | null; client: BoardClient }) {
  const device = browserTimeZone();
  const [value, setValue] = useState(timezone ?? device ?? 'UTC');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const zones = timeZones(timezone);
  const id = useId();

  const save = async () => {
    setBusy(true);
    setFailed(null);
    setSaved(false);
    try {
      await client.setTimezone(value);
      setSaved(true);
    } catch (failure) {
      setFailed({ error: failure });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="settings-body timezone-panel"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="field">
        <span className="field-label">{t('Time zone')}</span>
        <select
          className="input"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setSaved(false);
          }}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
        <span className="field-hint">{t('It is {time} there now.', { time: clockIn(value) })}</span>
      </label>
      {device && device !== value && (
        <button
          type="button"
          className="button button-small timezone-device"
          onClick={() => {
            setValue(device);
            setSaved(false);
          }}
        >
          <ClockIcon size={12} />
          {t("Use this device's: {zone}", { zone: device.replace(/_/g, ' ') })}
        </button>
      )}
      <FormError message={failed ? messageFor(failed.error) : null} />
      <div className="entry-actions">
        <button type="submit" className="button button-primary" disabled={busy || value === timezone} aria-describedby={id}>
          {busy && <SpinnerIcon size={13} />}
          {t('Save')}
        </button>
        <span className="field-hint" id={id} role="status">
          {saved ? t('Saved.') : ''}
        </span>
      </div>
    </form>
  );
}
