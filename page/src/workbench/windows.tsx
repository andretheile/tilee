// The windows of the workbench, for whoever opens them. What is in them (opened.ts) comes soon after the board.

import { chunk } from '../chunks.ts';
import { lateWindow } from '../parts/Late.tsx';
import { closeConnect, useConnecting } from './connect.ts';

export const loadWorkbench = chunk(() => import('./opened.ts'));

export const ActionsDialog = lateWindow(loadWorkbench, (opened) => opened.ActionsDialog);
export const PushAddressDialog = lateWindow(loadWorkbench, (opened) => opened.PushAddressDialog);
export const ScriptDialog = lateWindow(loadWorkbench, (opened) => opened.ScriptDialog);
const ConnectDialog = lateWindow(loadWorkbench, (opened) => opened.ConnectDialog);

/** The script that is under way, over whatever page is open. */
export function ConnectScript() {
  const connect = useConnecting();
  return connect && <ConnectDialog key={connect.tile} connect={connect} onClose={closeConnect} />;
}
