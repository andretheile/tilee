// A workspace on a computer of the person's own, in the settings: a token for it, made, replaced or ended with their
// password. The token goes into a file only the person can read, never on a command line or into an environment; the
// workspace is started from a copy of the repository, with Docker only: three numbered steps, with the links they need. The
// part says plainly what running a workspace of one's own means, and, before the token is made, that the board takes no
// change until it connects.

import { useEffect, useId, useRef } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { KeyIcon, PlugIcon, SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { Step } from '../components/Steps.tsx';
import { t } from '../i18n/index.ts';
import type { WorkspacePairing, WorkspaceToken } from '../server/index.ts';
import { SOURCE_REPOSITORY_URL } from '../shared/index.ts';
import { CopyField } from './CopyField.tsx';
import type { PasswordStep } from './password-step.tsx';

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

/** What asks for the password first: a first token, another one, or the end of it. */
export type TokenAction = 'create' | 'rotate' | 'revoke';

interface OwnComputerProps {
  pairing: WorkspacePairing;
  /** Something of the settings' page is on its way. */
  busy: boolean;
  /** What waits for the password, and its form. */
  asking: TokenAction | null;
  onAsk: (action: TokenAction | null) => void;
  step: PasswordStep;
  onGo: () => void;
}

export function OwnComputer({ pairing: { hasToken, managedAvailable, managedSlotsLeft }, busy, asking, onAsk, step, onGo }: OwnComputerProps) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={id}>
      <WithHint about={t('On your own computer')} hint={t('For a computer that is on whenever your AI or your tiles’ scripts should work, with Docker on it. It only connects out to this server, over HTTPS; no port has to be opened.')}>
        <h3 className="settings-heading" id={id}>
          {t('On your own computer')}
        </h3>
      </WithHint>
      {!hasToken && <OwnComputerLinks />}
      <p className="field-hint" role="note">
        {t('Whoever runs that computer sees your chats with your AI, the files you attach and the codes of your AI sign-ins, and can change your board and what others see of it. Keep the key like a password. Changing your password ends it.')}
      </p>
      {asking !== null ? (
        <TokenForm action={asking} busy={busy} step={step} onGo={onGo} onCancel={() => onAsk(null)} />
      ) : (
        <div className="secret-form">
          {!hasToken ? (
            <button type="button" className={managedAvailable && managedSlotsLeft > 0 ? 'button' : 'button button-primary'} disabled={busy} onClick={() => onAsk('create')}>
              <PlugIcon size={14} /> {t('Run it on your own computer')}
            </button>
          ) : (
            <>
              <button type="button" className="button" disabled={busy} onClick={() => onAsk('rotate')}>
                <KeyIcon size={14} /> {t('Replace key')}
              </button>
              <button type="button" className="button button-danger" disabled={busy} onClick={() => onAsk('revoke')}>
                <TrashIcon size={14} /> {t('Disconnect your computer')}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

const WHAT: Record<TokenAction, { hint: () => string; button: () => string }> = {
  create: { hint: () => t('With this key your computer can act for your board. Enter your password to create one.'), button: () => t('Run it on your own computer') },
  rotate: { hint: () => t('Replacing the key disconnects your computer at once.'), button: () => t('Replace key') },
  revoke: {
    hint: () => t('This ends the key of that computer. Your board is kept on this server again and can change at once; to go on with your AI, connect a computer again or run it on this server.'),
    button: () => t('Disconnect your computer'),
  },
};

function TokenForm({ action, busy, step, onGo, onCancel }: { action: TokenAction; busy: boolean; step: PasswordStep; onGo: () => void; onCancel: () => void }) {
  return (
    <form
      className="auth-form"
      onSubmit={(event) => {
        event.preventDefault();
        onGo();
      }}
    >
      {action === 'create' && (
        <p className="dialog-notice" role="note" data-testid="workspace-locks">
          {t('From then on your board waits for your computer: nothing on it can change until your computer has connected, not even a ready-made tile. So have Docker and the files ready first. “Disconnect your computer”, here, ends the wait at any time.')}
        </p>
      )}
      <p className="field-hint">{WHAT[action].hint()}</p>
      {step.field({ autoFocus: true })}
      <div className="secret-form">
        <button type="submit" className={action === 'revoke' ? 'button button-danger' : 'button button-primary'} disabled={busy || !step.ready}>
          {busy && <SpinnerIcon size={14} />}
          {WHAT[action].button()}
        </button>
        <button type="button" className="button" disabled={busy} onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}

/** The three steps, with the token, which is shown once, in the second. */
export function PairedToken({ created, onDone }: { created: WorkspaceToken; onDone: () => void }) {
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
        <Step n={2} state="open" next={false} level={4} title={t('Save the key')}>
          <p>{t('It is shown only once. Copy it now and keep it to yourself.')}</p>
          <CopyField value={created.token} label={t('The key for your computer')} says={t('Copy')} />
          <p>{t('In that folder, start this command, paste the key, press Enter and then Ctrl-D. It puts the key into a file that only you can read.')}</p>
          <CopyField value={save} label={t('Save command')} says={t('Copy command')} />
        </Step>
        <Step n={3} state="open" next={false} level={4} title={t('Start it')}>
          <p>{t('The first start takes several minutes. Once it has connected, your board can change again and you can connect your AI.')}</p>
          <CopyField value={command} label={t('Start command')} says={t('Copy command')} />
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
