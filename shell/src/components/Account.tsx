// Server mode only: signing in, accepting an invite, setting a new password from a reset link, the
// account menu, and the settings' Time zone. A local hub never shows any of this. Signing in takes an
// address or a handle; the screens of addresses and codes are in Mail.tsx.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { GALLERY_REPOSITORY_URL, SOURCE_REPOSITORY_URL, type AccountUser, type LinkInfo, type StorageResponse } from '@tilee/hub/shared';
import { browserTimeZone, errorSentence, HubError, justDeleted, UnreachableError, type BoardClient } from '../client.ts';
import { handlesFromName } from '../handle-from-name.ts';
import { linkTo, navigate } from '../hooks.ts';
import { formatDate, formatFixed, formatNumber, t, tx } from '../i18n/index.ts';
import { toldText } from '../i18n/said.ts';
import { BoardMark, ClockIcon, HelpIcon, MoreIcon, PlayIcon, SettingsIcon, SignOutIcon, SpinnerIcon, SwitchIcon } from './icons.tsx';
import { MenuPopover, type MoreEntry } from './Chrome.tsx';
import { HELP_PATH, HelpMark, PageFoot, useServerOptions } from './Foot.tsx';
import { boardsLeft, InviteWithAddress, knownAppName, noBoardLeft, useSigninOptions } from './Mail.tsx';
import { PasskeySignIn } from './Passkeys.tsx';
import { IdentityGone, IdentityLine, ProviderButtons, signinFailureText, useSigninFailure, useSignupIdentity } from './SignIns.tsx';
import { TermsBox, termsChanged, termsRefused, useAsksTerms, useTermsHash } from './Terms.tsx';
import { SampleBoard } from './SampleBoard.tsx';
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

/**
 * `more` stands under all of it, in the page's whole width: the tiles to try of the sign-in page.
 * `sample`: a page a person arrives on, whose panel shows a small board (SampleBoard.tsx).
 */
