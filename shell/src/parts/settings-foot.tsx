// The foot of the settings window (settings/SettingsWindow.tsx). An entry saves what is switched or chosen in it
// at once, so the window has no button that ends it. A form with a button of its own says so: a long
// one puts its buttons at the window's foot, where they stay in view (`SettingsFoot`), and each says
// while something typed in it is not saved (`useUnsaved`). The window then asks before it leaves it.

import { createContext, useContext, useEffect, useId } from 'react';
import { createPortal } from 'react-dom';

export interface SettingsShell {
  /** The window's foot, once it is there. */
  foot: HTMLElement | null;
  /** A form's mark, by an id of its own: whether something typed in it is not saved. */
  mark: (id: string, unsaved: boolean) => void;
}

export const SettingsShellContext = createContext<SettingsShell | null>(null);

/** The buttons of an entry's form, at the window's foot; a submit button names its form (`form`). */
export function SettingsFoot({ children }: { children: React.ReactNode }) {
  const foot = useContext(SettingsShellContext)?.foot;
  return foot ? createPortal(children, foot) : null;
}

/**
 * Says that something typed here is not saved yet. What is on its way is not: it is carried out with the
 * window closed too, also where it waits for the workspace to wake. Outside the settings window it does nothing.
 */
export function useUnsaved(unsaved: boolean): void {
  const mark = useContext(SettingsShellContext)?.mark;
  const id = useId();
  useEffect(() => {
    if (!unsaved || !mark) return;
    mark(id, true);
    return () => mark(id, false);
  }, [mark, id, unsaved]);
}
