// What the ways to reach a person have in common in Settings, Notifications.

import { useId, type ReactNode } from 'react';
import { littleLeft, WithHint } from '../components/Hint.tsx';
import { SwitchRow } from '../components/SwitchRow.tsx';
import { t } from '../i18n/index.ts';

interface WayProps {
  /** For the tests: which way this is, and how it stands. */
  testId: string;
  state: string;
  name: string;
  /** What passes through it, what the board sends there, and how it is switched off. */
  hint: string;
  /** How many of a day's messages went there; null while it is not on. It shows once little is left. */
  sent: number | null;
  perDay: number;
  error: string | null;
  children: ReactNode;
}

export function Way({ testId, state, name, hint, sent, perDay, error, children }: WayProps) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={id} data-testid={testId} data-state={state}>
      <WithHint about={name} hint={hint}>
        <h3 className="settings-heading" id={id}>
          {name}
        </h3>
      </WithHint>
      {sent !== null && littleLeft(sent, perDay) && <p className="dialog-notice">{t('{n} of {max} messages today', { n: sent, max: perDay })}</p>}
      {children}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

interface SwitchProps {
  on: boolean;
  busy: boolean;
  onChange: (on: boolean) => void;
}

export function AssistantSwitch({ on, onChange, busy }: SwitchProps) {
  return (
    <SwitchRow
      label={t('Also when the assistant wants to tell me something')}
      hint={t('Such as a cancelled train or a reminder you asked for. It stands on the board too.')}
      checked={on}
      disabled={busy}
      onChange={onChange}
    />
  );
}

/** Questions that somebody asks about a tile; they wait in the bell either way. */
export function AsksSwitch({ on, onChange, busy, hint }: SwitchProps & { hint: string }) {
  return <SwitchRow label={t('Questions from people I share tiles with')} hint={hint} checked={on} disabled={busy} onChange={onChange} />;
}
