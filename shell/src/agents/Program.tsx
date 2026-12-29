// The program of an AI that this server does not have, and that the person can have put here for themselves alone: what it
// is and whose, how far it has come, and the way to take it out again. It comes from its vendor, as its vendor made it.

import { WithHint } from '../parts/Hint.tsx';
import { AlertIcon, ExternalIcon, SpinnerIcon } from '../parts/icons.tsx';
import { useHeld } from '../parts/held.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { toldText, type Told } from '../i18n/said.ts';
import { useKept, type AgentInfo } from '../server/index.ts';
import { AGENT_LABELS, AGENT_SERVICES, AGENT_VENDORS, type SignInAgent } from '../shared/index.ts';
import { AGENT_TERMS, agentRuns } from '../words/agent-names.ts';
import { agentOf, agents, installProgram, programsAsked, removeProgram } from './agents.ts';
import { startLogin } from './sign-in.ts';

/** How much of it has come; null while it is not on its way. */
const comes = (agent: AgentInfo | undefined): number | null => (agent?.program?.stands === 'comes' ? (agent.program.percent ?? 0) : null);

const percentText = (percent: number) => formatNumber(percent / 100, { style: 'percent' });

const useAsked = (name: SignInAgent): boolean => useHeld(programsAsked)[name] === 'going';

/** Why it is not there: what was asked for here last did not work, or the program did not come. */
function Trouble({ name, agent }: { name: SignInAgent; agent: AgentInfo | undefined }) {
  const asked = useHeld(programsAsked)[name];
  const failed: Told | null = agent?.program?.stands === 'failed' ? { text: agent.detail, said: agent.detailSaid } : null;
  const why = asked === 'going' ? null : (asked ?? failed);
  return (
    why && (
      <p className="agent-detail agent-error" role="alert">
        <AlertIcon size={12} />
        <span>{toldText(why)}</span>
      </p>
    )
  );
}

function Bar({ name, percent }: { name: SignInAgent; percent: number }) {
  return (
    <div className="program-bar" role="progressbar" aria-label={t('Installing {program}…', { program: AGENT_LABELS[name] })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span style={{ width: `${percent}%` }} />
    </div>
  );
}

/** The step of a sign-in in which the person has the program put here: whose it is, and how far it has come. */
export function InstallStep({ name }: { name: SignInAgent }) {
  const agent = agentOf(name, useKept(agents).value);
  const percent = comes(agent);
  const { downloadMegabytes = 0, diskMegabytes = 0 } = agent?.program ?? {};
  const words = { agent: AGENT_SERVICES[name], program: AGENT_LABELS[name], vendor: AGENT_VENDORS[name] };
  return (
    <div className="signin-install" data-stands={agent?.program?.stands}>
      <p>{t('{agent} works through {program}, a program from {vendor} that is not here yet. Installing gets it straight from {vendor}, unchanged and for you alone.', words)}</p>
      <WithHint about={words.program} hint={t('{download} MB to download, {disk} MB on this server.', { download: formatNumber(downloadMegabytes), disk: formatNumber(diskMegabytes) })}>
        <p>
          {t("{vendor}'s terms apply, and you sign in with your own account.", words)}{' '}
          <a href={AGENT_TERMS[name]} target="_blank" rel="noopener noreferrer">
            {t('Terms of {vendor}', words)} <ExternalIcon size={12} />
          </a>
        </p>
      </WithHint>
      {percent !== null && (
        <>
          <p className="signin-waiting" role="status">
            <SpinnerIcon size={13} /> {t('Installing {program}…', words)}
            <span>{percentText(percent)}</span>
          </p>
          <Bar name={name} percent={percent} />
        </>
      )}
      <Trouble name={name} agent={agent} />
    </div>
  );
}

/** The button of that step, and "Stop installing" while it goes on. */
export function InstallButton({ name }: { name: SignInAgent }) {
  const agent = agentOf(name, useKept(agents).value);
  const isAsked = useAsked(name);
  return comes(agent) === null ? (
    <button key="install" type="button" className="button button-primary" disabled={isAsked} onClick={() => void installProgram(name)}>
      {isAsked && <SpinnerIcon size={13} />}
      {t('Install {program}', { program: AGENT_LABELS[name] })}
    </button>
  ) : (
    <button key="stop" type="button" className="button" disabled={isAsked} onClick={() => void removeProgram(name)}>
      {t('Stop installing')}
    </button>
  );
}

/** An AI in the settings whose program is not here: it can be had, and shows how far it is. */
export function ProgramRow({ name, agent, reachable }: { name: SignInAgent; agent: AgentInfo; reachable: boolean }) {
  const percent = comes(agent);
  return (
    <li className="agent-row" data-agent={name} data-program={agent.program?.stands}>
      <div className="agent-text">
        <p className="agent-name">{AGENT_SERVICES[name]}</p>
        <p className="agent-program">{agentRuns(name)}</p>
        <p className="agent-state">
          <span className="agent-dot" aria-hidden="true" />
          {percent === null ? t('Not installed') : t('Installing, {percent}', { percent: percentText(percent) })}
        </p>
        {percent !== null && <Bar name={name} percent={percent} />}
        <Trouble name={name} agent={agent} />
      </div>
      <div className="agent-actions">
        <button type="button" className="button button-small" disabled={!reachable} onClick={() => startLogin(name)}>
          {percent === null ? t('Install') : t('Show')}
        </button>
      </div>
    </li>
  );
}

/** Among an AI's details: the program that the person had put here can go again. */
export function RemoveProgram({ name, agent, reachable }: { name: SignInAgent; agent: AgentInfo; reachable: boolean }) {
  const isAsked = useAsked(name);
  if (agent.program?.stands !== 'here') return null;
  return (
    <div className="program-remove">
      <button type="button" className="button button-small" disabled={!reachable || isAsked} onClick={() => void removeProgram(name)}>
        {isAsked && <SpinnerIcon size={12} />}
        {t('Sign out and remove {program}', { program: AGENT_LABELS[name] })}
      </button>
      <Trouble name={name} agent={agent} />
    </div>
  );
}
