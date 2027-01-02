// A workspace on a computer of the person's own, in the settings: a token for it, made, replaced or ended with their
// password. The token goes into a file only the person can read, never on a command line or into an environment; the
// workspace is started from a copy of the repository, with Docker only: three numbered steps, with the links they need. The
// part says plainly what running a workspace of one's own means, and, before the token is made, that the board takes no
// change until it connects.

import { useEffect, useId, useRef } from 'react';
import { CopyField } from '../parts/CopyField.tsx';
import { WithHint } from '../parts/Hint.tsx';
import { KeyIcon, PlugIcon, SpinnerIcon, TrashIcon } from '../parts/icons.tsx';
import { Step } from '../parts/Steps.tsx';
import { t } from '../i18n/index.ts';
import type { WorkspacePairing, WorkspaceToken } from '../server/index.ts';
import { SOURCE_REPOSITORY_URL } from '../shared/index.ts';
import type { PasswordStep } from './password-step.tsx';

/** Where the files of the workspace come from: the repository as it is released, and what its documentation says of this. */
const FILES_URL = `${SOURCE_REPOSITORY_URL}/archive/refs/heads/main.zip`;
const DETAILS_URL = `${SOURCE_REPOSITORY_URL}/blob/main/docs/running-a-server.md#a-workspace-on-your-own-computer`;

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
      <WithHint about={t('On your own computer')} hint={t('You need a computer with Docker. It has to be on when your AI or your tiles should work. It connects to this server over HTTPS, so you don’t have to open a port.')}>
        <h4 className="settings-heading" id={id}>
          {t('On your own computer')}
        </h4>
      </WithHint>
      {!hasToken && <OwnComputerLinks />}
      <p className="field-hint" role="note">
        {t('The person who runs that computer can see your chats, attached files and the codes of your AI sign-ins. They can also change your board. Keep the key as safe as a password. It ends when you change your password.')}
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
  rotate: { hint: () => t('A new key disconnects your computer at once.'), button: () => t('Replace key') },
  revoke: {
    hint: () => t('The key of that computer ends. Your board moves back to this server, and you can change it at once. For your AI, connect a computer again or run it here.'),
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
          {t('You can only change your board again once your computer is connected. Have Docker and the files ready. You can stop waiting at any time with “Disconnect your computer”.')}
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
      <h4 className="settings-heading" id={id} tabIndex={-1} ref={headingRef}>
        {t('Three steps on your computer')}
      </h4>
      <ol className="first-steps-list steps-to-follow">
        <Step n={1} state="open" next={false} level={4} title={t('Get the files')}>
          <p>{t('Download the files and unpack them. Open the folder in a terminal. Docker has to be running.')}</p>
          <OwnComputerLinks />
        </Step>
        <Step n={2} state="open" next={false} level={4} title={t('Save the key')}>
          <p>{t('You’ll only see it this once. Copy it now and keep it to yourself.')}</p>
          <CopyField value={created.token} label={t('The key for your computer')} says={t('Copy')} />
          <p>{t('Run this command in the folder. Paste the key, then press Enter and Ctrl-D. It goes into a file only you can read.')}</p>
          <CopyField value={save} label={t('Save command')} says={t('Copy command')} />
        </Step>
        <Step n={3} state="open" next={false} level={4} title={t('Start it')}>
          <p>{t('The first start takes several minutes. After that, you can connect your AI and change your board again.')}</p>
          <CopyField value={command} label={t('Start command')} says={t('Copy command')} />
        </Step>
      </ol>
      <div className="secret-form">
        <button type="button" className="button button-primary" onClick={onDone}>
          {t('I’ve saved it')}
        </button>
      </div>
    </section>
  );
}
