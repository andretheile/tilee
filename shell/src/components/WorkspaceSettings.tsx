// Server mode: "Workspace" in the settings. Shows whether the account's board
// has no workspace, one on the server, or one on a computer of the person's own, and lets the person ask
// for one on the server where it offers that, or make, replace or end a token for their own computer
// (always with their password).
//
// Only for a person's own account (never while acting for a page account), and only where the
// server's WORKSPACE_MODE is byo or hybrid. A managed account is offered nothing of the kind.
// The token is shown once and goes into a file only the person can read, never on a command
// line or into an environment; the workspace is started from a copy of the repository, with Docker
// only: three numbered steps, with the links they need. The tab says plainly what running a workspace
// of one's own means, and, before the token is made, that the board takes no change until it connects.

import { useEffect, useId, useRef, useState } from 'react';
import { SOURCE_REPOSITORY_URL, type WorkspacePairingResponse, type WorkspaceTokenCreatedResponse } from '../shared/index.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { CheckIcon, CopyIcon, KeyIcon, PlugIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { Step } from './Steps.tsx';
import { confirmationFor, usePasswordAgain } from './SignIns.tsx';

/** Whether the page offers a workspace of one's own here: the server's mode, and the person's own account. */
export function offersOwnWorkspace(state: ClientState): boolean {
  const serverMode = state.mailOptions?.workspaceMode;
  return (serverMode === 'byo' || serverMode === 'hybrid') && state.actor === null && state.workspaceMode !== null;
}

type Action = 'create' | 'rotate' | 'revoke';

type Pairing = WorkspacePairingResponse;

/**
 * Why the hand-over waits. The workspace's last published upload did not hold
 * these files as the hub handed them over; after a few more such uploads it ends without them.
 */
