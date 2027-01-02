// The person's workspace, in which their AI works and their tiles' scripts run: how it stands, having it there when
// something needs it, and why something did not reach it. Every area may ask.

export { useWaking, useWorkspace, whenWorkspaceSaid, whyNotThere, workspace, workspaceIs, type NotThere } from './state.ts';
export { setSleep, untilThere, wake } from './wake.ts';
export { sayingWhy } from './why.ts';
