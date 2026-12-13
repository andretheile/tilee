// Server mode: "Workspace" in the settings. Shows whether the account's board
// runs on the hub, with a workspace of the person's own, or with a managed workspace the server made,
// and lets the person make, replace or end a token of their own (always with their password), or ask
// for a managed workspace where the server offers one.
//
// Only for a person's own account (never while acting for a page account), and only where the
// server's WORKSPACE_MODE is byo or hybrid. A managed account is offered nothing of the kind.
// The token is shown once and goes into a file only the person can read, never on a command
// line or into an environment; the workspace is started from a copy of the repository, with Docker
// only. The tab says plainly what running a workspace of one's own means.

import { useEffect, useId, useState } from 'react';
import type { WorkspacePairingResponse, WorkspaceTokenCreatedResponse } from '@tilee/hub/shared';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { CheckIcon, CopyIcon, KeyIcon, PlugIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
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

export function WorkspaceSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const pairing = state.workspacePairing;
  const now = useNow(60_000);
  const statusId = useId();
  const byoId = useId();
  const managedId = useId();
  const offered = offersOwnWorkspace(state);

  const [created, setCreated] = useState<WorkspaceTokenCreatedResponse | null>(null);
  const [busy, setBusy] = useState<Action | 'managed' | null>(null);
  // Back from confirming through a sign-in: the step that was open.
  const [confirmAction, setConfirmAction] = useState<Action | null>(() => confirmationFor<{ action: Action }>('workspace')?.remember.action ?? null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const asked = usePasswordAgain(client, 'workspace', () => ({ action: confirmAction ?? undefined }));

  useEffect(() => {
    if (offered) void client.loadWorkspacePairing().catch(() => {});
  }, [client, offered]);

  if (!offered) return <p className="share-hint settings-body">{t('This server makes and runs the workspaces itself: there is nothing to set up here.')}</p>;
  if (!pairing) return <p className="share-hint settings-body">{t('Loading…')}</p>;

  const modeLabel = pairing.mode === 'hub' ? t('Hub board') : pairing.mode === 'byo' ? t('Your workspace') : t('Managed workspace');
  const onlineLabel =
    pairing.mode === 'hub'
      ? t('Runs directly on the hub')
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
          {t('Current mode')}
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
              ? t('Your managed workspace is being made. If it cannot be made by {when}, your board stays on the hub and you can ask again.', { when: fullTime(pairing.request.endsAt) })
              : t('This workspace is made and run by the server. There is no token of your own to make here.')}
          </p>
        )}
      </section>

      {!managed && (
        <section className="settings-section" aria-labelledby={byoId}>
          <h3 className="settings-heading" id={byoId}>
            {t('Your own workspace')}
            <span className="settings-value">{pairing.hasToken ? t('Token active') : t('No token')}</span>
          </h3>
          <p className="field-hint">
            {t('Run a workspace on your own computer, homelab, or server. It connects outward over HTTPS only and never needs open ports.')}
          </p>
          <p className="field-hint" role="note">
            {t('Whoever runs that workspace sees your chats with the agents, the files you attach and the codes of your AI sign-ins, and can change your board and what others see of it. Keep the token like a password. Changing your password ends it.')}
          </p>

          {confirmAction === null ? (
            <div className="secret-form">
              {!pairing.hasToken ? (
                <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => ask('create')}>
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
              <p className="field-hint">
                {confirmAction === 'create'
                  ? t('A token lets a workspace act for your board. Enter your password to make one.')
                  : confirmAction === 'rotate'
                    ? t('Replacing the token disconnects any currently connected workspace at once.')
                    : t('Disconnecting ends your workspace token, and your board runs on the hub again.')}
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

      {pairing.mode === 'hub' && pairing.managedAvailable && (
        <section className="settings-section" aria-labelledby={managedId}>
          <h3 className="settings-heading" id={managedId}>
            {t('Managed workspace')}
            <span className="settings-value">
              {pairing.managedSlotsLeft > 0 ? t('{n} slot available|{n} slots available', { n: pairing.managedSlotsLeft }) : t('Slots full')}
            </span>
          </h3>
          {pairing.managedSlotsLeft > 0 ? (
            <>
              <p className="field-hint">{t('Request a hosted workspace container on this server. You can connect your AI subscription once it is ready.')}</p>
              <div className="secret-form">
                <button type="button" className="button" disabled={busy !== null} onClick={() => void requestManaged()}>
                  {busy === 'managed' && <SpinnerIcon size={14} />} {t('Request managed workspace')}
                </button>
              </div>
            </>
          ) : (
            <p className="field-hint">{t('All hosted workspace slots on this server are currently full. You can keep using your hub board or connect your own workspace above.')}</p>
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

// The token is shown once, with the command that starts the workspace.
function PairedToken({ created, onDone }: { created: WorkspaceTokenCreatedResponse; onDone: () => void }) {
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const id = useId();
  // The container's start, in a copy of the repository, with the
  // token in its own file (never on a command line); there is no other way to run a workspace.
  const command = `BOARD_HUB_URL=${created.hubUrl} docker compose -f compose.workspace.yaml up -d --build`;

  return (
    <section className="settings-section source-token" aria-labelledby={id} data-testid="workspace-token">
      <h3 className="settings-heading" id={id}>
        {t('Your workspace token')}
      </h3>
      <p className="dialog-notice" role="status">
        {t('This token is shown only once. Copy it now and pass it to your workspace runner. Keep it secret.')}
      </p>
      <div className="secret-form">
        <input
          className="input"
          readOnly
          value={created.token}
          aria-label={t('Your workspace token')}
          onFocus={(event) => event.currentTarget.select()}
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="button"
          className="button"
          onClick={() => {
            void navigator.clipboard?.writeText(created.token).then(() => setCopiedToken(true), () => setCopiedToken(false));
          }}
        >
          {copiedToken ? <CheckIcon size={14} /> : <CopyIcon size={14} />} {copiedToken ? t('Copied') : t('Copy')}
        </button>
      </div>
      <div className="secret-form">
        <input
          className="input"
          readOnly
          value={command}
          aria-label={t('Start command')}
          onFocus={(event) => event.currentTarget.select()}
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="button"
          className="button"
          onClick={() => {
            void navigator.clipboard?.writeText(command).then(() => setCopiedCmd(true), () => setCopiedCmd(false));
          }}
        >
          {copiedCmd ? <CheckIcon size={14} /> : <CopyIcon size={14} />} {copiedCmd ? t('Copied') : t('Copy command')}
        </button>
        <button type="button" className="button button-primary" onClick={onDone}>
          {t('I have kept it')}
        </button>
      </div>
      <p className="field-hint">
        {t('Your workspace then runs in a container on your own computer. First save the token in the file workspace-token beside compose.workspace.yaml, readable only by you: umask 077; cat > workspace-token, paste it, Enter, Ctrl-D. docker/README.md, "A workspace on your own computer", says each step.')}
      </p>
    </section>
  );
}
