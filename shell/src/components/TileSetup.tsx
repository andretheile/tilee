// Server mode: a tile's set-up card. A tile whose widget.json names `setup` (hub/src/shared/setup.ts)
// shows, in the place of its own page, the steps that set it up, while one is not done: on the
// owner's own board, where its connect script, its jobs and its secrets can be started or entered
// today, and nowhere else (Tile.tsx decides).
//
// The page draws the card; the tile's page never does. What the tile brings is shown as text only: a
// step's title, as the hub checked it and cut here again. Which steps are done comes from the tile's
// data, read as data from outside (setupDone); a secret's step is done also once the workspace says
// the secret is set, or, for a tile whose script runs at the person's connector, the connector. A
// step that does `settings` is done only as the hub knows it, never by the tile's data: every
// required setting of the tile's project has a value and the person saved them once (the list of
// projects says so); a new required setting after an update opens it again. A step's button starts
// exactly what the tile's "Connect", the job's "Start" in the Jobs list, or the secret's field in the
// settings start, through their own code, with their checks, and only on the person's click; the
// settings' step shows the same form as the project's card under Settings, Projects.
//
// "Show the tile" shows the tile's page before every step is done (kept in this browser), and "Set-up"
// in the tile's menu brings the card back while a step is open. A tile too small for the list shows
// one line with the count, and its button opens the steps in a dialog.
//
// The page is read by people without technical knowledge: plain sentences, and "tile" for what the
// code calls a widget.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { settingsStepDone, setupAction, setupDone, SETUP_TITLE_MAX, type ProjectView, type TileRunInfo, type WidgetManifest, type WidgetSetupStep } from '@tilee/hub/shared';
import type { BoardClient } from '../client.ts';
import { t } from '../i18n/index.ts';
import { keepTilePageChosen, tilePageChosen } from '../tile-setup.ts';
import { CloseIcon, PlayIcon, PlugIcon, SpinnerIcon } from './icons.tsx';
import { JobAskField, JobDefinitionView, jobErrorText, jobsBlocked, JobStrip, useJobAnswer, useJobs } from './Jobs.tsx';
import { ProjectSettingsForm } from './ProjectSettings.tsx';
import { connectorSecretsNotice, secretsNotice, ValueForm, valueNote } from './Secrets.tsx';
import { Step, type StepState } from './Steps.tsx';
import { useWaking, waitingWord } from './Waking.tsx';
import { bodyRoom } from '../fit.ts';
import { shownStep, shownTitle } from '../tile-names.ts';

/** Below this width or height of the tile's body, the card is one line and its steps open in a dialog. */
const COMPACT_WIDTH = 260;
const COMPACT_HEIGHT = 190;

export interface TileSetup {
  steps: readonly WidgetSetupStep[];
  /** The ids of the steps that are done. */
  done: ReadonlySet<string>;
  /** Whether the tile's data has been read (or could not be). */
  known: boolean;
  /** A step is not done. */
  open: boolean;
  /** The card shows in the place of the tile's page. */
  card: boolean;
  /** Counts each time the card was asked for in the tile's menu, so that it takes the focus. */
  asked: number;
  showTile: () => void;
  showCard: () => void;
  /** The account's handle, for what this browser keeps. */
  handle: string;
}

interface UseTileSetupOptions {
  client: BoardClient;
  /** The widget's name. */
  name: string;
  /** The steps, where the card may show: the owner's own board, where the steps can be started. */
  steps: readonly WidgetSetupStep[] | undefined;
  /** The account's handle, for what this browser keeps. */
  handle: string;
  /** Its script runs at the person's connector: its secrets are the connector's. */
  runsAt?: TileRunInfo;
  /** The project the widget names: a `settings` step is its settings. */
  project?: string;
}

