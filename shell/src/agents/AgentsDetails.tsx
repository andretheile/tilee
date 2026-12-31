// For whoever wants them: each agent's version and its checks, where the workspace runs, and the way to a terminal.

import { useEffect, useState } from 'react';
import { LockIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import type { Agents } from '../server/index.ts';
import { AGENT_LABELS, AGENT_NAMES, AGENT_SERVICES, hasSignIn, SEPARATION_POINTS, type AgentName } from '../shared/index.ts';
import { agentOf } from './agents.ts';
import { availability } from './availability.ts';
import { RemoveProgram } from './Program.tsx';
import { SeparationSection } from './Separation.tsx';

interface AgentsDetailsProps {
  all: Agents;
  installed: readonly AgentName[];
  signingInTo: (name: AgentName) => boolean;
  now: number;
  reachable: boolean;
  waking: boolean;
}

export function AgentsDetails({ all, installed, signingInTo, now, reachable, waking }: AgentsDetailsProps) {
  // Whose checks of how it is kept from its own login the details show: the server's AI has none.
  const checked = installed.filter((name) => hasSignIn(name) && all.separateUsers && agentOf(name, all)?.signedIn !== false && !signingInTo(name));
  // The details open by themselves while a check runs or one of its points failed, and then stay
  // open until the person closes them: a check that ends well does not shut them under its reader.
  const checkNeedsEyes = checked.some((name) => {
    const separation = agentOf(name, all)?.separation;
    return separation && (separation.checking !== null || SEPARATION_POINTS.some((point) => separation[point] === 'failed'));
  });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (checkNeedsEyes) setOpen(true);
  }, [checkNeedsEyes]);
  const { ownMachine } = all.workspace;
  return (
    <details className="fold fold-plain" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="agents-details">
      <summary>{t('Details')}</summary>
      <div className="fold-body">
        {!all.separateUsers && installed.length > 0 && (
          <p className="agents-separation-off" data-testid="separation-off">
            <LockIcon size={12} />{' '}
            {ownMachine
              ? t('Your AI runs on your own computer and has not said that it is kept from its own sign-in. It is only in the container of compose.workspace.yaml: start it that way.')
              : t('It cannot be checked yet whether each AI is kept from its own sign-in: this server needs an update first. Ask your administrator.')}
          </p>
        )}
        {ownMachine && (
          <p className="dialog-link" data-testid="own-machine">
            {t('Your AI runs on your own computer: its sign-ins and your tiles\' scripts are there, not on this server.')}
          </p>
        )}
        {installed.map((name) => {
          const agent = agentOf(name, all)!;
          const { kind } = availability(agent, now);
          return (
            <section key={name} className="agents-detail" data-checks-agent={name} aria-label={AGENT_SERVICES[name]}>
              <p className="agents-detail-name">
                {AGENT_LABELS[name]}
                {agent.version && <span className="agent-version">{agent.version}</span>}
              </p>
              {checked.includes(name) && (
                <SeparationSection
                  name={name}
                  agent={agent}
                  online={reachable}
                  waking={waking}
                  available={kind === 'ready' || kind === 'unknown'}
                  anyChecking={AGENT_NAMES.some((other) => agentOf(other, all)?.separation.checking)}
                />
              )}
              {hasSignIn(name) && <RemoveProgram name={name} agent={agent} reachable={reachable && !signingInTo(name)} />}
            </section>
          );
        })}
        <p className="dialog-link agents-foot">
          {ownMachine
            ? t('Prefer a terminal? On your computer, in the AI\'s own home folder and never in /workspace: docker compose -f compose.workspace.yaml exec --user <the AI\'s user> --workdir /home/<the AI\'s user> workspace <its command>.')
            : t("Prefer a terminal? Your administrator can open one for you.")}
        </p>
      </div>
    </details>
  );
}