function HandoverWaits({ notHeld, triesLeft }: { notHeld: Pairing['handoverNotHeld']; triesLeft: number }) {
  return (
    <div className="field-hint workspace-handover-note" data-tone="warning" data-testid="workspace-handover-waits">
      <p>
        {triesLeft > 0
          ? t('Your workspace did not hold these files of the board as the hub handed them over. If it does not after {n} more try, the hand-over ends without them, and they are kept for you here.|Your workspace did not hold these files of the board as the hub handed them over. If it does not after {n} more tries, the hand-over ends without them, and they are kept for you here.', { n: triesLeft })
          : t('Your workspace did not hold these files of the board as the hub handed them over. Its next upload ends the hand-over without them, and they are kept for you here.')}
      </p>
      <ul className="workspace-handover-files">
        {notHeld.map((file) => (
          <li key={file.path}>
            <code>{file.path}</code>: {file.why === 'missing' ? t('it is missing in the workspace') : t('the workspace has another text of it')}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the workspace did not take of the board, kept for a time, and its download. */
function HandoverLeft({ left }: { left: NonNullable<Pairing['handoverLeft']> }) {
  return (
    <div className="field-hint workspace-handover-note" data-testid="workspace-handover-left">
      <p>
        {left.by === 'administrator'
          ? t('The person who runs this server ended the wait for your workspace. The board the hub held then is kept for you until {when}.', { when: fullTime(left.until) })
          : t('When your workspace took over your board, it did not take these files. They are kept for you until {when}.', { when: fullTime(left.until) })}
      </p>
      <ul className="workspace-handover-files">
        {left.files.map((file) => (
          <li key={file.path}>
            <code>{file.path}</code>: {file.reason}
          </li>
        ))}
      </ul>
      <p>
        <a href="/api/me/workspace/left" download data-testid="workspace-handover-left-download">
          {t('Download these files')}
        </a>
      </p>
    </div>
  );
}

/** `leaving`: opened to give up a workspace of one's own, at the step that asks for the password. */
export function WorkspaceSettings({ state, client, leaving = false }: { state: ClientState; client: BoardClient; leaving?: boolean }) {
  const pairing = state.workspacePairing;
  const now = useNow(60_000);
  const statusId = useId();
  const byoId = useId();
  const managedId = useId();
  const offered = offersOwnWorkspace(state);

  const [created, setCreated] = useState<WorkspaceTokenCreatedResponse | null>(null);
  const [busy, setBusy] = useState<Action | 'managed' | null>(null);
  // Back from confirming through a sign-in: the step that was open.
  const [asking, setConfirmAction] = useState<Action | null>(() => confirmationFor<{ action: Action }>('workspace')?.remember.action ?? (leaving ? 'revoke' : null));
  // Without a token there is none to end (any more).
  const confirmAction = asking === 'revoke' && pairing?.hasToken === false ? null : asking;
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const asked = usePasswordAgain(client, 'workspace', () => ({ action: confirmAction ?? undefined }));

  useEffect(() => {
    if (offered) void client.loadWorkspacePairing().catch(() => {});
  }, [client, offered]);

  if (!offered) return <p className="share-hint settings-body">{t('This server makes and runs the workspaces itself: there is nothing to set up here.')}</p>;
  if (!pairing) return <p className="share-hint settings-body">{t('Loading…')}</p>;

  const modeLabel = pairing.mode === 'hub' ? t('None yet') : pairing.mode === 'byo' ? t('On your own computer') : t('On this server');
  const onlineLabel =
    pairing.mode === 'hub'
      ? t('Your board and its ready-made tiles work without one. Your own AI needs one.')
      : pairing.online
        ? t('Online')
        : pairing.lastSeen
          ? t('Offline · last seen {when}', { when: relativeTime(pairing.lastSeen, now) })
          : t('Not connected yet');

  const ask = (action: Action) => {
    setError(null);
    setPassword('');
    setConfirmAction(action);
  };

  const runConfirmed = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!confirmAction) return;
    setBusy(confirmAction);
    setError(null);
    try {
      if (confirmAction === 'revoke') {
        await client.revokeWorkspaceToken(password);
        setCreated(null);
      } else {
        setCreated(await client.createWorkspaceToken(password));
      }
      asked.done();
      setConfirmAction(null);
      setPassword('');
    } catch (failure) {
      asked.refused(failure);
      setError(errorSentence(failure));
    } finally {
      setBusy(null);
    }
  };

  const requestManaged = async () => {
    setBusy('managed');
    setError(null);
    try {
      await client.requestManagedWorkspace();
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(null);
    }
  };

  const managed = pairing.mode === 'provisioned';

  return (
    <div className="settings-body workspace-settings">
      {created && <PairedToken created={created} onDone={() => setCreated(null)} />}

      <section className="settings-section" aria-labelledby={statusId}>
        <h3 className="settings-heading" id={statusId}>
          {t('Your workspace')}
          <span className="settings-value">{modeLabel}</span>
        </h3>
        <p className="field-hint">{onlineLabel}</p>
        {pairing.handover && (
          <p className="field-hint" data-testid="workspace-handover">
            {t('Your board waits for the workspace: it takes the board over when it first connects. Until then the board stays as it was, and changes to it are not saved.')}
          </p>
        )}
        {pairing.handover && pairing.handoverNotHeld.length > 0 && <HandoverWaits notHeld={pairing.handoverNotHeld} triesLeft={pairing.handoverTriesLeft} />}
        {pairing.handoverLeft && <HandoverLeft left={pairing.handoverLeft} />}
        {managed && (
          <p className="field-hint">
            {pairing.request
              ? t('Your workspace is being made. If that does not work by {when}, your board stays as it was, and you can ask again.', { when: fullTime(pairing.request.endsAt) })
              : t('This workspace is made and run by the server. There is no token of your own to make here.')}
          </p>
        )}
      </section>

      {pairing.mode === 'hub' && pairing.managedAvailable && (
        <section className="settings-section" aria-labelledby={managedId}>
          <h3 className="settings-heading" id={managedId}>
            {t('On this server')}
            <span className="settings-value">
              {pairing.managedSlotsLeft > 0 ? t('{n} place free|{n} places free', { n: pairing.managedSlotsLeft }) : t('No place free')}
            </span>
          </h3>
          {pairing.managedSlotsLeft > 0 ? (
            <>
              <p className="field-hint">{t('The server makes one for you and runs it, which takes about a minute. Then you can connect your AI.')}</p>
              <div className="secret-form">
                <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => void requestManaged()}>
                  {busy === 'managed' && <SpinnerIcon size={14} />} {t('Get a workspace on this server')}
                </button>
              </div>
            </>
          ) : (
            <p className="field-hint">{t('Every place is taken right now. Your board and its ready-made tiles work without one, or use your own computer below.')}</p>
          )}
        </section>
      )}

      {!managed && (
        <section className="settings-section" aria-labelledby={byoId}>
          <h3 className="settings-heading" id={byoId}>
            {t('On your own computer')}
            <span className="settings-value">{pairing.hasToken ? t('Token active') : t('Not set up')}</span>
          </h3>
          <p className="field-hint">
            {t('For a computer that is on whenever your AI or your tiles’ scripts should work, with Docker on it. It only connects out to this server, over HTTPS; no port has to be opened.')}
          </p>
          {!pairing.hasToken && <OwnComputerLinks />}
          <p className="field-hint" role="note">
            {t('Whoever runs that workspace sees your chats with the agents, the files you attach and the codes of your AI sign-ins, and can change your board and what others see of it. Keep the token like a password. Changing your password ends it.')}
          </p>

          {confirmAction === null ? (
            <div className="secret-form">
              {!pairing.hasToken ? (
                <button type="button" className={pairing.managedAvailable && pairing.managedSlotsLeft > 0 ? 'button' : 'button button-primary'} disabled={busy !== null} onClick={() => ask('create')}>
                  <PlugIcon size={14} /> {t('Connect your own workspace')}
                </button>
              ) : (
                <>
                  <button type="button" className="button" disabled={busy !== null} onClick={() => ask('rotate')}>
                    <KeyIcon size={14} /> {t('Replace token')}
                  </button>
                  <button type="button" className="button button-danger" disabled={busy !== null} onClick={() => ask('revoke')}>
                    <TrashIcon size={14} /> {t('Disconnect workspace')}
                  </button>
                </>
              )}
            </div>
          ) : (
            <form className="auth-form" onSubmit={(e) => void runConfirmed(e)}>
              {confirmAction === 'create' && (
                <p className="dialog-notice" role="note" data-testid="workspace-locks">
                  {t('From then on your board waits for your computer: nothing on it can change until the workspace there has connected, not even a ready-made tile. So have Docker and the files ready first. “Disconnect workspace”, here, ends the wait at any time.')}
                </p>
              )}
              <p className="field-hint">
                {confirmAction === 'create'
                  ? t('A token lets a workspace act for your board. Enter your password to make one.')
                  : confirmAction === 'rotate'
                    ? t('Replacing the token disconnects any currently connected workspace at once.')
                    : t('This ends the token of that workspace. Your board is kept on this server again and can change at once; your AI needs a new workspace.')}
              </p>
              {asked.without ? (
                asked.field
              ) : (
                <label className="field">
                  <span className="field-label">{t('Current password')}</span>
                  <input className="input" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
                </label>
              )}
              <div className="secret-form">
                <button type="submit" className={confirmAction === 'revoke' ? 'button button-danger' : 'button button-primary'} disabled={busy !== null || !asked.ready(password)}>
                  {busy !== null && <SpinnerIcon size={14} />}
                  {confirmAction === 'create' ? t('Connect your own workspace') : confirmAction === 'rotate' ? t('Replace token') : t('Disconnect workspace')}
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy !== null}
                  onClick={() => {
                    setConfirmAction(null);
                    setPassword('');
                    setError(null);
                  }}
                >
                  {t('Cancel')}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Where the files of the workspace come from: the repository as it is released, and what its documentation says of this. */
const FILES_URL = `${SOURCE_REPOSITORY_URL}/archive/refs/heads/main.zip`;
const DETAILS_URL = `${SOURCE_REPOSITORY_URL}/blob/main/docker/README.md#a-workspace-on-your-own-computer`;

function OwnComputerLinks() {
  return (
    <p className="workspace-links">
      <a href={FILES_URL} rel="noopener noreferrer">
        {t('Download the files (ZIP)')}
      </a>
      <a href={DETAILS_URL} target="_blank" rel="noopener noreferrer">
        {t('Every step in detail')}
      </a>
    </p>
  );
}

/** A line to copy, with its button; `says` names the button. */
function CopyLine({ value, label, says }: { value: string; label: string; says: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="secret-form">
      <input className="input" readOnly value={value} aria-label={label} onFocus={(event) => event.currentTarget.select()} spellCheck={false} autoComplete="off" />
      <button
        type="button"
        className="button"
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => setCopied(false));
        }}
      >
        {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />} {copied ? t('Copied') : says}
      </button>
    </div>
  );
}

// The token is shown once, in the second of the three steps it is for.
function PairedToken({ created, onDone }: { created: WorkspaceTokenCreatedResponse; onDone: () => void }) {
  const id = useId();
  // The container's start, in a copy of the repository, with the
  // token in its own file (never on a command line); there is no other way to run a workspace.
  const command = `BOARD_HUB_URL=${created.hubUrl} docker compose -f compose.workspace.yaml up -d --build`;
  const save = 'umask 077; cat > workspace-token'; // i18n-ignore: a command
  // Read from its first step on: the form that made the token stood below, and is gone.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
    headingRef.current?.scrollIntoView({ block: 'start' });
  }, []);

  return (
    <section className="settings-section source-token" aria-labelledby={id} data-testid="workspace-token">
      <h3 className="settings-heading" id={id} tabIndex={-1} ref={headingRef}>
        {t('Three steps on your computer')}
      </h3>
      <ol className="first-steps-list workspace-steps">
        <Step n={1} state="open" next={false} level={4} title={t('Get the files')}>
          <p>{t('Download and unpack them, and open their folder in a terminal. Docker must be running on that computer.')}</p>
          <OwnComputerLinks />
        </Step>
        <Step n={2} state="open" next={false} level={4} title={t('Save the token')}>
          <p>{t('It is shown only once, so copy it now, and keep it secret.')}</p>
          <CopyLine value={created.token} label={t('Your workspace token')} says={t('Copy')} />
          <p>{t('In that folder, start this command, paste the token, press Enter and then Ctrl-D. It puts the token into a file that only you can read.')}</p>
          <CopyLine value={save} label={t('Save command')} says={t('Copy command')} />
        </Step>
        <Step n={3} state="open" next={false} level={4} title={t('Start it')}>
          <p>{t('The first start takes several minutes. Once it has connected, your board can change again and you can connect your AI.')}</p>
          <CopyLine value={command} label={t('Start command')} says={t('Copy command')} />
        </Step>
      </ol>
      <div className="secret-form">
        <button type="button" className="button button-primary" onClick={onDone}>
          {t('I have kept it')}
        </button>
      </div>
    </section>
  );
}
