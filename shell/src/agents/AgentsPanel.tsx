// The settings' Your AI: the agents in the workspace, each signed in, paused or out, with for how long each is there and
// whether it is kept from its own login (Separation.tsx).

import { useEffect, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { PlugIcon, SpinnerIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { useNow, useNowUntil } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { canReach, isWaking } from '../rules/workspace.ts';
import { useKept, type WorkspaceStatus } from '../server/index.ts';
import { AGENT_NAMES, hasSignIn, type AgentName } from '../shared/index.ts';
import { AgentRow } from './AgentRow.tsx';
import { AgentsDetails } from './AgentsDetails.tsx';
import { agentOf, agents, lacksProgram } from './agents.ts';
import { deadlines } from './availability.ts';
import { ProgramRow } from './Program.tsx';
import { SleepChoice } from './SleepChoice.tsx';
import { runs, useSignIn } from './sign-in.ts';
import { errorText } from './words.ts';

export interface AgentsPanelProps {
  /** Where the person's workspace is now, as the page last heard. */
  workspace: WorkspaceStatus | null;
  /** The board is on the hub: there is no workspace for an agent to sign in to. */
  noWorkspace: boolean;
  /** Keeps the person's choice of whether the workspace sleeps. */
  onSleep: (on: boolean) => Promise<void>;
  /** Goes to the settings' Models and internet: model and thinking level. */
  onModels: () => void;
  /** Shows the First steps card at its offer to connect an AI, for an account without a workspace. */
  onFirstSteps: () => void;
}

export function AgentsPanel({ workspace, noWorkspace, onSleep, onModels, onFirstSteps }: AgentsPanelProps) {
  const { value: all } = useKept(agents);
  const { login } = useSignIn();
  // The time left counts down, and a pause or a limit ends by itself, also while the panel is open.
  const ticking = useNow(15_000);
  const now = Math.max(ticking, useNowUntil(AGENT_NAMES.flatMap((name) => deadlines(agentOf(name, all)))));
  const { busy, error, run } = useAction(errorText);
  /** The agent the user just signed out here: the panel says what that did and did not end. */
  const [signedOut, setSignedOut] = useState<AgentName | null>(null);
  const installed = AGENT_NAMES.filter((name) => agentOf(name, all)?.installed);
  /** Those that the person can have put here. */
  const missing = AGENT_NAMES.filter(hasSignIn).filter((name) => lacksProgram(name, all));
  const online = all?.workspace.online ?? workspace?.online ?? false;
  // Signing in and out, and a check, wake a sleeping workspace and wait for it.
  const waking = isWaking(workspace);
  // Without sleeping this is `online`.
  const reachable = online || (workspace?.sleep !== undefined && canReach(workspace));
  const signingInTo = (name: AgentName) => runs(login) && login.agent === name;

  useEffect(() => {
    void agents.load();
  }, []);

  return (
    <div className="settings-body agents-panel">
      {noWorkspace && (
        <div className="dialog-notice dialog-notice-action" role="status" data-testid="agents-no-workspace">
          <p>
            <PlugIcon size={13} /> {t("You haven't connected an AI yet.")}
          </p>
          <button type="button" className="button button-small button-primary" onClick={onFirstSteps}>
            {t('Connect your AI')}
          </button>
        </div>
      )}
      {all && !online && !noWorkspace && (
        <p className="dialog-notice" role="status">
          {waking ? (
            // It was asleep, and wakes now; what is started here waits for it.
            <>
              <SpinnerIcon size={13} /> {t('Your AI is waking. What you start here waits for it a moment.')}
            </>
          ) : (
            <>
              <PlugIcon size={13} /> {t('Your AI is offline. You can sign in and out once it is back.')}
            </>
          )}
        </p>
      )}

      {!all ? (
        <LoadingRows />
      ) : noWorkspace ? null : installed.length + missing.length === 0 ? (
        <p className="agents-empty">{t('The AIs you can connect show here in a moment.')}</p>
      ) : (
        <ul className="agent-list" aria-label={t('Your AIs')}>
          {installed.map((name) => (
            <AgentRow
              key={name}
              name={name}
              agent={agentOf(name, all)!}
              serverModel={all.serverModel}
              answers={all.active === name}
              signingIn={signingInTo(name)}
              signedOutNow={signedOut === name}
              onSignedOut={() => setSignedOut(name)}
              now={now}
              // One whose program is being installed again after an update can do nothing until that is there.
              reachable={reachable && agentOf(name, all)?.program?.stands !== 'comes'}
              waking={waking}
              busy={busy}
              run={run}
            />
          ))}
          {missing.map((name) => (
            <ProgramRow key={name} name={name} agent={agentOf(name, all)!} reachable={reachable} />
          ))}
        </ul>
      )}
      {/* Whether the workspace sleeps while nobody uses it, and the account's switch. */}
      <SleepChoice sleep={workspace?.sleep} onChange={onSleep} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {all && !noWorkspace && <AgentsDetails all={all} installed={installed} signingInTo={signingInTo} now={now} reachable={reachable} waking={waking} />}
      <div className="agents-foot-row">
        <button type="button" className="button" onClick={onModels}>
          {t('Model and thinking level')}
        </button>
      </div>
    </div>
  );
}
