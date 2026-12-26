// The windows of the workbench, for whoever opens them. What is in them (opened.ts) comes soon after the board.

import { useEffect } from 'react';
import { chunk, loadSoon } from '../chunks.ts';
import { lateWindow } from '../parts/Late.tsx';
import { closeConnect, useConnecting } from './connect.ts';

const load = chunk(() => import('./opened.ts'));

/** Has the page load them before anybody opens one. `there`: this page can. */
export function useWorkbenchSoon(there: boolean): void {
  useEffect(() => (there ? loadSoon(load) : undefined), [there]);
}

export const PushAddressDialog = lateWindow(load, (opened) => opened.PushAddressDialog);
export const ScriptDialog = lateWindow(load, (opened) => opened.ScriptDialog);
const ConnectDialog = lateWindow(load, (opened) => opened.ConnectDialog);

/** The script that is under way, over whatever page is open. */
export function ConnectScript() {
  const connect = useConnecting();
  return connect && <ConnectDialog key={connect.tile} connect={connect} onClose={closeConnect} />;
}
