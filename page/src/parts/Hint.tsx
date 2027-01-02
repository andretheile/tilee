// The "?" beside a title or a label: what helps now and then, for whoever asks. It opens on a press, over
// everything, so that nothing moves and nobody has to read past it. Never the place for what a person must
// know first (what cannot be undone, who will see something, why a control is off): that is said in sight.

import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { useDismiss } from './hooks.ts';
import { t } from '../i18n/index.ts';

/** Space to the button and to the edges of the screen. */
const GAP = 6;
const EDGE = 12;

/** `about`: the title or label it stands beside, for whoever hears the page. */
export function Hint({ about, children }: { about: string; children: React.ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        type="button"
        ref={button}
        className="hint-mark"
        data-hint-of={id}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true">?</span>
        <span className="sr-only">{t('About “{title}”', { title: about })}</span>
      </button>
      {open && (
        <HintBox id={id} button={button} onClose={close}>
          {children}
        </HintBox>
      )}
    </>
  );
}

/** Safari before 17 and Firefox before 125 have no popovers: there it is an element like any other, in the same place on the screen. */
const canPop = (): boolean => 'showPopover' in HTMLElement.prototype;

function HintBox({ id, button, onClose, children }: { id: string; button: React.RefObject<HTMLButtonElement | null>; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || !button.current) return;
    // Over an open window too, and over whatever that window cuts off.
    if (canPop() && !box.matches(':popover-open')) box.showPopover();
    const at = button.current.getBoundingClientRect();
    const { width, height } = box.getBoundingClientRect();
    // With larger text the window it is in is zoomed, and the box's own pixels with it.
    const zoom = width / box.offsetWidth || 1;
    const below = at.bottom + GAP;
    const top = below + height <= window.innerHeight - EDGE ? below : Math.max(EDGE, at.top - GAP - height);
    const left = Math.max(EDGE, Math.min(at.left, window.innerWidth - EDGE - width));
    box.style.top = `${top / zoom}px`;
    box.style.left = `${left / zoom}px`;
  }, [button]);
  useDismiss(ref, onClose, `[data-hint-of="${id}"]`);
  return (
    <div ref={ref} id={id} className="hint" popover={canPop() ? 'manual' : undefined}>
      {children}
    </div>
  );
}

/** A title, or whatever a hint belongs to, with its "?" beside it; without a `hint`, itself alone. */
export function WithHint({ about, hint, children }: { about: string; hint?: React.ReactNode; children: React.ReactNode }) {
  if (!hint) return children;
  return (
    <div className="with-hint">
      {children}
      <Hint about={about}>{hint}</Hint>
    </div>
  );
}

/** A field with its label, and a "?" for what helps now and then; `children` gets the id the label is for. */
export function Field({ label, hint, className, children }: { label: string; hint?: React.ReactNode; className?: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <div className={className ? `field ${className}` : 'field'}>
      <WithHint about={label} hint={hint}>
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
      </WithHint>
      {children(id)}
    </div>
  );
}

/** Whether so little of a limit is left that the person may have to act: only then is it counted. */
export const littleLeft = (used: number, limit: number): boolean => used >= limit * 0.8;
