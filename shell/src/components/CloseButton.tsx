// The button in a window's head that closes it: a cross, or an arrow back where the window was opened
// from another one, which then shows again (windows.ts).

import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.ts';
import { subscribeWindows } from '../windows.ts';
import { BackIcon, CloseIcon } from './icons.tsx';

export function CloseButton({ onClick, label }: { onClick: () => void; /** What it does, where closing does more than that. */ label?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const read = () => setOver(ref.current?.closest('dialog')?.hasAttribute('data-over') ?? false);
    read();
    return subscribeWindows(read);
  }, []);
  const name = label ?? (over ? t('Back') : t('Close'));
  return (
    <button ref={ref} type="button" className="icon-button window-close" aria-label={name} title={over ? name : undefined} onClick={onClick}>
      {over ? <BackIcon size={14} /> : <CloseIcon size={14} />}
    </button>
  );
}
