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
          {t('{agent} is being checked, which usually takes a minute or two. Messages you send now are answered after that.', { agent: AGENT_SERVICES[checking] })}
        </Line>
      )}
      {comes && status === 'ready' && (
        <Line icon={<SpinnerIcon size={13} />} tone="calm" testId="chat-model-comes">
          {t('{agent} is still downloading its model, which can take an hour. You can chat after that.', { agent: label })}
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
  const noAi = t("The chat works with your own AI, and you haven't connected one yet.");
  switch (status) {
    case 'no-workspace':
      return <Line icon={<PlugIcon size={13} />} testId="chat-no-workspace" action={connect(onFirstSteps)}>{noAi}</Line>;
    case 'offline':
      return <Line icon={<PlugIcon size={13} />}>{notThereSentence(notThere) ?? t('Your AI is offline. You can send messages once it is back.')}</Line>;
    case 'no-agent':
      return <Line icon={<AgentIcon size={14} />} action={connect(onAgents)}>{noAi}</Line>;
    case 'paused':
      return available.kind !== 'paused' ? null : (
        <Line icon={<ClockIcon size={14} />} tone="calm" testId="chat-paused" action={{ label: t('Resume'), disabled: resume.busy, busy: resume.busy, run: resume.run }}>
          {available.until === null
            ? t('You paused {agent}. The chat and routines wait until you resume it. Refresh scripts keep running.', { agent })
            : t('{agent} is paused until {until}. The chat and routines wait. Refresh scripts keep running.', { agent, until: untilText(available.until, now) })}
        </Line>
      );
    case 'time-up':
      return available.kind !== 'time-up' ? null : (
        <Line icon={<KeyIcon size={14} />} tone="calm" testId="chat-time-up" action={again}>
          {t('The time you chose for {agent} was up {when}, so it is being signed out. To continue, sign in again.', { agent, when: atText(available.at, now) })}
        </Line>
      );
    case 'expired':
      // Signed out because the time the person chose was up is no failure; an expired login is.
      return available.kind === 'ended' ? (
        <Line icon={<KeyIcon size={14} />} tone="calm" testId="chat-signed-out" action={again}>
          {t('{agent} was signed out {when}, when the time you chose was up.', { agent, when: atText(available.at, now) })}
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
