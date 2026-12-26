// Server mode, MAILBOXES: the mailbox in the settings, a sibling of the secrets. The vendor's own
// way comes first, from a fixed table by the agents signed in in this workspace: Claude Code brings
// mail with the person's account; the others bring none. Then what is connected (the server and since
// when), "Test", "Remove", and the form: a provider's preset fills the server, the user name and the
// app password are sealed here for the runner that is connected now, and the password leaves the
// page's memory once it is sealed. It is never shown again: no field is ever filled with it.

import { useEffect, useId, useState } from 'react';
import { agentOf, agents } from '../agents/index.ts';
import { useKept } from '../server/index.ts';
import { AGENT_NAMES, AGENT_SERVICES, MAIL_SERVER_PATTERN, type AgentName, type MailboxAnswer, type MailboxResponse } from '../shared/index.ts';
import { canReach, mailboxErrorText, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { WithHint } from './Hint.tsx';
import { CheckIcon, MailIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { LoadingRows } from './Skeleton.tsx';
import { useWaking, waitingWord } from './Waking.tsx';
import { useUnsaved } from './settings-foot.tsx';

/** claude.ai's page of connectors, where Claude Code's mail and calendar are connected. */
const CLAUDE_CONNECTORS = 'https://claude.ai/settings/connectors';

/** The agents whose vendor brings the person's mail with their account. */
const VENDOR_MAIL: Readonly<Record<AgentName, boolean>> = {
  claude: true,
  codex: false,
  grok: false,
  antigravity: false,
  copilot: false,
  opencode: false,
};

/**
 * A provider's preset: the server it fills, where its app password is made, if it needs one, and the
 * step the person takes in their mailbox's own settings before the server takes a sign-in, if any.
 */
interface Provider {
  id: string;
  label: string;
  server: string | null;
  appPassword?: () => { text: string; link: string };
  first?: () => string;
}

// The providers' names are the same in every language.
const PROVIDERS: readonly Provider[] = [
  {
    id: 'gmail',
    // i18n-ignore
    label: 'Gmail',
    server: 'imap.gmail.com',
    appPassword: () => ({ text: t('Gmail takes an app password here, not your Google password. Make one in your Google account (it needs 2-Step Verification):'), link: 'https://myaccount.google.com/apppasswords' }),
  },
  { id: 'gmx', label: 'GMX', server: 'imap.gmx.net', first: () => t('GMX: first switch on IMAP access in the settings of your GMX mailbox.') },
  { id: 'webde', label: 'web.de', server: 'imap.web.de', first: () => t('web.de: first switch on IMAP access in the settings of your web.de mailbox.') },
  {
    id: 'tonline',
    label: 'T-Online',
    server: 'secureimap.t-online.de',
    first: () => t('T-Online: first switch on IMAP access in the settings of your T-Online mailbox and make a separate mail password there; that is the password to enter here.'),
  },
  {
    id: 'icloud',
    label: 'iCloud',
    server: 'imap.mail.me.com',
    appPassword: () => ({ text: t('iCloud takes an app-specific password here, not your Apple Account password. Make one at your Apple Account, under Sign-In and Security:'), link: 'https://account.apple.com' }),
  },
  // i18n-ignore
  { id: 'posteo', label: 'Posteo', server: 'posteo.de' },
  { id: 'mailboxorg', label: 'mailbox.org', server: 'imap.mailbox.org' },
  { id: 'other', label: '', server: null },
];

/** What came of the last thing done here; `text` is read in the page's language when it is shown. */
type Outcome = { tone: 'ok' | 'error'; text: () => string } | null;

/** The runner's word as a sentence, in the page's language. */
function answerText(answer: MailboxAnswer, fallback: () => string): () => string {
  return () => (answer.message ? saidText(answer.message, answer.messageSaid ?? null) : fallback());
}

/** What is the case with the workspace, and what to do; null when a mailbox can be connected now. */
function mailboxNotice(mailbox: MailboxResponse, wakes: boolean): string | null {
  const online = mailbox.workspace.online;
  if (!mailbox.available) {
    if (mailbox.reason === 'not_protected') return t('This server needs an update before it can keep a mailbox: it does not yet keep it out of your AI’s reach. Ask your administrator.');
    return online ? t('This server has not said whether it can keep a mailbox, which means it needs an update. Ask your administrator.') : t('Your AI is offline. Its mailbox shows here once it is back.');
  }
  if (!online && wakes) return t('Your AI is waking. What you do here waits for it a moment.');
  if (!online) return t('Your AI is offline. You can connect, test or remove the mailbox once it is back.');
  if (!mailbox.publicKey) return t('Your AI is starting. The mailbox can be connected in a moment.');
  return null;
}

export function MailboxSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const view = state.mailbox;
  const now = useNow(60_000);
  useEffect(() => {
    void client.openMailbox();
    return () => client.dropMailbox();
  }, [client]);
  const [unfolded, setUnfolded] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { value: reported } = useKept(agents);
  if (!view) return <LoadingRows />;

  const signedIn = AGENT_NAMES.filter((name) => agentOf(name, reported)?.signedIn === true);
  // With only agents whose vendor brings mail, the form waits behind "Connect here anyway".
  const vendorOnly = signedIn.length > 0 && signedIn.every((name) => VENDOR_MAIL[name]);
  const wakes = view.available && !view.workspace.online && canReach(state.board?.workspace ?? view.workspace);
  const notice = mailboxNotice(view, wakes);
  const ready = notice === null || wakes;
  const connected = view.mailbox;
  const showForm = ready && (connected ? replacing || connected.refused : !vendorOnly || unfolded);

  return (
    <div className="settings-body mailbox-settings" data-state={connected ? (connected.refused ? 'refused' : 'connected') : 'none'}>
      {signedIn.length > 0 && (
        <div className="mailbox-vendors" data-testid="mailbox-vendors">
          {signedIn.map((name) =>
            VENDOR_MAIL[name] ? (
              <p key={name} className="mailbox-vendor" data-agent={name}>
                {t('Claude brings your mail and calendar from your Claude account. That is the better way: connect them at claude.ai, allow the tools that read, and leave sending and deleting on ‘ask’.')}{' '}
                <a href={CLAUDE_CONNECTORS} target="_blank" rel="noopener noreferrer">
                  {t('Connectors at claude.ai')}
                </a>
              </p>
            ) : (
              <p key={name} className="mailbox-vendor" data-agent={name}>
                {t('{agent} does not bring your mail. Connect your mailbox here.', { agent: AGENT_SERVICES[name] })}
              </p>
            ),
          )}
        </div>
      )}

      {notice && (
        <p className="dialog-notice" role="status" data-testid="mailbox-notice">
          {notice}
        </p>
      )}

      {connected && (
        <section className="settings-section" aria-labelledby="mailbox-connected">
          <h3 className="settings-heading" id="mailbox-connected">
            {t('Connected')}
          </h3>
          <Connected
            server={connected.server}
            setAt={connected.setAt}
            refused={connected.refused}
            now={now}
            ready={ready}
            client={client}
            onBusy={() => setOutcome(null)}
            onReplace={() => {
              setOutcome(null);
              setReplacing(true);
            }}
            onRemoved={() => {
              setReplacing(false);
              setOutcome({ tone: 'ok', text: () => t('The mailbox is removed.') });
            }}
          />
        </section>
      )}

      {!connected && ready && vendorOnly && !unfolded && (
        <button type="button" className="button mailbox-unfold" onClick={() => setUnfolded(true)}>
          {t('Connect here anyway')}
        </button>
      )}

      {showForm && (
        <MailboxForm
          client={client}
          replaces={connected !== null}
          anew={connected?.refused === true}
          server={connected?.server ?? null}
          onCancel={connected && !connected.refused ? () => setReplacing(false) : null}
          onDone={(answer) => {
            setReplacing(false);
            setOutcome({ tone: 'ok', text: answerText(answer, () => t('Connected. Test it to see that the server takes the sign-in.')) });
          }}
        />
      )}

      {outcome && (
        <p className={outcome.tone === 'ok' ? 'secret-status' : 'form-error'} role={outcome.tone === 'ok' ? 'status' : 'alert'}>
          {outcome.tone === 'ok' && <CheckIcon size={12} />} {outcome.text()}
        </p>
      )}

    </div>
  );
}

interface ConnectedProps {
  server: string;
  setAt: string;
  refused: boolean;
  now: number;
  ready: boolean;
  client: BoardClient;
  /** Test or Remove began: what was said before goes. */
  onBusy: () => void;
  onReplace: () => void;
  onRemoved: () => void;
}

/** The mailbox that is connected: its server and since when, "Test", "Remove" after a question, and another one in its place. */
function Connected({ server, setAt, refused, now, ready, client, onBusy, onReplace, onRemoved }: ConnectedProps) {
  const [mode, setMode] = useState<'idle' | 'testing' | 'remove' | 'removing'>('idle');
  const [outcome, setOutcome] = useState<Outcome>(null);
  const waking = useWaking(client);
  const test = async () => {
    setMode('testing');
    setOutcome(null);
    onBusy();
    try {
      const answer = await client.testMailbox();
      setOutcome({ tone: answer.ok ? 'ok' : 'error', text: answerText(answer, () => (answer.ok ? t('The mailbox can be read.') : t('The reason is not known.'))) });
    } catch (error) {
      setOutcome({ tone: 'error', text: () => mailboxErrorText(error) });
    } finally {
      setMode('idle');
    }
  };
  const remove = async () => {
    setMode('removing');
    setOutcome(null);
    onBusy();
    try {
      const answer = await client.removeMailbox();
      if (answer.ok) {
        onRemoved();
        return;
      }
      setOutcome({ tone: 'error', text: answerText(answer, () => t('It could not be removed.')) });
    } catch (error) {
      setOutcome({ tone: 'error', text: () => mailboxErrorText(error) });
    }
    setMode('idle');
  };
  return (
    <div className="secret-row mailbox-row" data-testid="mailbox-connected" data-state={refused ? 'refused' : 'connected'}>
      <div className="secret-head">
        <MailIcon size={14} />
        <code className="secret-name">{server}</code>
        <span className="secret-meta" title={fullTime(setAt)}>
          {t('Connected {when}', { when: relativeTime(setAt, now) })}
        </span>
        {ready && mode === 'idle' && (
          <span className="secret-actions">
            <button type="button" className="button button-small" onClick={() => void test()}>
              {t('Test#mailbox')}
            </button>
            {!refused && (
              <button type="button" className="button button-small" onClick={onReplace}>
                {t('Replace')}
              </button>
            )}
            <button type="button" className="button button-small button-danger" onClick={() => setMode('remove')}>
              <TrashIcon size={12} /> {t('Remove')}
            </button>
          </span>
        )}
      </div>
      {/* Said once: Test's own answer says it where there is one. */}
      {refused && !outcome && (
        <p className="form-error" role="alert">
          {t('The mail server refused the user name or password. Nothing is tried until you enter them anew below.')}
        </p>
      )}
      {mode === 'testing' && (
        <p className="secret-status mailbox-busy" role="status">
          <SpinnerIcon size={12} /> {waking ? waitingWord() : t('Trying the mailbox once. This takes up to half a minute.')}
        </p>
      )}
      {(mode === 'remove' || mode === 'removing') && (
        <div className="secret-confirm" role="group" aria-label={t('Remove the mailbox?')}>
          <p>{t('Remove the mailbox? The user name and the password are deleted, and your assistant can no longer read your mail.')}</p>
          <button type="button" className="button button-small button-danger" disabled={mode === 'removing'} data-waiting={mode === 'removing' && waking ? '' : undefined} onClick={() => void remove()}>
            {mode === 'removing' ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />} {mode === 'removing' && waking ? waitingWord() : t('Remove')}
          </button>
          <button type="button" className="button button-small" disabled={mode === 'removing'} onClick={() => setMode('idle')}>
            {t('Keep it')}
          </button>
        </div>
      )}
      {outcome && (
        <p className={outcome.tone === 'ok' ? 'secret-status' : 'form-error'} role={outcome.tone === 'ok' ? 'status' : 'alert'} data-testid="mailbox-answer">
          {outcome.tone === 'ok' && <CheckIcon size={12} />} {outcome.text()}
        </p>
      )}
    </div>
  );
}

interface FormProps {
  client: BoardClient;
  /** A mailbox is connected: this one takes its place. */
  replaces: boolean;
  /** The server refused the one connected: its sign-in is asked for anew. */
  anew: boolean;
  /** The server of the one connected, to start from. */
  server: string | null;
  onCancel: (() => void) | null;
  onDone: (answer: MailboxAnswer) => void;
}

/** The provider, the server, the user name and the app password. */
function MailboxForm({ client, replaces, anew, server: current, onCancel, onDone }: FormProps) {
  const ids = { provider: useId(), server: useId(), user: useId(), password: useId(), note: useId(), app: useId() };
  const known = PROVIDERS.find((p) => p.server !== null && p.server === current);
  const [provider, setProvider] = useState<string>(known?.id ?? (current ? 'other' : 'gmail'));
  const [typed, setTyped] = useState(known ? '' : (current ?? ''));
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const waking = useWaking(client);
  const chosen = PROVIDERS.find((p) => p.id === provider) ?? PROVIDERS[0]!;
  const server = (chosen.server ?? typed).trim().toLowerCase();
  const app = chosen.appPassword?.();
  useUnsaved(!busy && (user !== '' || password !== ''));
  const submit = async () => {
    if (busy) return;
    if (!MAIL_SERVER_PATTERN.test(server)) {
      setOutcome({ tone: 'error', text: () => t('The mail server is a host name, such as imap.example.org.') });
      return;
    }
    if (!user.trim() || !password.trim()) return;
    // The password leaves the page's state now; it lives on only until it is sealed.
    const secret = password;
    setPassword('');
    setBusy(true);
    setOutcome(null);
    try {
      const answer = await client.connectMailbox(server, user, secret);
      if (answer.ok) {
        setUser('');
        onDone(answer);
        return;
      }
      setOutcome({ tone: 'error', text: answerText(answer, () => t('It was not accepted.')) });
    } catch (error) {
      setOutcome({ tone: 'error', text: () => mailboxErrorText(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-section" aria-labelledby={`${ids.provider}-head`}>
      <h3 className="settings-heading" id={`${ids.provider}-head`}>
        {anew ? t('Enter the sign-in anew') : replaces ? t('Connect a mailbox in its place') : t('Connect your mailbox')}
      </h3>
      <form
        className="mailbox-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field" htmlFor={ids.provider}>
          <span className="field-label">{t('Provider')}</span>
          <select id={ids.provider} className="input" value={provider} disabled={busy} onChange={(event) => setProvider(event.target.value)}>
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === 'other' ? t('Other: type the server') : p.label}
              </option>
            ))}
            <option value="outlook" disabled>
              {t('Outlook.com: not possible yet')}
            </option>
          </select>
        </label>
        {chosen.server === null ? (
          <label className="field" htmlFor={ids.server}>
            <span className="field-label">{t('Mail server (IMAP)')}</span>
            <input
              id={ids.server}
              className="input mailbox-mono"
              // i18n-ignore: an example of a server's name, which is the same in every language.
              placeholder="imap.example.org"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={253}
              value={typed}
              disabled={busy}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
        ) : null}
        {chosen.first && <p className="field-hint mailbox-first">{chosen.first()}</p>}
        <label className="field" htmlFor={ids.user}>
          <span className="field-label">{t('User name')}</span>
          <input
            id={ids.user}
            className="input"
            placeholder={t('Usually your mail address')}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={320}
            value={user}
            disabled={busy}
            onChange={(event) => setUser(event.target.value)}
          />
        </label>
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
            value={password}
            disabled={busy}
            onChange={(event) => {
              setPassword(event.target.value);
              if (outcome?.tone === 'error') setOutcome(null);
            }}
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
        <div className="secret-add-actions">
          {onCancel && (
            <button type="button" className="button" disabled={busy} onClick={onCancel}>
              {t('Cancel')}
            </button>
          )}
          <button type="submit" className="button button-primary" disabled={busy || !server || !user.trim() || !password.trim()} data-waiting={busy && waking ? '' : undefined}>
            {busy ? <SpinnerIcon size={12} /> : <MailIcon size={12} />}
            {busy && waking ? waitingWord() : busy ? t('Sending') : replaces ? t('Replace') : t('Connect')}
          </button>
        </div>
      </form>
      {outcome && (
        <p className="form-error" role="alert">
          {outcome.text()}
        </p>
      )}
    </section>
  );
}
