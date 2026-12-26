// The handle of a new account while it is chosen: suggested from the name, and looked up at the hub.

import { useEffect, useState } from 'react';
import { handlesFromName } from '../../rules/handle-from-name.ts';
import { t } from '../../i18n/index.ts';
import { ask } from '../../server/index.ts';

/** What the hub said of a handle, as a sentence. */
export interface Checked {
  handle: string;
  text: string;
  ok: boolean;
}

/** `fixed` is the invitation's handle, which nobody changes. */
export function useNewHandle(name: string, fixed: string | null): { handle: string; setHandle: (typed: string) => void; checked: Checked | null } {
  // The handle the person typed; until then one suggested from their name, the next one when it is taken.
  const [typedHandle, setHandle] = useState<string | null>(fixed);
  const [inUse, setInUse] = useState<readonly string[]>([]);
  const suggested = handlesFromName(name);
  const [free, next = null] = suggested.filter((one) => !inUse.includes(one));
  const handle = typedHandle ?? free ?? suggested[0] ?? '';
  /** What is suggested in its place when it is taken; nothing in place of one the person typed. */
  const instead = typedHandle === null ? next : null;
  const [checked, setChecked] = useState<Checked | null>(null);

  // Whether the handle can be had, a moment after typing stops.
  useEffect(() => {
    if (fixed !== null || handle === '') {
      setChecked(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      ask('GET /api/signup/handle', { query: { handle } }).then(
        (answer) => {
          if (!active) return;
          if (!answer.available && instead !== null) {
            setInUse((all) => [...all, answer.handle]);
            return;
          }
          const shown = `@${answer.handle}`;
          if (answer.available) setChecked({ handle: answer.handle, ok: true, text: t('{handle} is free', { handle: shown }) });
          else if (answer.problem === 'taken') setChecked({ handle: answer.handle, ok: false, text: t('{handle} is taken. Try another one.', { handle: shown }) });
          else if (answer.problem === 'reserved' && answer.handle.length >= 3) setChecked({ handle: answer.handle, ok: false, text: t('{handle} is reserved. Try another one.', { handle: shown }) });
          else setChecked({ handle: answer.handle, ok: false, text: t('A handle needs at least 3 characters: lowercase letters, digits, - and _, starting with a letter or a digit.') });
        },
        () => active && setChecked(null),
      );
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [handle, instead, fixed]);
  return { handle, setHandle, checked };
}
