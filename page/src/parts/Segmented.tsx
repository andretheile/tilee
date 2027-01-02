// One of a few choices, side by side in one frame, as radio buttons.

import { useId, type CSSProperties } from 'react';

type Value = string | boolean | undefined;

export interface Choice<T extends Value> {
  value: T;
  label: string;
  /** What it is called, where the label only shows it. */
  name?: string;
  className?: string;
  style?: CSSProperties;
}

interface SegmentedProps<T extends Value> {
  /** What is chosen here. */
  label: string;
  /** A class besides `segmented`. */
  className?: string;
  value: T;
  choices: readonly Choice<T>[];
  onChoose: (value: T) => void;
}

export function Segmented<T extends Value>({ label, className, value: chosen, choices, onChoose }: SegmentedProps<T>) {
  const group = useId();
  return (
    <div className={className ? `segmented ${className}` : 'segmented'} role="radiogroup" aria-label={label}>
      {choices.map(({ value, label, name, className, style }) => (
        <label key={String(value)} title={name}>
          <input type="radio" name={group} aria-label={name} checked={chosen === value} onChange={() => onChoose(value)} />
          <span className={className} style={style}>
            {label}
          </span>
        </label>
      ))}
    </div>
  );
}
