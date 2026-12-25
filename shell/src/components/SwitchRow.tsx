// A setting that is on or off: its name with the switch before it, a "?" for what it means, and under it
// only what the person must see (`note`: what it does to others, why it is off).

import { useId } from 'react';
import { WithHint } from './Hint.tsx';

interface SwitchRowProps {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  /** On its way to the server; it stays pressable, so that the keyboard keeps its place. */
  busy?: boolean;
  hint?: React.ReactNode;
  note?: React.ReactNode;
}

export function SwitchRow({ label, checked, onChange, disabled, busy, hint, note }: SwitchRowProps) {
  const id = useId();
  return (
    <WithHint about={label} hint={hint}>
      <label className="page-switch">
        <span className="switch">
          <input type="checkbox" role="switch" aria-label={label} aria-describedby={note ? id : undefined} aria-busy={busy || undefined} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
          <span />
        </span>
        <span className="page-switch-text">
          <span className="page-switch-name">{label}</span>
          {note && (
            <span className="field-hint" id={id}>
              {note}
            </span>
          )}
        </span>
      </label>
    </WithHint>
  );
}