export function AuthLayout({ title, lead, children, wide = false, sample = false, more }: { title: string; lead?: React.ReactNode; children: React.ReactNode; wide?: boolean; sample?: boolean; more?: React.ReactNode }) {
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
              <HelpMark />
            </div>
            {/* What this is, in one sentence; the help says more. */}
            <p className="auth-text">{t('Small apps for you and the people around you, built by your own AI.')}</p>
            {sample && <SampleBoard />}
            <RepositoryLinks className="auth-links" />
          </aside>
          <main className={wide ? 'auth-card auth-card-wide' : 'auth-card'}>
            <h1 className="auth-title">{title}</h1>
            {lead && <p className="auth-lead">{lead}</p>}
            {children}
          </main>
        </div>
        {/* On narrow screens the panel is a strip above the form, and its links stand under the card. */}
        <RepositoryLinks className="auth-links auth-links-below" />
      </div>
      {/* On narrow screens the panel's "?" stands at the page's corner. */}
      <HelpMark corner className="auth-help-below" />
      {/* The server's links and, as none of these pages has a session, the language switch. */}
      <PageFoot language />
      {more}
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

/**
 * `tiles` is what a visitor can try under the form (StartersToTry.tsx), shown only where anyone may
 * register; the page that shows this one gives it where no task waits for the sign-in.
 */
export function SignInPage({ client, tiles }: { client: BoardClient; tiles?: React.ReactNode }) {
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
  // Changes of a tile that still waited for the hub when the session ended.
  const [unsaved] = useState(() => client.getState().editNotice);
  return (
    <AuthLayout title={t('Sign in')} lead={t('to your board')} sample more={options?.registration === 'open' ? tiles : undefined}>
      {deleted && (
        <p className="dialog-notice" role="status" data-testid="account-deleted">
          {t('Your account @{handle} was deleted.', { handle: deleted })}
        </p>
      )}
      {unsaved && (
        <p className="dialog-notice" role="alert" data-testid="changes-lost">
          {toldText(unsaved.message)}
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
        // How many boards are left, under "Create a board", when few are; with none left, only that.
        options.accountsLeft === 0 ? (
          <p className="auth-note" data-testid="accounts-left">
            {noBoardLeft()}
          </p>
        ) : (
          <div className="auth-join">
            <p className="auth-note">{t('New here? Your board starts with ready-made tiles, which need no AI.')}</p>
            <a className="button button-block" href="/signup" onClick={linkTo('/signup')}>
              {t('Create a board')}
            </a>
            {boardsLeft(options.accountsLeft) && (
              <p className="auth-note" data-testid="accounts-left">
                {boardsLeft(options.accountsLeft)}
              </p>
            )}
          </div>
        )
      ) : (
        <p className="auth-note">{t('There is no sign-up here. To join, ask the person who runs this board for an invite.')}</p>
      )}
      {/* Where anyone may register, the gallery shows a visitor what they can build. */}
      {options?.registration === 'open' && (
        <p className="auth-note">
          <a className="auth-link" href="/gallery" onClick={linkTo('/gallery')}>
            {t('See what you can build')}
          </a>
        </p>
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
  // The handle the person typed; until then the one suggested from their name.
  const [typedHandle, setHandle] = useState<string | null>(null);
  const [name, setName] = useState('');
  const handle = typedHandle ?? handlesFromName(name)[0] ?? '';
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
      sample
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

// --- the bar's menu --------------------------------------------------------------------------

/** Ends the session in this browser and leaves for the sign-in page. */
async function signOutHere(client: BoardClient): Promise<void> {
  try {
    await client.signOut();
  } finally {
    navigate('/', { replace: true });
  }
}

interface AccountMenuProps {
  /** The person signed in; null on a board without accounts, whose bar has a "…" button with the same menu. */
  user: string | null;
  me: AccountUser | null;
  client: BoardClient;
  /** What belongs to the page the bar is on (Arrange, a folder's Rename…), first. */
  page?: readonly MoreEntry[];
  /** Opens the settings window. */
  onSettings?: () => void;
  /** Shows the First steps card on the board; only on the person's own board. */
  onFirstSteps?: () => void;
  /** While the session acts for a page account: the person signed in. */
  actor?: AccountUser | null;
}

/**
 * The bar's one menu, behind the person's initials (or, on a board without accounts, a "…"): what
 * belongs to the page, then the help, then the person, in groups with a hairline between them.
 * Arrow up and down, Home and End move through the entries; Escape gives the focus back to the button.
 */
export function AccountMenu({ user, me, client, page = [], onSettings, onFirstSteps, actor = null }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const closeAndReturn = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  const name = user === null ? null : (me?.name ?? user);
  const help: MoreEntry = { key: 'help', label: t('Help'), icon: <HelpIcon size={14} />, href: HELP_PATH };
  const steps: MoreEntry[] = onFirstSteps && !actor ? [{ key: 'first-steps', label: t('First steps'), icon: <PlayIcon size={14} />, onSelect: onFirstSteps }] : [];
  const person: MoreEntry[] =
    user === null
      ? []
      : [
          ...(onSettings ? [{ key: 'settings', label: t('Settings'), icon: <SettingsIcon size={14} />, onSelect: onSettings }] : []),
          ...(actor
            ? [
                {
                  key: 'back',
                  label: t('Back to your own board'),
                  icon: <SwitchIcon size={14} />,
                  disabled: busy,
                  stays: true,
                  onSelect: () => {
                    setBusy(true);
                    void client.actAs(null).catch(() => setBusy(false));
                  },
                },
              ]
            : []),
          {
            key: 'sign-out',
            label: t('Sign out'),
            icon: <SignOutIcon size={14} />,
            disabled: busy,
            stays: true,
            onSelect: () => {
              setBusy(true);
              void signOutHere(client).catch(() => undefined).finally(() => setBusy(false));
            },
          },
        ];
  const groups = [page, [help, ...steps], person].filter((group) => group.length > 0);
  const label = name === null ? t('More') : actor ? t('Account: {name}, a page account (you are {actor})', { name, actor: actor.name }) : t('Account: {name}', { name });
  return (
    <div className="account">
      <button
        ref={button}
        type="button"
        className={name === null ? 'button account-more' : 'account-button'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={name ?? label}
        data-acting={actor ? '' : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {name === null ? (
          <MoreIcon size={16} />
        ) : (
          <span className={actor ? 'avatar avatar-square' : 'avatar'} aria-hidden="true">
            {initials(name)}
          </span>
        )}
      </button>
      {open && <AccountPopover ref={ref} name={name} user={user} actor={actor} groups={groups} onClose={close} onEscape={closeAndReturn} />}
    </div>
  );
}

interface PopoverProps {
  ref: React.RefObject<HTMLDivElement | null>;
  /** The person's name and handle, in the menu's head; null on a board without accounts. */
  name: string | null;
  user: string | null;
  actor: AccountUser | null;
  groups: readonly (readonly MoreEntry[])[];
  onClose: () => void;
  onEscape: () => void;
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

/** From this share of its limit, a storage line shows in the settings' list. */
const NEAR_LIMIT = 0.8;

/**
 * The lines of how much the tiles' data and the workspace take, under the settings' Data: each only
 * near its limit or over it; the Database entry shows the workspace's in full.
 */
export function StorageNote({ storage }: { storage: StorageResponse }) {
  const data = storage.used >= storage.limit * NEAR_LIMIT;
  const space = storage.workspace;
  const workspace = space !== null && (space.over || space.files + space.database >= space.limit * NEAR_LIMIT);
  if (!data && !workspace) return null;
  return (
    <div className="settings-storage">
      {data && (
        <p className="menu-storage" data-testid="storage" title={t('The data your tiles keep on this server, of what it keeps for you')}>
          {t('Tile data: {used} of {limit}', { used: megabytes(storage.used), limit: megabytes(storage.limit) })}
        </p>
      )}
      {workspace && storage.workspace && (
        <p className="menu-storage" data-testid="workspace-usage" data-over={storage.workspace.over ? '' : undefined} title={t("Your workspace's files and database together, of its allowance")}>
          {storage.workspace.databasePresent === false
            ? t('Files: {used} of {limit} (no database yet)', { used: sizeText(storage.workspace.files), limit: sizeText(storage.workspace.limit) })
            : t('Files and database: {used} of {limit}', { used: sizeText(storage.workspace.files + storage.workspace.database), limit: sizeText(storage.workspace.limit) })}
        </p>
      )}
    </div>
  );
}

function AccountPopover({ ref, name, user, actor, groups, onClose, onEscape }: PopoverProps) {
  return (
    <MenuPopover ref={ref} label={name === null ? t('More') : t('Account')} className="account-menu" toggle=".account > button" groups={groups} onClose={onClose} onEscape={onEscape}>
      {name !== null && (
        <div className="menu-head">
          <p className="menu-name">{name}</p>
          <p className="menu-handle">{actor ? t('@{handle} · page account', { handle: user ?? '' }) : `@${user}`}</p>
          {actor && <p className="menu-actor">{tx('You are {name} {handle}', { name: actor.name, handle: <span className="menu-actor-handle">@{actor.id}</span> })}</p>}
        </div>
      )}
    </MenuPopover>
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

/** The settings' Sign out: the same act as the account menu's, where a search for "log out" finds it. */
export function SignOutPanel({ client }: { client: BoardClient }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="settings-body">
      <div className="settings-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void signOutHere(client).catch(() => undefined).finally(() => setBusy(false));
          }}
        >
          {busy && <SpinnerIcon size={13} />}
          {t('Sign out')}
        </button>
      </div>
    </div>
  );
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
