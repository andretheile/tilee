// Settings, Your AI, "Where your AI runs": whether the person's board has no workspace, one on the server, or one on a computer
// of their own. It lets them ask for one on the server where that offers it, or make, replace or end a token for their own
// computer.
//
// Only for a person's own account (never while acting for a page account), and only where the server's WORKSPACE_MODE is byo
// or hybrid. A managed account is offered nothing of the kind.

import { useId, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { SpinnerIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { confirmationFor, requestWorkspace, useAccount } from '../entry/index.ts';
import { fullTime, relativeTime, useNow } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { useLoaded, useSigninOptions, type WorkspacePairing, type WorkspaceToken } from '../server/index.ts';
import { offersOwnWorkspace } from '../words/settings-place.ts';
import { HandoverLeft, HandoverWaits } from './Handover.tsx';
import { OwnComputer, PairedToken, type TokenAction } from './OwnComputer.tsx';
import { usePasswordStep } from './password-step.tsx';
import { createWorkspaceToken, pairing, revokeWorkspaceToken } from './workspace.ts';

/** `leaving`: opened to give up a workspace of one's own, at the step that asks for the password. */
export function WorkspaceSettings({ leaving }: { leaving: boolean }) {
  const offersOwn = offersOwnWorkspace({ me: useAccount(), options: useSigninOptions() });
  const { value } = useLoaded(pairing, offersOwn);
  const [created, setCreated] = useState<WorkspaceToken | null>(null);
  // Back from confirming through a sign-in: the step that was open.
  const [asked, setAsked] = useState<TokenAction | null>(() => confirmationFor<{ action: TokenAction }>('workspace')?.remember.action ?? (leaving ? 'revoke' : null));
  // Without a token there is none to end (any more).
  const asking = asked === 'revoke' && value?.hasToken === false ? null : asked;
  const step = usePasswordStep('workspace', () => ({ action: asking ?? undefined }));
  const managed = useAction();
  if (!offersOwn) return <p className="share-hint settings-body">{t('This server sets this up itself: there is nothing to do here.')}</p>;
  if (!value) return <LoadingRows />;
  const busy = step.busy || managed.busy !== null;
  const error = step.error ?? managed.error;
  const go = async (password: string) => {
    if (asking === 'revoke') {
      await revokeWorkspaceToken(password);
      setCreated(null);
    } else setCreated(await createWorkspaceToken(password));
    setAsked(null);
  };
  return (
    <div className="settings-body workspace-settings">
      {created && <PairedToken created={created} onDone={() => setCreated(null)} />}
      <Stands pairing={value} />
      {value.mode === 'hub' && value.managedAvailable && (
        <OnThisServer
          slots={value.managedSlotsLeft}
          busy={busy}
          asked={managed.busy !== null}
          onRun={() => {
            step.clear();
            void managed.run(requestWorkspace);
          }}
        />
      )}
      {value.mode !== 'provisioned' && (
        <OwnComputer
          pairing={value}
          busy={busy}
          asking={asking}
          onAsk={(action) => {
            step.clear();
            managed.clear();
            setAsked(action);
          }}
          step={step}
          onGo={() => {
            managed.clear();
            step.run(go);
          }}
        />
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function statusText({ mode, online, lastSeen }: WorkspacePairing, now: number): string {
  if (mode === 'hub') return t('Your board and its ready-made tiles work without an AI. To use one, choose where it runs.');
  const runs = mode === 'byo' ? t('Your AI runs on your own computer.') : t('Your AI runs on this server.');
  if (online) return runs;
  return `${runs} ${lastSeen ? t('It is offline, last seen {when}.', { when: relativeTime(lastSeen, now) }) : t('It has not connected yet.')}`;
}

function Stands({ pairing: value }: { pairing: WorkspacePairing }) {
  const now = useNow(60_000);
  const { mode, request, handover, handoverNotHeld, handoverTriesLeft, handoverLeft } = value;
  return (
    <div className="settings-section">
      <p data-testid="workspace-status">{statusText(value, now)}</p>
      {handover && (
        <p className="field-hint" data-testid="workspace-handover">
          {t('Your board waits for your computer, which takes it over when it first connects. Until then the board stays as it was, and changes to it are not saved.')}
        </p>
      )}
      {handover && handoverNotHeld.length > 0 && <HandoverWaits notHeld={handoverNotHeld} triesLeft={handoverTriesLeft} />}
      {handoverLeft && <HandoverLeft left={handoverLeft} />}
      {mode === 'provisioned' && request && (
        <p className="field-hint">
          {t('Your AI’s place on this server is being set up. If that does not work by {when}, your board stays as it was, and you can ask again.', { when: fullTime(request.endsAt) })}
        </p>
      )}
    </div>
  );
}

/** `slots`: how many more workspaces the server makes; `asked`: the person's request is on its way. */
function OnThisServer({ slots, busy, asked, onRun }: { slots: number; busy: boolean; asked: boolean; onRun: () => void }) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={id}>
      <h4 className="settings-heading" id={id}>
        {t('On this server')}
      </h4>
      {slots > 0 ? (
        <div className="secret-form">
          <button type="button" className="button button-primary" disabled={busy} onClick={onRun}>
            {asked && <SpinnerIcon size={14} />} {t('Run it on this server')}
          </button>
        </div>
      ) : (
        <p className="field-hint">{t('Every place is taken right now. You can use your own computer.')}</p>
      )}
    </section>
  );
}
