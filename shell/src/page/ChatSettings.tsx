// The settings where the plain chat is all there is, on a server without boards. They are the board's own window
// (settings.tsx) with the entries that are left, on the chat's plain ground, and closing it leads back to the chat.

import { openSettings, settingsFocus } from '../parts/settings-window.ts';
import type { BoardResponse } from '../server/index.ts';
import { SettingsFrame } from '../settings/index.ts';
import { settingsOfPath } from '../words/settings-place.ts';
import { WithEntry } from './entry.tsx';
import { Settings } from './settings.tsx';

/** The conversation from which this page was opened, or a new one. */
function toChat(): void {
  const from = document.referrer === '' ? null : new URL(document.referrer);
  window.location.replace(from?.origin === window.location.origin && /^\/chat(?:\/|$)/.test(from.pathname) ? from.pathname : '/chat');
}

export function ChatSettings({ path, board }: { path: string; board: BoardResponse }) {
  const settings = settingsOfPath(path);
  const focus = settingsFocus.use();
  // At any other address the page is on its way to the chat (BoardApp.tsx).
  if (!settings) return null;
  return (
    <WithEntry board={board}>
      <SettingsFrame onClose={toChat}>
        {(frame) => <Settings frame={frame} board={board} asked={settings.at} focus={focus} onChoose={openSettings} onClose={toChat} onFirstSteps={toChat} />}
      </SettingsFrame>
    </WithEntry>
  );
}
