// The frame that the page's small windows have in common: a modal dialog that is open while it is mounted, and its head
// with the title, the way to more about it, and the close button.

import { useEffect, useRef } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { WithHint } from '../components/Hint.tsx';
import { useWindow } from '../windows.ts';

/** A modal dialog that is open while it is mounted, and gives the focus back to what had it. */
export function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    return () => {
      if (dialog?.open) dialog.close();
      if (opener.current?.isConnected) opener.current.focus();
    };
  }, []);
  useWindow(ref);
  const props = {
    ref,
    // Escape: the dialog's own cancel, and nothing under it.
    onCancel: (event: React.SyntheticEvent) => {
      event.preventDefault();
      onClose();
    },
    onClick: (event: React.MouseEvent) => {
      event.stopPropagation();
      if (event.target === ref.current) onClose();
    },
    // Inside a tile's bar: nothing of a press or a key here is the tile's.
    onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
  };
  return props;
}

export function Head({ id, title, lead, hint, onClose }: { id: string; title: string; lead?: string; hint?: React.ReactNode; onClose: () => void }) {
  return (
    <header className="dialog-head">
      <div>
        <WithHint about={title} hint={hint}>
          <h2 id={id}>{title}</h2>
        </WithHint>
        {lead && <p className="dialog-lead">{lead}</p>}
      </div>
      <CloseButton onClick={onClose} />
    </header>
  );
}
