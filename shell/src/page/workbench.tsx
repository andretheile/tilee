// Puts the workbench where the page shows it: on the person's own tiles, their set-up, their jobs, their script, and what
// of them runs at home.

import { useState, useSyncExternalStore } from 'react';
import { client } from '../board-client.ts';
import { changesTiles, tileOffers } from '../components/Tile.tsx';
import { JobStrip, JobsWindow, useHasJobs, useJobRunning } from '../components/Jobs.tsx';
import { hasSettings } from '../components/ProjectSettings.tsx';
import { PushAddressDialog } from '../components/PushAddress.tsx';
import { ScriptBody, scriptCard, ScriptCardActions, ScriptDialog } from '../components/Script.tsx';
import { tileRunLine, TileRunCard, TileRunDialog, waitsForYes } from '../components/TileRun.tsx';
import { TileSetupCard, useProject, useTileSetup } from '../components/TileSetup.tsx';
import { JobIcon, PencilIcon, PlugIcon, SettingsIcon, WrenchIcon } from '../components/icons.tsx';
import { ownCards } from '../gallery/index.ts';
import { t } from '../i18n/index.ts';
import { withFocus, type OwnTile, type TileAddition, type TileCommand } from '../parts/tile-additions.ts';
import { canReach } from '../rules/workspace.ts';
import { hasOwnPage, refreshes } from '../shared/index.ts';
import { shownConnect } from '../tile-names.ts';

type Window = 'home' | 'push' | 'script' | { jobsUnder: HTMLElement };

function useWorkbench({ name, title, board, info, onProjects }: OwnTile): TileAddition {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [open, setOpen] = useState<Window | null>(null);
  // A tile that runs at the connector: the person chose to see it before saying yes.
  const [notNow, setNotNow] = useState(false);
  const server = board.mode === 'server';
  const manifest = info?.manifest;
  const page = manifest !== undefined && hasOwnPage(manifest);
  // Its scripts run from the working folder, which is what the owner's draft shows: what starts one is offered there only.
  const own = server && (board.view ?? 'draft') === 'draft';
  const startable = own && page ? manifest : undefined;
  const runsAt = own ? info?.runsAt : undefined;
  // The yes to what runs at the connector is the person's own, never a page account's.
  const acting = state.actor !== null;
  const reachable = canReach(board.workspace);
  const hasJobs = useHasJobs(client, name);
  const jobRunning = useJobRunning(client, name);
  const setup = useTileSetup({ client, name, steps: startable?.setup, handle: board.user ?? '', runsAt, project: manifest?.project });
  const project = useProject(client, acting ? undefined : startable?.project);
  if (!info || !manifest) return {};

  const runLine = runsAt ? tileRunLine(runsAt) : null;
  // On a board that lives on the hub, a tile whose script, query or job only a workspace runs stays as
  // it is and shows what it last had; it says so.
  const needsWorkspace =
    server && state.workspaceMode === 'hub' && !reachable && (page || refreshes(manifest)) && Boolean(manifest.refresh ?? manifest.connect ?? manifest.jobs ?? manifest.queries);
  const job = jobRunning && startable?.jobs !== undefined;
  const offline = { disabled: !reachable, title: reachable ? undefined : t('Your AI is offline') };
  const close = () => setOpen(null);
  const commands: (TileCommand | false | null | undefined | '')[] = [
    // While a step is open, the set-up card can be brought back.
    setup?.open && { key: 'setup', label: t('Set-up'), icon: <WrenchIcon size={14} />, run: setup.showCard },
    manifest.kind === 'script' && changesTiles(board, client) && { key: 'script', label: t('Change the script…'), icon: <PencilIcon size={14} />, dialog: true, ...offline, run: withFocus(() => setOpen('script')) },
    startable?.jobs && hasJobs && { key: 'jobs', label: t('Jobs'), icon: <JobIcon size={14} />, dialog: true, rare: true, run: (button) => setOpen({ jobsUnder: button }) },
    startable?.connect && { key: 'connect', label: shownConnect(manifest) ?? startable.connect.title, icon: <PlugIcon size={14} />, dialog: true, rare: true, ...offline, run: withFocus(() => void client.startConnect(name)) },
    // Its project's settings, where the package declares some: their card under Settings, Projects.
    project && hasSettings(project.settings) && onProjects && { key: 'project-settings', label: t('Settings of the project'), icon: <SettingsIcon size={14} />, dialog: true, rare: true, run: withFocus(() => onProjects(project.name)) },
    // What runs at the connector, and the yes to it.
    runsAt?.connectorId && !acting && runsAt.state !== 'refused' && runsAt.state !== 'no_files' && { key: 'home', label: t('At home'), icon: <PlugIcon size={14} />, dialog: true, rare: true, run: withFocus(() => setOpen('home')) },
  ];
  return {
    strips: (runLine !== null || needsWorkspace || job) && (
      <>
        {runLine !== null && (
          <p className="tile-needs-workspace" role="note" data-testid="tile-run-line">
            {runLine}
          </p>
        )}
        {needsWorkspace && (
          <p className="tile-needs-workspace" role="note">
            {t('This tile needs an AI of your own to stay current. It shows what it last had.')}
          </p>
        )}
        {job && <JobStrip widget={name} client={client} />}
      </>
    ),
    instead:
      manifest.kind === 'script'
        ? { card: <ScriptBody status={info.refresh} /> }
        : runsAt && !acting && waitsForYes(runsAt) && !notNow
          ? { card: <TileRunCard client={client} runsAt={runsAt} widget={name} title={title} onNotNow={() => setNotNow(true)} /> }
          : setup && !setup.known
            ? 'unknown'
            : setup?.card
              ? { card: <TileSetupCard setup={setup} name={name} manifest={manifest} client={client} online={reachable} onProjects={onProjects} runsAt={runsAt} /> }
              : null,
    commands: commands.filter((command): command is TileCommand => Boolean(command)),
    windows: (
      <>
        {open === 'home' && runsAt?.connectorId && <TileRunDialog client={client} connectorId={runsAt.connectorId} connector={runsAt.connector} widget={name} title={title} onClose={close} />}
        {open === 'push' && <PushAddressDialog name={name} title={title} client={client} onClose={close} />}
        {open === 'script' && <ScriptDialog client={client} widget={name} title={title} onClose={close} />}
        {open !== null && typeof open === 'object' && <JobsWindow anchor={open.jobsUnder} widget={name} title={title} client={client} online={reachable} onClose={close} />}
      </>
    ),
    onPush: page ? () => setOpen('push') : undefined,
  };
}

tileOffers.add(useWorkbench);
ownCards.add({ key: 'script', ...scriptCard, Actions: (card) => <ScriptCardActions {...card} client={client} /> });