/** Whether a tile shows its set-up card, and what it knows of its steps; null for a tile without steps. */
export function useTileSetup({ client, name, steps, handle, runsAt, project }: UseTileSetupOptions): TileSetup | null {
  const has = Boolean(steps && steps.length > 0);
  const [data, setData] = useState<{ value: unknown } | null>(null);
  const [chosen, setChosen] = useState(() => (has ? tilePageChosen(handle, name) : false));
  const [asked, setAsked] = useState(0);
  const secretSteps = has && steps!.some((s) => setupAction(s.does)?.kind === 'secret');
  const secrets = useSyncExternalStore(client.subscribe, () => client.getState().secrets);
  const connectors = useSyncExternalStore(client.subscribe, () => client.getState().connectors);
  const atConnector = runsAt !== undefined;
  const settingsStep = has && Boolean(project) && steps!.some((s) => setupAction(s.does)?.kind === 'settings');
  const projectView = useProject(client, settingsStep ? project : undefined);

  // The tile's data, as its frame gets it: read once, and followed.
  useEffect(() => {
    if (!has) return;
    let live = true;
    const off = client.subscribeData(name, (entry) => live && setData({ value: entry.data }));
    client.ensureData(name).then(
      (entry) => live && setData({ value: entry.data }),
      // Data that cannot be read says nothing is done; the card then shows, never an error.
      () => live && setData((now) => now ?? { value: null }),
    );
    return () => {
      live = false;
      off();
    };
  }, [client, name, has]);

  // A secret's step is done once the workspace, or the connector the tile runs at, says the secret is
  // set: its list is kept while the tile has one.
  useEffect(() => {
    if (!secretSteps) return;
    if (atConnector) {
      void client.openConnectors();
      return () => client.dropConnectors();
    }
    void client.openSecrets();
    return () => client.dropSecrets();
  }, [client, secretSteps, atConnector]);

  const showTile = useCallback(() => {
    keepTilePageChosen(handle, name, true);
    setChosen(true);
  }, [handle, name]);
  const showCard = useCallback(() => {
    keepTilePageChosen(handle, name, false);
    setChosen(false);
    setAsked((n) => n + 1);
  }, [handle, name]);

  if (!has) return null;
  const fromData = setupDone(data?.value);
  const held = atConnector ? (connectors?.connectors.find((c) => c.name === runsAt.connector)?.secrets ?? []) : (secrets?.secrets ?? []);
  const set = new Set(held.map((s) => s.name));
  const done = new Set(
    steps!
      .filter((s) => {
        const action = setupAction(s.does);
        // The hub's word alone: a tile's data never says a project's settings are set.
        if (action?.kind === 'settings') return settingsStepDone(projectView?.settings);
        if (fromData.has(s.id)) return true;
        return action?.kind === 'secret' && set.has(action.name);
      })
      .map((s) => s.id),
  );
  const known = data !== null && (!settingsStep || projectView !== undefined);
  const open = known && steps!.some((s) => !done.has(s.id));
  return { steps: steps!, done, known, open, card: open && !chosen, asked, showTile, showCard, handle };
}

/** A text the tile brings, as text and never longer than a step's title may be. */
function bounded(text: string): string {
  return [...text].slice(0, SETUP_TITLE_MAX).join('');
}

interface TileSetupCardProps {
  setup: TileSetup;
  /** The widget's name. */
  name: string;
  manifest: WidgetManifest;
  client: BoardClient;
  /** The workspace takes a start now, also by waking for it (canReach). */
  online: boolean;
  /** Opens the settings at Projects; none where the page has no settings. */
  onProjects?: () => void;
  /** Its script runs at the person's connector: a secret's step enters the secret there. */
  runsAt?: TileRunInfo;
}

