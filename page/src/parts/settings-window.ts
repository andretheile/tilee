// Opens and closes the settings window, from wherever on the page. It shows over the board while the address is one of its
// own; who draws it is no matter here.

import { navigate, pushedEntry, SETTINGS_ENTRY } from './hooks.ts';
import { settingsOfPath, settingsPath, type SettingsFocus, type SettingsSpot } from '../words/settings-place.ts';
import { store } from './store.ts';

/** The part of an entry that the window shows first. */
export const settingsFocus = store<SettingsFocus>(null);

/**
 * Opens the window at an entry or a part of one, or at none. One that is open changes what it shows in place, and the same
 * of it first unless `at` says another. From another page than the board, closing it goes back there. What has a page of
 * its own opens that.
 */
export function openSettings(spot: SettingsSpot | null = null, at?: SettingsFocus): void {
  const open = settingsOfPath(window.location.pathname) !== null;
  if (!open || at !== undefined) settingsFocus.set(at ?? null);
  const path = settingsPath(spot);
  if (settingsOfPath(path) === null) return navigate(path, { replace: open });
  navigate(path, open ? { replace: true, state: window.history.state, scroll: false } : { state: { [SETTINGS_ENTRY]: true }, scroll: false });
}

// The browser goes back a moment after it is asked to. A second close before that (one Escape can bring the window's cancel
// and its close) must not go back again, out of the board.
let closing = false;

export function closeSettings(): void {
  if (closing || settingsOfPath(window.location.pathname) === null) return;
  settingsFocus.set(null);
  if (!pushedEntry(SETTINGS_ENTRY)) return navigate('/', { replace: true, scroll: false });
  closing = true;
  window.addEventListener('popstate', () => (closing = false), { once: true });
  window.history.back();
}
