import { useState } from 'react';
import type { Action } from '../parts/action.ts';
import { SpinnerIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import type { AgentInfo, StaySignedIn } from '../server/index.ts';
import { AGENT_SERVICES, hasSignIn, STAY_SIGNED_IN, type AgentName } from '../shared/index.ts';
import { pauseAgent, resumeAgent, staySignedIn } from './agents.ts';
import { PAUSE_CHOICES, STAY_LABELS, type Availability } from './availability.ts';

interface AccessControlsProps {
  name: AgentName;
  agent: AgentInfo;
  state: Availability;
  busy: string | null;
  run: Action['run'];
}

/** "Stay signed in", "Extend", "Pause" and "Resume" for one agent that is signed in; the last two alone where nobody signs in. */
export function AccessControls({ name, agent, state, busy, run }: AccessControlsProps) {
  const [choosingPause, setChoosingPause] = useState(false);
  const stay = agent.access?.staySignedIn ?? 'always';
  const label = AGENT_SERVICES[name];
  if (state.kind === 'paused') {
    return (
      <div className="agent-access-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void run(() => resumeAgent(name), `resume:${name}`)}>
          {busy === `resume:${name}` && <SpinnerIcon size={12} />}
          {t('Resume')}
        </button>
      </div>
    );
  }
  if (state.kind !== 'ready' && state.kind !== 'unknown') return null;
  if (choosingPause) {
    return (
      <div className="agent-access-actions agent-pause-choices" role="group" aria-label={t('Pause {agent}', { agent: label })}>
        <span className="agent-access-label">{t('Pause for')}</span>
        {PAUSE_CHOICES.map((choice) => (
          <button
            key={choice.label}
            type="button"
            className="button button-small"
            disabled={busy !== null}
            onClick={() => void run(() => pauseAgent(name, choice.hours), `pause:${name}`).then(() => setChoosingPause(false))}
          >
            {choice.label}
          </button>
        ))}
        <button type="button" className="button button-small" onClick={() => setChoosingPause(false)}>
          {t('Cancel')}
        </button>
      </div>
    );
  }
  return (
    <div className="agent-access-actions">
      {hasSignIn(name) && (
        <label className="agent-stay">
          <span className="agent-access-label">{t('Stay signed in')}</span>
          <select
            className="input agent-stay-select"
            aria-label={t('How long {agent} stays signed in', { agent: label })}
            value={String(stay)}
            disabled={busy !== null}
            onChange={(event) => {
              const value = event.target.value === 'always' ? 'always' : (Number(event.target.value) as StaySignedIn);
              void run(() => staySignedIn(name, value), `stay:${name}`);
            }}
          >
            {STAY_SIGNED_IN.map((choice) => (
              <option key={String(choice)} value={String(choice)}>
                {STAY_LABELS[choice]}
              </option>
            ))}
          </select>
        </label>
      )}
      {stay !== 'always' && state.kind === 'ready' && (
        <button
          type="button"
          className="button button-small"
          title={t('Counts {duration} again from now', { duration: STAY_LABELS[stay] })}
          disabled={busy !== null}
          onClick={() => void run(() => staySignedIn(name, stay), `stay:${name}`)}
        >
          {busy === `stay:${name}` && <SpinnerIcon size={12} />}
          {t('Extend')}
        </button>
      )}
      <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setChoosingPause(true)}>
        {t('Pause')}
      </button>
    </div>
  );
}