/** The card, in the tile's body: the whole list, or one line and a dialog where the tile is small. */
export function TileSetupCard({ setup, name, manifest, client, online, onProjects, runsAt }: TileSetupCardProps) {
  const ref = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const [compact, setCompact] = useState(false);
  const [dialog, setDialog] = useState(false);
  const count = setup.steps.filter((s) => setup.done.has(s.id)).length;

  useLayoutEffect(() => {
    const element = ref.current?.parentElement;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setCompact(element.clientWidth < COMPACT_WIDTH || bodyRoom(element) < COMPACT_HEIGHT);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Asked for in the tile's menu: the card's heading, or its button where it is one line, takes the focus.
  useEffect(() => {
    if (setup.asked === 0) return;
    (compact ? ref.current?.querySelector<HTMLElement>('.tile-setup-open') : headingRef.current)?.focus();
  }, [setup.asked, compact]);

  const body = (level: 3 | 4) => (
    <SetupBody
      setup={setup}
      name={name}
      manifest={manifest}
      client={client}
      online={online}
      level={level}
      onProjects={onProjects}
      onConnect={() => setDialog(false)}
      runsAt={runsAt}
    />
  );

  if (compact) {
    return (
      <section className="tile-setup tile-setup-compact" ref={ref} aria-labelledby={headingId} data-testid="tile-setup">
        <h4 className="tile-setup-count" id={headingId}>
          {t('Set-up: {done} of {n} done', { done: count, n: setup.steps.length })}
        </h4>
        <button type="button" className="button button-small button-primary tile-setup-open" aria-haspopup="dialog" onClick={() => setDialog(true)}>
          {t('Show the steps')}
        </button>
        {dialog && (
          <SetupDialog title={shownTitle(manifest)} onClose={() => setDialog(false)}>
            {/* What a job of the tile is doing, as the tile shows it above its body. */}
            {manifest.jobs && <JobStrip widget={name} client={client} />}
            {body(3)}
            <ShowTile setup={setup} />
          </SetupDialog>
        )}
      </section>
    );
  }

  return (
    <section className="tile-setup" ref={ref} aria-labelledby={headingId} data-testid="tile-setup">
      <h4 className="tile-setup-title" id={headingId} tabIndex={-1} ref={headingRef}>
        {t('Set-up')}
        <span className="tile-setup-progress">{t('{done} of {n} done', { done: count, n: setup.steps.length })}</span>
      </h4>
      {body(4)}
      <ShowTile setup={setup} />
    </section>
  );
}

function ShowTile({ setup }: { setup: TileSetup }) {
  return (
    <p className="tile-setup-foot">
      <button type="button" className="link-button" onClick={setup.showTile} title={t('Set-up in the tile’s menu brings the steps back.')}>
        {t('Show the tile')}
      </button>
    </p>
  );
}

function SetupDialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="dialog tile-setup-dialog" aria-labelledby={id} onClose={onClose}>
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id={id}>{t('Set-up of {title}', { title })}</h2>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>
        <div className="tile-setup tile-setup-in-dialog">{children}</div>
      </div>
    </dialog>
  );
}

interface SetupBodyProps {
  setup: TileSetup;
  name: string;
  manifest: WidgetManifest;
  client: BoardClient;
  online: boolean;
  /** The level of the steps' headings. */
  level: 3 | 4;
  onProjects?: () => void;
  /** A connect script was started: its own dialog follows. */
  onConnect: () => void;
  runsAt?: TileRunInfo;
}

function SetupBody({ setup, name, manifest, client, online, level, onProjects, onConnect, runsAt }: SetupBodyProps) {
  const jobs = useJobs(client);
  const project = useProject(client, manifest.project);
  const ready = !manifest.project || project?.state === 'ready';
  const first = setup.steps.findIndex((s) => !setup.done.has(s.id));
  const states: StepState[] = setup.steps.map((step, i) => {
    if (setup.done.has(step.id)) return 'done';
    if (i !== first || !ready) return 'blocked';
    const action = setupAction(step.does);
    const run = action?.kind === 'job' ? jobs?.jobs.find((j) => j.widget === name && j.job === action.job)?.run : undefined;
    return run?.state === 'running' ? 'going' : 'open';
  });
  const next = states.findIndex((s) => s === 'open' || s === 'going');

  return (
    <>
      <p className="tile-setup-lead">{t('A few steps set this tile up. Each one starts only when you press its button.')}</p>
      {manifest.project && <ProjectLine name={manifest.project} project={project} onProjects={onProjects} />}
      <ol className="first-steps-list tile-setup-list" aria-label={t('Steps')}>
        {setup.steps.map((step, i) => (
          <Step
            key={step.id}
            n={i + 1}
            state={states[i]!}
            next={i === next}
            level={(level + 1) as 4 | 5}
            title={bounded(shownStep(manifest, step))}
            reason={states[i] === 'blocked' ? (i === first ? t('Possible once the program for this tile is ready.') : t('Possible once the step before is done.')) : null}
          >
            {i === next && <StepAction step={step} name={name} manifest={manifest} client={client} online={online} onConnect={onConnect} runsAt={runsAt} handle={setup.handle} />}
          </Step>
        ))}
      </ol>
    </>
  );
}

