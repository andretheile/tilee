// Why the chat takes no message now, or what a message waits for, and the one thing to do about it.

import type { ReactNode } from 'react';
import { atText, startLogin, untilText, useSignIn } from '../agents/index.ts';
import { AgentIcon, ClockIcon, KeyIcon, PlugIcon, SpinnerIcon } from '../parts/icons.tsx';
import { notThereSentence } from '../server/index.ts';
import { t } from '../i18n/index.ts';
import { AGENT_SERVICES, hasSignIn } from '../shared/index.ts';
import { whyNotThere } from '../workspace/index.ts';
import type { Resume } from './use-resume.ts';
import type { Standing } from './use-standing.ts';

interface LineProps {
  icon: ReactNode;
  tone?: 'calm' | 'danger';
  testId?: string;
  action?: { label: string; run: () => void; disabled?: boolean; busy?: boolean };
  children: string;
}

function Line({ icon, tone, testId, action, children }: LineProps) {
  return (
    <div className="chat-state" data-tone={tone} role="status" data-testid={testId}>
      {icon}
      <p>{children}</p>
      {action && (
        <button type="button" className="button button-small button-primary" disabled={action.disabled} onClick={action.run}>
          {action.busy && <SpinnerIcon size={12} />}
          {action.label}
        </button>
      )}
    </div>
  );
}

interface Props {
  standing: Standing;
  resume: Resume;
  onAgents: () => void;
  onFirstSteps: () => void;
}

export function StandingLine(props: Props) {
  const { checking, comes, status, label } = props.standing;
  return (
    <>
      {checking && (
        // A run would interrupt the check; messages wait meanwhile.
        <Line icon={<SpinnerIcon size={13} />} tone="calm" testId="chat-checking">
          {t('Checking {agent}. This usually takes a minute or two. Messages you send now will be answered after that.', { agent: AGENT_SERVICES[checking] })}
        </Line>
      )}
      {comes && status === 'ready' && (
        <Line icon={<SpinnerIcon size={13} />} tone="calm" testId="chat-model-comes">
          {t('{agent} is still downloading its model. This can take an hour. After that, you can chat.', { agent: label })}
        </Line>
      )}
      <Why {...props} />
    </>
  );
}

function Why({ standing: { status, active, label: agent, available, now }, resume, onAgents, onFirstSteps }: Props) {
  const notThere = whyNotThere.use();
  const { login } = useSignIn();
  const again = { label: t('Sign in again'), disabled: login !== null, run: () => void (active && hasSignIn(active) && startLogin(active)) };
  const connect = (run: () => void) => ({ label: t('Connect your AI'), run });
  const noAi = t('To chat, you need an AI of your own. You haven’t connected one yet.');
  switch (status) {
    case 'no-workspace':
      return <Line icon={<PlugIcon size={13} />} testId="chat-no-workspace" action={connect(onFirstSteps)}>{noAi}</Line>;
    case 'offline':
      return <Line icon={<PlugIcon size={13} />}>{notThereSentence(notThere) ?? t('Your AI is offline. You can write to it when it’s back.')}</Line>;
    case 'no-agent':
      return <Line icon={<AgentIcon size={14} />} action={connect(onAgents)}>{noAi}</Line>;
    case 'paused':
      return available.kind !== 'paused' ? null : (
        <Line icon={<ClockIcon size={14} />} tone="calm" testId="chat-paused" action={{ label: t('Resume'), disabled: resume.busy, busy: resume.busy, run: resume.run }}>
          {available.until === null
            ? t('{agent} is paused until you resume it. Chat and routines wait, but your tiles keep refreshing.', { agent })
            : t('{agent} is paused until {until}. Chat and routines wait, but your tiles keep refreshing.', { agent, until: untilText(available.until, now) })}
        </Line>
      );
    case 'time-up':
      return available.kind !== 'time-up' ? null : (
        <Line icon={<KeyIcon size={14} />} tone="calm" testId="chat-time-up" action={again}>
          {t('{agent} is being signed out because the time you chose ended {when}. Sign in again to continue.', { agent, when: atText(available.at, now) })}
        </Line>
      );
    case 'expired':
      // Signed out because the time the person chose was up is no failure; an expired login is.
      return available.kind === 'ended' ? (
        <Line icon={<KeyIcon size={14} />} tone="calm" testId="chat-signed-out" action={again}>
          {t('{agent} was signed out {when} because the time you chose was up.', { agent, when: atText(available.at, now) })}
        </Line>
      ) : (
        <Line icon={<KeyIcon size={14} />} tone="danger" testId="chat-signed-out" action={again}>
          {t('Your sign-in to {agent} has expired.', { agent })}
        </Line>
      );
    default:
      return null;
  }
}
