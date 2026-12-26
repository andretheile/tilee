// What the workbench adds to a tile of the person's own: what stands over its body or in its place (its set-up, its job, its
// script, the question whether it may run at home), the commands in its menu, and the windows those open.

import { useState } from 'react';
import { JobIcon, PencilIcon, PlugIcon, SettingsIcon, WrenchIcon } from '../parts/icons.tsx';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { withFocus, type OwnTile, type TileAddition, type TileCommand } from '../parts/tile-additions.ts';
import { canReach } from '../rules/workspace.ts';
import type { WidgetReceives } from '../server/index.ts';
import { hasOwnPage, refreshes } from '../shared/index.ts';
import { shownConnect } from '../tile/index.ts';
import { startConnect } from './connect.ts';
import { running, useJobsOf } from './jobs.ts';
import { JobStrip } from './JobStrip.tsx';
import { JobsWindow } from './JobsWindow.tsx';
import { hasSettings, useProject } from './projects.ts';
import { ScriptBody } from './Script.tsx';
import { useTileSetup } from './setup.ts';
import { SetupCard } from './SetupCard.tsx';
import { tileRunLine, waitsForYes } from './tile-run.ts';
import type { AtHome } from './TileRunBody.tsx';
import { TileRunCard, TileRunDialog } from './TileRunCard.tsx';
import { PushAddressDialog, ScriptDialog } from './windows.tsx';

type Open = 'home' | 'push' | 'script' | { jobsUnder: HTMLElement };

export function useOnTile({ name, title, board, info, onProjects }: OwnTile): TileAddition {
  const { onHub, acting, noBuilder } = session.use();
  const [open, setOpen] = useState<Open | null>(null);
  // A tile that runs at the connector: the person chose to see it before saying yes.
  const [notNow, setNotNow] = useState(false);
  const server = board.mode === 'server';
  const manifest = info?.manifest;
  const page = manifest !== undefined && hasOwnPage(manifest);
  // Its scripts run from the working folder, which is what the owner's draft shows: what starts one is offered there only.
  const own = server && (board.view ?? 'draft') === 'draft';
  const startable = own && page ? manifest : undefined;
  const runsAt = own ? info?.runsAt : undefined;
  const reachable = canReach(board.workspace);
  const its = useJobsOf(name);
  const setup = useTileSetup({ tile: name, steps: startable?.setup, runsAt, project: manifest?.project });
  const project = useProject(acting ? undefined : startable?.project);
  if (!info || !manifest) return {};

  const runLine = runsAt ? tileRunLine(runsAt) : null;
  // On a board that lives on the hub, a tile whose script, query or job only a workspace runs stays as
  // it is and shows what it last had; it says so.
  const needsWorkspace = server && onHub && !reachable && (page || refreshes(manifest)) && Boolean(manifest.refresh ?? manifest.connect ?? manifest.jobs ?? manifest.queries);
  const job = startable?.jobs !== undefined && its.some(running);
  const offline = { disabled: !reachable, title: reachable ? undefined : t('Your AI is offline') };
  // What runs at the connector, for as long as it may. The yes to it is the person's own, never a page account's.
  const atHome = runsAt?.connectorId && !acting ? { connectorId: runsAt.connectorId, connector: runsAt.connector, tile: name } : null;
  const commands: (TileCommand | false | null | undefined | '')[] = [
    // While a step is open, the set-up card can be brought back.
    setup?.open && { key: 'setup', label: t('Set-up'), icon: <WrenchIcon size={14} />, run: setup.showCard },
    manifest.kind === 'script' && own && !onHub && !noBuilder && { key: 'script', label: t('Change the script…'), icon: <PencilIcon size={14} />, dialog: true, ...offline, run: withFocus(() => setOpen('script')) },
    startable?.jobs && its.length > 0 && { key: 'jobs', label: t('Jobs'), icon: <JobIcon size={14} />, dialog: true, rare: true, run: (button) => setOpen({ jobsUnder: button }) },
    startable?.connect && { key: 'connect', label: shownConnect(manifest) ?? startable.connect.title, icon: <PlugIcon size={14} />, dialog: true, rare: true, ...offline, run: withFocus(() => void startConnect(name)) },
    // Its project's settings, where the package declares some: their card under Settings, Projects.
    project && hasSettings(project.settings) && onProjects && { key: 'project-settings', label: t('Settings of the project'), icon: <SettingsIcon size={14} />, dialog: true, rare: true, run: withFocus(() => onProjects(project.name)) },
    atHome && runsAt?.state !== 'refused' && runsAt?.state !== 'no_files' && { key: 'home', label: t('At home'), icon: <PlugIcon size={14} />, dialog: true, rare: true, run: withFocus(() => setOpen('home')) },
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
        {job && <JobStrip tile={name} />}
      </>
    ),
    instead:
      manifest.kind === 'script'
        ? { card: <ScriptBody status={info.refresh} /> }
        : atHome && runsAt && waitsForYes(runsAt) && !notNow
          ? { card: <TileRunCard {...atHome} title={title} changed={runsAt.state === 'changed'} onNotNow={() => setNotNow(true)} /> }
          : setup && !setup.known
            ? 'unknown'
            : setup?.card
              ? { card: <SetupCard setup={setup} tile={name} manifest={manifest} onProjects={onProjects} runsAt={runsAt} /> }
              : null,
    commands: commands.filter((command): command is TileCommand => Boolean(command)),
    windows: <Windows open={open} tile={name} title={title} receives={manifest.refresh?.receives} atHome={atHome} onClose={() => setOpen(null)} />,
    onPush: page ? () => setOpen('push') : undefined,
  };
}

function Windows({ open, tile, title, receives, atHome, onClose }: { open: Open | null; tile: string; title: string; receives?: WidgetReceives; atHome: AtHome | null; onClose: () => void }) {
  const at = { tile, title, onClose };
  if (open === 'home') return atHome && <TileRunDialog {...atHome} title={title} onClose={onClose} />;
  if (open === 'push') return <PushAddressDialog {...at} receives={receives} />;
  if (open === 'script') return <ScriptDialog {...at} />;
  return open && <JobsWindow {...at} anchor={open.jobsUnder} />;
}