/** The project the tile names, as the page knows it; undefined while not known, null when the workspace has none of that name. */
export function useProject(client: BoardClient, name: string | undefined): ProjectView | null | undefined {
  const projects = useSyncExternalStore(client.subscribe, () => client.getState().projects);
  useEffect(() => {
    if (name && !client.getState().projects) void client.loadProjects();
  }, [client, name]);
  if (!name || !projects) return undefined;
  return projects.projects.find((p) => p.name === name) ?? null;
}

/** The first line of a tile that names a project: whether its program is there. */
function ProjectLine({ name, project, onProjects }: { name: string; project: ProjectView | null | undefined; onProjects?: () => void }) {
  if (project === undefined) return null;
  const packages = project?.source === 'packages';
  const state = project?.state ?? 'missing';
  let text: string;
  if (state === 'ready') text = packages ? t('The packages for this tile are ready in your workspace.') : t('The program for this tile is ready in your workspace.');
  else if (state === 'fetching' || state === 'building') {
    text = packages
      ? t('The packages for this tile are being installed in your workspace.')
      : state === 'fetching'
        ? t('The program for this tile is being fetched into your workspace.')
        : t('The program for this tile is being set up in your workspace.');
  } else if (state === 'failed') text = project?.message ? t('The program for this tile could not be set up: {why}', { why: project.message }) : t('The program for this tile could not be set up.');
  else text = t('The program for this tile is not in your workspace yet.');
  const trouble = state === 'failed' || state === 'missing';
  return (
    <div className="tile-setup-project" data-state={state} data-project={name} role="status">
      <p>
        {state === 'fetching' || state === 'building' ? <SpinnerIcon size={11} /> : null} {text}
      </p>
      {trouble && onProjects && (
        <button type="button" className="button button-small" onClick={() => onProjects()}>
          {t('Open the projects in the settings')}
        </button>
      )}
    </div>
  );
}

interface StepActionProps {
  step: WidgetSetupStep;
  name: string;
  manifest: WidgetManifest;
  client: BoardClient;
  online: boolean;
  onConnect: () => void;
  runsAt?: TileRunInfo;
  handle: string;
}

/** The button of the next step: the tile's own connect script, job, secret or its project's settings, and nothing else. */
function StepAction({ step, name, manifest, client, online, onConnect, runsAt, handle }: StepActionProps) {
  const action = setupAction(step.does);
  if (action?.kind === 'connect' && manifest.connect) {
    return (
      <div className="first-step-actions">
        <button
          type="button"
          className="button button-small button-primary"
          title={online ? undefined : t('Your workspace is offline')}
          disabled={!online}
          onClick={() => {
            onConnect();
            void client.startConnect(name);
          }}
        >
          <PlugIcon size={12} />
          {t('Connect')}
        </button>
      </div>
    );
  }
  if (action?.kind === 'job' && manifest.jobs?.[action.job]) return <JobAction job={action.job} name={name} client={client} online={online} />;
  if (action?.kind === 'settings' && manifest.project) return <SettingsAction project={manifest.project} client={client} handle={handle} />;
  if (action?.kind === 'secret') {
    return runsAt ? <ConnectorSecretAction secret={action.name} client={client} runsAt={runsAt} /> : <SecretAction secret={action.name} client={client} online={online} />;
  }
  return null;
}

