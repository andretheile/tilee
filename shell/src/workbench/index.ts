// The workbench: what makes the person's tiles work. Their set-up, scripts, jobs, keys and projects, the computer at home
// and the mailbox they read, the database, and where the person's AI runs. The page puts it where it shows
// (page/workbench.tsx); no other area knows it.

export { AskedKeys } from './AskedKeys.tsx';
export { lookForConnect } from './connect.ts';
export { ConnectScript } from './ConnectDialog.tsx';
export { ConnectorsSettings } from './ConnectorsSettings.tsx';
export { DatabaseSettings } from './DatabaseSettings.tsx';
export { JobRequestCards } from './JobRequests.tsx';
export { jobErrorText, jobs, putAwayJob, startJob, startRequested } from './jobs.ts';
export { KeysSettings } from './KeysSettings.tsx';
export { MailboxSettings } from './MailboxSettings.tsx';
export { useOnTile } from './OnTile.tsx';
export { loadProjects } from './projects.ts';
export { ProjectsSettings } from './ProjectsSettings.tsx';
export { scriptCard } from './Script.tsx';
export { SettingProposalsOf } from './SettingProposals.tsx';
export { SourcesSettings } from './SourcesSettings.tsx';
export { SurroundingsProvider, type Surroundings } from './surroundings.ts';
export { TileRunDialog } from './TileRunCard.tsx';
export { WorkspaceSettings } from './WorkspaceSettings.tsx';
