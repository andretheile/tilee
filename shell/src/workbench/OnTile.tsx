// What the workbench adds to a tile of the person's own: what stands over its body or in its place (its set-up, its job, its
// script, the question whether it may run at home), the commands in its menu, and the windows those open.

import { useState } from 'react';
import { JobIcon, KeyIcon, PencilIcon, PlugIcon, SettingsIcon, SwitchIcon, WrenchIcon } from '../parts/icons.tsx';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { withFocus, type OwnTile, type TileAddition, type TileCommand } from '../parts/tile-additions.ts';
import { wall } from '../parts/wall.ts';
import { canReach } from '../rules/workspace.ts';
import { useKept, type WidgetReceives } from '../server/index.ts';
import { hasOwnPage, refreshes } from '../shared/index.ts';
import { shownConnect } from '../tile/index.ts';
import { actions, actionsBlocked, switchActionsOff, useActionsOf } from './actions.ts';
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
import { ActionsDialog, PushAddressDialog, ScriptDialog } from './windows.tsx';

type Open = 'actions' | 'home' | 'push' | 'script' | { jobsUnder: HTMLElement };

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
  const does = useActionsOf(name);
  const why = actionsBlocked(useKept(actions).value?.reason);
  const setup = useTileSetup({ tile: name, steps: startable?.setup, runsAt, project: manifest?.project });
  const project = useProject(acting ? undefined : startable?.project);
  if (!info || !manifest) return {};

  const runLine = runsAt ? tileRunLine(runsAt) : null;
  // On a board that lives on the hub, a tile whose script, query or job only a workspace runs stays as
  // it is and shows what it last had; it says so.
  const needsWorkspace = server && onHub && !reachable && (page || refreshes(manifest)) && Boolean(manifest.refresh ?? manifest.connect ?? manifest.jobs ?? manifest.actions ?? manifest.queries);
  const job = startable?.jobs !== undefined && its.some(running);
  // What its buttons do outside of it, once the person allowed it.
  const stand = startable?.actions && does?.stand;
  const offline = { disabled: !reachable, title: reachable ? undefined : t('Your AI is offline') };
  // What runs at the connector, for as long as it may. The yes to it is the person's own, never a page account's.
  const atHome = runsAt?.connectorId && !acting ? { connectorId: runsAt.connectorId, connector: runsAt.connector, tile: name } : null;
  const commands: (TileCommand | false | null | undefined | '')[] = [
    // While a step is open, the set-up card can be brought back.
    setup?.open && { key: 'setup', label: t('Set-up'), icon: <WrenchIcon size={14} />, run: setup.showCard },
    manifest.kind === 'script' && own && !onHub && !noBuilder && { key: 'script', label: t('Change the script…'), icon: <PencilIcon size={14} />, dialog: true, ...offline, run: withFocus(() => setOpen('script')) },
    startable?.jobs && its.length > 0 && { key: 'jobs', label: t('Jobs'), icon: <JobIcon size={14} />, dialog: true, rare: true, run: (button) => setOpen({ jobsUnder: button }) },
    stand === 'allowed' && { key: 'buttons', label: t('Its buttons work'), icon: <SwitchIcon size={14} />, checked: true, title: t('Switched off, the buttons of this tile do nothing outside of Tilee'), run: () => void switchActionsOff(name).catch(() => setOpen('actions')) },
    stand && { key: 'actions', label: t('What its buttons may do…'), icon: <KeyIcon size={14} />, dialog: true, rare: stand === 'allowed', run: withFocus(() => setOpen('actions')) },
    startable?.connect && { key: 'connect', label: shownConnect(manifest) ?? startable.connect.title, icon: <PlugIcon size={14} />, dialog: true, rare: true, ...offline, run: withFocus(() => void startConnect(name)) },
    // Its project's settings, where the package declares some: their card under Settings, Projects.
    project && hasSettings(project.settings) && onProjects && { key: 'project-settings', label: t('Settings of the project'), icon: <SettingsIcon size={14} />, dialog: true, rare: true, run: withFocus(() => onProjects(project.name)) },
    atHome && runsAt?.state !== 'refused' && runsAt?.state !== 'no_files' && { key: 'home', label: t('At home'), icon: <PlugIcon size={14} />, dialog: true, rare: true, run: withFocus(() => setOpen('home')) },
  ];
  return {
    strips: (runLine !== null || needsWorkspace || job || stand === 'waiting' || (stand === 'allowed' && why !== null)) && (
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
        {stand === 'allowed' && why !== null && (
          <p className="tile-needs-workspace" role="note">
            {why}
          </p>
        )}
        {stand === 'waiting' && <ActionsWait more={does?.at !== undefined} onOpen={wall ? undefined : () => setOpen('actions')} />}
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
    onJobs: startable?.jobs && !wall ? (button) => setOpen({ jobsUnder: button }) : undefined,
    onActions: stand && !wall ? () => setOpen('actions') : undefined,
    onPush: page ? () => setOpen('push') : undefined,
  };
}

/** What its buttons do waits for the person's yes. On a wall it says so without the button: whoever passes by is not to answer. `more`: they allowed less before. */
function ActionsWait({ more, onOpen }: { more: boolean; onOpen: (() => void) | undefined }) {
  return (
    <div className="tile-refresh-error tile-retrying" role="note" data-testid="tile-actions-wait">
      <SwitchIcon size={12} />
      <p>{more ? t('This tile asks for more than you allowed. Its buttons work again once you allow it.') : t('The buttons of this tile work once you allow them.')}</p>
      {onOpen && (
        <button type="button" className="button button-small" aria-haspopup="dialog" onClick={onOpen}>
          {t('Look and allow')}
        </button>
      )}
    </div>
  );
}

function Windows({ open, tile, title, receives, atHome, onClose }: { open: Open | null; tile: string; title: string; receives?: WidgetReceives; atHome: AtHome | null; onClose: () => void }) {
  const at = { tile, title, onClose };
  if (open === 'home') return atHome && <TileRunDialog {...atHome} title={title} onClose={onClose} />;
  if (open === 'actions') return <ActionsDialog {...at} />;
  if (open === 'push') return <PushAddressDialog {...at} receives={receives} />;
  if (open === 'script') return <ScriptDialog {...at} />;
  return open && <JobsWindow {...at} anchor={open.jobsUnder} />;
}