/** A job's start, as the Jobs list has it: what it runs, its question, the same checks, the same start. */
function JobAction({ job, name, client, online }: { job: string; name: string; client: BoardClient; online: boolean }) {
  const jobs = useJobs(client);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waking = useWaking(client);
  const entry = jobs?.jobs.find((j) => j.widget === name && j.job === job);
  const answer = useJobAnswer(entry?.ask, entry?.run?.input ?? null);
  if (!jobs || !entry) return <p className="share-hint">{t('Loading…')}</p>;
  const running = entry.run?.state === 'running';
  if (running) return <p>{t('It is running. Its progress shows at the top of the tile.')}</p>;
  const why = jobsBlocked(jobs, online);
  const other = Boolean(jobs.running);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.startJob(name, job, entry.digest, answer.input);
    } catch (failure) {
      setError(jobErrorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <JobDefinitionView definition={{ command: entry.command, secrets: entry.secrets, limit: entry.limit }} />
      <JobAskField answer={answer} disabled={busy} />
      <div className="first-step-actions">
        <button
          type="button"
          className="button button-small button-primary"
          disabled={busy || Boolean(why) || other || !answer.ready}
          title={why ?? (other ? t('Another job is running; one runs at a time') : undefined)}
          data-waiting={busy && waking ? '' : undefined}
          onClick={() => void start()}
        >
          {busy ? <SpinnerIcon size={12} /> : <PlayIcon size={11} />}
          {busy && waking ? waitingWord() : entry.run ? t('Start again') : t('Start')}
        </button>
      </div>
      {(why || other) && <p className="first-step-reason">{why ?? t('Another job is running in your workspace; one runs at a time.')}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The project's settings, the form of its card under Settings, Projects: the required ones first. */
function SettingsAction({ project, client, handle }: { project: string; client: BoardClient; handle: string }) {
  const view = useProject(client, project);
  if (view === undefined) return <p className="share-hint">{t('Loading…')}</p>;
  if (view === null) return <p className="first-step-reason">{t('The program for this tile is not in your workspace yet.')}</p>;
  return <ProjectSettingsForm project={project} client={client} summary={view.settings} place="setup" handle={handle} />;
}

/** A secret's field, as the settings have it: the same form, and the same word on where the value goes. */
function SecretAction({ secret, client, online }: { secret: string; client: BoardClient; online: boolean }) {
  const noteId = useId();
  const secrets = useSyncExternalStore(client.subscribe, () => client.getState().secrets);
  const noWorkspace = useSyncExternalStore(client.subscribe, () => client.getState().workspaceMode === 'hub');
  if (!secrets) return <p className="share-hint">{t('Loading…')}</p>;
  const wakes = secrets.available && !secrets.workspace.online && online;
  const notice = secretsNotice(secrets, wakes, noWorkspace);
  if (notice !== null && !wakes) return <p className="first-step-reason">{notice}</p>;
  return (
    <>
      <p className="tile-setup-secret">
        <code>{secret}</code>
      </p>
      <ValueForm name={secret} client={client} noteId={noteId} action="Set" />
      <p className="field-hint" id={noteId}>
        {valueNote()}
      </p>
    </>
  );
}

/** A secret's field for a tile that runs at the person's connector: the same form, for the connector's key and route. */
function ConnectorSecretAction({ secret, client, runsAt }: { secret: string; client: BoardClient; runsAt: TileRunInfo }) {
  const noteId = useId();
  const connectors = useSyncExternalStore(client.subscribe, () => client.getState().connectors);
  if (!connectors) return <p className="share-hint">{t('Loading…')}</p>;
  const connector = connectors.connectors.find((c) => c.name === runsAt.connector) ?? null;
  const notice = connectorSecretsNotice(connector, runsAt.connector);
  if (!connector || notice !== null) return <p className="first-step-reason">{notice}</p>;
  return (
    <>
      <p className="tile-setup-secret">
        <code>{secret}</code>
      </p>
      <ValueForm name={secret} client={client} noteId={noteId} action="Set" connector={connector} />
      <p className="field-hint" id={noteId}>
        {valueNote(connector.name)}
      </p>
    </>
  );
}
