// What stands in an entry beside other things, such as the language in "Your account": under its own name, with what there is
// to know of it behind a "?". It is there for whom it is offered, and comes into view when an address, a notice or the
// search leads to it.

import { createContext, useContext, useId, useRef, type ReactNode } from 'react';
import { WithHint } from '../parts/Hint.tsx';
import { useReveal } from '../parts/hooks.ts';
import { entryName, type SettingsPart, type SettingsSpot } from '../words/settings-place.ts';
import { spotLead } from './entries.ts';
import { isOffered, type Here } from './offered.ts';

/** What the window tells the parts: for whom it is open, and what was asked for. */
export const PartsContext = createContext<{ here: Here; asked: SettingsSpot | null }>({ here: { board: null, me: null, options: null }, asked: null });

/** `hint`: what stands behind the "?", in place of the part's lead. */
export function Part({ of, hint, children }: { of: SettingsPart; hint?: ReactNode; children: ReactNode }) {
  const { here, asked } = useContext(PartsContext);
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();
  useReveal(ref, asked === of);
  if (!isOffered(of, here)) return null;
  const name = entryName(of, here);
  return (
    <section ref={ref} className="settings-part" data-part={of} aria-labelledby={titleId} tabIndex={-1}>
      <WithHint about={name} hint={hint ?? spotLead(of, here)}>
        <h3 className="settings-part-name" id={titleId}>
          {name}
        </h3>
      </WithHint>
      {children}
    </section>
  );
}
