// The steps of a tile's set-up. What the tile brings is shown as text only: a step's title, as the hub checked it and cut
// here again. A step's button starts exactly what the tile's "Connect", the job's "Start" in the list of its jobs, the
// key's field in the settings, or "Create address" in the tile's history start, through their own code, with their checks,
// and only on the person's click; the step of the settings shows the same form as the project's card under Settings,
// Projects.

import { useId } from 'react';
import { useAction } from '../parts/action.ts';
import { useWithoutOwnCss } from '../parts/own-css.ts';
import { PlayIcon, PlugIcon, SpinnerIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { Step, type StepState } from '../parts/Steps.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { canReach } from '../rules/workspace.ts';
import { useKept, useLoaded, type Connector, type Project, type TileRunInfo, type WidgetManifest, type WidgetReceives, type WidgetSetupStep } from '../server/index.ts';
import { setupAction, SETUP_TITLE_MAX } from '../shared/index.ts';
import { shownConnect, shownStep, shownTitle } from '../tile/index.ts';
import { useWorkspace, useWaking } from '../workspace/index.ts';
import { startConnect } from './connect.ts';
import { connectors, connectorSecretsNotice } from './connectors.ts';
import { JobAskField, JobDefinitionView, useJobAnswer } from './JobParts.tsx';
import { jobErrorText, jobs, jobsBlocked, running, startJob, useJobsOf } from './jobs.ts';
import { useKeyPlace } from './key-place.ts';
import { ValueForm } from './KeyRows.tsx';
import { ProjectSettingsForm } from './ProjectSettingsForm.tsx';
import { useProject } from './projects.ts';
import { AddressField, addresses, AgreesToHealth, CreateAddress, FromAppleHealth, useAddressAction, whoeverHasIt } from './PushAddress.tsx';
import { secrets, secretsNotice } from './secrets.ts';
import type { TileSetup } from './setup.ts';

export interface SettingUp {
  setup: TileSetup;
  tile: string;
  manifest: WidgetManifest;
  /** Opens the settings at the projects; none where the page has no settings. */
  onProjects?: () => void;
  /** Its script runs at the person's connector: a key's step stores the key there. */
  runsAt?: TileRunInfo;
  /** The level of the heading above the steps. */
  level: 2 | 3 | 4;
  /** For the heading of a set-up of one step, which stands for the whole card. */
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  /** A connect script was started: its own dialog follows. */
  onConnect: () => void;
}

/** A text the tile brings, as text and never longer than a step's title may be. */
const bounded = (text: string): string => [...text].slice(0, SETUP_TITLE_MAX).join('');

/** What the card of a set-up of one step is called: the step itself, without a count. Null for more steps. */
export const onlyStep = ({ steps }: TileSetup, manifest: WidgetManifest): string | null => (steps.length === 1 ? bounded(shownStep(manifest, steps[0]!)) : null);

export function SetupSteps(props: SettingUp) {
  const { setup, tile, manifest, level, headingRef, onProjects } = props;
  const { steps, done } = setup;
  const its = useJobsOf(tile);
  // Here the person types a key and starts what may reach a service.
  useWithoutOwnCss();
  const project = useProject(manifest.project);
  const ready = !manifest.project || project?.state === 'ready';
  const first = steps.findIndex((step) => !done.has(step.id));
  const goes = ({ does }: WidgetSetupStep) => {
    const action = setupAction(does);
    return action?.kind === 'job' && its.some((job) => job.job === action.job && running(job));
  };
  const states = steps.map((step, i): StepState => (done.has(step.id) ? 'done' : i !== first || !ready ? 'blocked' : goes(step) ? 'going' : 'open'));
  const next = states.findIndex((state) => state === 'open' || state === 'going');
  return (
    <>
      {steps.length > 1 && <p className="tile-setup-lead">{t('This tile needs a few steps from you. Each one starts only when you press its button.')}</p>}
      {manifest.project && <ProjectLine name={manifest.project} project={project} onProjects={onProjects} />}
      <ol className="first-steps-list tile-setup-list" aria-label={t('Steps')}>
        {steps.map((step, i) => (
          <Step
            key={step.id}
            n={steps.length > 1 ? i + 1 : null}
            state={states[i]!}
            next={i === next}
            level={(level + 1) as 3 | 4 | 5}
            headingRef={steps.length > 1 ? undefined : headingRef}
            title={bounded(shownStep(manifest, step))}
            reason={states[i] === 'blocked' ? (i === first ? t('Possible once the program for this tile is ready.') : t('Possible after the previous step.')) : null}
          >
            {i === next && <StepAction {...props} step={step} />}
          </Step>
        ))}
      </ol>
    </>
  );
}

function projectText({ state, source, message }: Pick<Project, 'state' | 'source' | 'message'>): string {
  const packages = source === 'packages';
  switch (state) {
    case 'ready':
      return packages ? t('The packages for this tile are ready.') : t('The program for this tile is ready.');
    case 'fetching':
      return packages ? t('The packages for this tile are being installed.') : t('The program for this tile is being downloaded.');
    case 'building':
      return packages ? t('The packages for this tile are being installed.') : t('The program for this tile is being set up.');
    case 'failed':
      return message ? t('The program for this tile couldn’t be set up: {why}', { why: message }) : t('The program for this tile couldn’t be set up.');
    default:
      return t('The program for this tile isn’t here yet.');
  }
}

/** The first line of a tile that names a project: whether its program is there. */
function ProjectLine({ name, project, onProjects }: { name: string; project: Project | null | undefined; onProjects?: () => void }) {
  if (project === undefined) return null;
  const state = project?.state ?? 'missing';
  return (
    <div className="tile-setup-project" data-state={state} data-project={name} role="status">
      <p>
        {state === 'fetching' || state === 'building' ? <SpinnerIcon size={11} /> : null} {project ? projectText(project) : t('The program for this tile isn’t here yet.')}
      </p>
      {(state === 'failed' || state === 'missing') && onProjects && (
        <button type="button" className="button button-small" onClick={() => onProjects()}>
          {t('Open projects in the settings')}
        </button>
      )}
    </div>
  );
}

/** The button of the next step: the tile's own connect script, job, key, its project's settings or its push address, and nothing else. */
function StepAction({ step, tile, manifest, onConnect, runsAt }: SettingUp & { step: WidgetSetupStep }) {
  const action = setupAction(step.does);
  if (action?.kind === 'connect' && manifest.connect) return <ConnectAction tile={tile} says={connectSays(step, manifest)} onConnect={onConnect} />;
  if (action?.kind === 'job' && manifest.jobs?.[action.job]) return <JobAction job={action.job} tile={tile} />;
  if (action?.kind === 'settings' && manifest.project) return <SettingsAction project={manifest.project} />;
  if (action?.kind === 'receive' && manifest.refresh?.receives) return <ReceiveAction tile={tile} title={shownTitle(manifest)} receives={manifest.refresh.receives} />;
  if (action?.kind === 'secret') return runsAt ? <ConnectorKeyAction name={action.name} connector={runsAt.connector} /> : <KeyAction name={action.name} />;
  return null;
}

/** What the tile's own connect button says in its menu too, or only "Connect" where the step above it is called the same. */
function connectSays(step: WidgetSetupStep, manifest: WidgetManifest): string {
  const own = shownConnect(manifest);
  return own && own !== shownStep(manifest, step) ? bounded(own) : t('Connect');
}

function ConnectAction({ tile, says, onConnect }: Pick<SettingUp, 'tile' | 'onConnect'> & { says: string }) {
  const reachable = canReach(useWorkspace());
  return (
    <div className="first-step-actions">
      <button
        type="button"
        className="button button-small button-primary"
        title={reachable ? undefined : t('Your AI is offline')}
        disabled={!reachable}
        onClick={() => {
          onConnect();
          void startConnect(tile);
        }}
      >
        <PlugIcon size={12} />
        {says}
      </button>
    </div>
  );
}

/** A job's start, as the list of jobs has it: what it runs, its question, the same checks, the same start. */
function JobAction({ job: name, tile }: { job: string; tile: string }) {
  const all = useKept(jobs).value;
  const workspace = useWorkspace();
  const { busy, error, run } = useAction(jobErrorText);
  const waking = useWaking();
  const job = useJobsOf(tile).find((one) => one.job === name);
  const answer = useJobAnswer(job?.ask, job?.run?.input ?? null);
  if (!all || !job) return <LoadingRows n={1} />;
  if (running(job)) return <p>{t('Running. You can follow it at the top of the tile.')}</p>;
  const why = jobsBlocked(all, canReach(workspace));
  const other = all.running !== null;
  return (
    <>
      <JobDefinitionView definition={job} />
      <JobAskField answer={answer} disabled={busy !== null} />
      <div className="first-step-actions">
        <button
          type="button"
          className="button button-small button-primary"
          disabled={busy !== null || why !== null || other || !answer.ready}
          title={why ?? (other ? t('Another job is running') : undefined)}
          data-waiting={busy && waking ? '' : undefined}
          onClick={() => void run(() => startJob(job, answer.input))}
        >
          {busy ? <SpinnerIcon size={12} /> : <PlayIcon size={11} />}
          {busy && waking ? waitingWord() : job.run ? t('Start again') : t('Start')}
        </button>
      </div>
      {(why !== null || other) && <p className="first-step-reason">{why ?? t('Only one job can run at a time, and another one is running.')}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The project's settings, the form of its card under Settings, Projects: the required ones first. */
function SettingsAction({ project }: { project: string }) {
  const its = useProject(project);
  if (its === undefined) return <LoadingRows n={1} />;
  if (its === null) return <p className="first-step-reason">{t('The program for this tile isn’t here yet.')}</p>;
  return <ProjectSettingsForm project={project} summary={its.settings} place="setup" />;
}

/** The tile's push address, for what sends to its script. The step is done once the script says so. */
function ReceiveAction({ tile, title, receives }: { tile: string; title: string; receives: WidgetReceives }) {
  const { value } = useLoaded(addresses);
  const act = useAddressAction(title);
  if (!value) return <LoadingRows n={1} />;
  const address = value.widgets[tile];
  return (
    <>
      <p className="share-hint">{whoeverHasIt(receives)}</p>
      {!address ? (
        <>
          <AgreesToHealth receives={receives} />
          <div className="first-step-actions">
            <CreateAddress tile={tile} act={act} small />
          </div>
        </>
      ) : (
        <>
          <AddressField url={address.url} />
          {receives === 'apple-health' ? <FromAppleHealth url={address.url} title={title} /> : <p>{t('Enter this address where the data comes from.')}</p>}
          <p>{t('This step is done as soon as something has arrived.')}</p>
        </>
      )}
      {act.error && (
        <p className="form-error" role="alert">
          {act.error}
        </p>
      )}
    </>
  );
}

/** A key's field, as the settings have it: the same form, and the same word on where the value goes. */
function KeyField({ name, connector }: { name: string; connector: Connector | null }) {
  const noteId = useId();
  const place = useKeyPlace(connector);
  return (
    <>
      <p className="tile-setup-secret">
        <code>{name}</code>
      </p>
      <ValueForm name={name} place={place} noteId={noteId} action="Set" />
      <p className="field-hint" id={noteId}>
        {place.note()}
      </p>
    </>
  );
}

function KeyAction({ name }: { name: string }) {
  const keys = useKept(secrets).value;
  const { onHub } = session.use();
  const workspace = useWorkspace();
  if (!keys) return <LoadingRows n={1} />;
  const wakes = keys.available && !keys.workspace.online && canReach(workspace);
  const notice = secretsNotice(keys, wakes, onHub);
  return notice === null || wakes ? <KeyField name={name} connector={null} /> : <p className="first-step-reason">{notice}</p>;
}

/** For a tile that runs at the person's connector of this name. */
function ConnectorKeyAction({ name, connector: at }: { name: string; connector: string }) {
  const known = useKept(connectors).value;
  if (!known) return <LoadingRows n={1} />;
  const connector = known.connectors.find((one) => one.name === at) ?? null;
  const notice = connectorSecretsNotice(connector, at);
  return notice === null ? <KeyField name={name} connector={connector} /> : <p className="first-step-reason">{notice}</p>;
}
