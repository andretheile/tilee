// A project's settings, as its package's contract declares them and the person sets them. One form, in two places: the part
// "Settings" of the project's card under Settings, Projects, and a tile's set-up step that does `settings` (SetupSteps.tsx).
//
// The hub is the one that keeps and checks the values (crates/workbench): the page sends what the person changed, all or
// none is kept, and a value that does not fit comes back with its sentence, which the page shows under its field in its own
// words where the shared rules (rules/project-settings.ts) name the fault.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useAction } from '../action.ts';
import { WithHint } from '../components/Hint.tsx';
import { SpinnerIcon } from '../components/icons.tsx';
import { useUnsaved } from '../components/settings-foot.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t, tx } from '../i18n/index.ts';
import { accountMark } from '../parts/account-mark.ts';
import { HubError } from '../request.ts';
import type { ProjectSetting, ProjectSettings, ProjectSettingsSummary } from '../server/index.ts';
import { loadProjectSettings, saveProjectSettings } from './projects.ts';
import { nothingToSet, problemOf, settingName } from './setting-words.ts';
import { isConsent, SettingRow } from './SettingRow.tsx';
import { useSurroundings } from './surroundings.ts';

/** What the hub said of each value that does not fit, by the settings' names. */
const refusedFields = (failure: unknown) => (failure instanceof HubError && failure.code === 'invalid_settings' ? ((failure.details.fields ?? {}) as Record<string, string>) : null);

const saveError = (failure: unknown) => (Object.keys(refusedFields(failure) ?? {}).length > 0 ? t('Nothing was saved: a value does not fit its setting.') : errorSentence(failure));

/** The settings with what the person typed; read again when the list's word on them changes (a save in another tab, an update). */
function useSettings(project: string, summary: ProjectSettingsSummary) {
  const [now, setNow] = useState<ProjectSettings | null>(null);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction(saveError);
  const shownPackage = useRef<string | null | undefined>(undefined);
  const load = useCallback(async () => {
    try {
      const next = await loadProjectSettings(project);
      // Another version of the package: what was saved before is no word on these.
      if (shownPackage.current !== undefined && shownPackage.current !== next.package) setSaved(false);
      shownPackage.current = next.package;
      setNow(next);
      setFailed(null);
    } catch (error) {
      setFailed({ error });
    }
  }, [project]);
  const word = JSON.stringify(summary);
  useEffect(() => void load(), [load, word]);

  const settings = now?.settings ?? [];
  const valueOf = ({ env, value }: ProjectSetting) => typed[env] ?? value;
  const changed = settings.filter((setting) => valueOf(setting) !== setting.value);
  useUnsaved(busy === null && changed.length > 0);
  const save = async () => {
    setSaved(false);
    // A required setting without a value goes with them, so that the hub says under it that it needs one.
    const sent = settings.filter((setting) => setting.from !== 'account' && (changed.includes(setting) || (setting.from === null && setting.required)));
    try {
      setNow(await saveProjectSettings(project, Object.fromEntries(sent.map((setting) => [setting.env, valueOf(setting)]))));
    } catch (failure) {
      const refused = refusedFields(failure);
      if (refused) {
        const own = (env: string) => {
          const setting = settings.find((one) => one.env === env);
          return setting && problemOf(setting, valueOf(setting));
        };
        setProblems(Object.fromEntries(Object.entries(refused).map(([env, sentence]) => [env, own(env) ?? sentence])));
      }
      throw failure;
    }
    setTyped({});
    setProblems({});
    setSaved(true);
  };
  return {
    now,
    loadError: failed && errorSentence(failed.error),
    valueOf,
    problems,
    saved,
    busy: busy !== null,
    error,
    canSave: busy === null && now !== null && (changed.length > 0 || now.savedAt === null || now.missing.length > 0),
    type: ({ env }: ProjectSetting, value: string) => {
      setTyped((before) => ({ ...before, [env]: value }));
      setSaved(false);
    },
    save: () => void run(save),
  };
}

interface FormProps {
  project: string;
  /** What the list of projects says of the settings. */
  summary: ProjectSettingsSummary;
  /** `card`: in the order the package lists them; `setup`: the required ones first. */
  place: 'card' | 'setup';
}

/** The form, read from the hub, saved to it all or none. */
export function ProjectSettingsForm({ project, summary, place }: FormProps) {
  const form = useSettings(project, summary);
  const { now } = form;
  if (!now) {
    return form.loadError ? (
      <p className="form-error" role="alert">
        {form.loadError}
      </p>
    ) : (
      <LoadingRows />
    );
  }
  const nothing = nothingToSet(now);
  if (nothing !== null) {
    return (
      <p className={now.state === 'refused' ? 'form-error' : 'field-hint'} data-testid="project-settings-state" data-state={now.state}>
        {nothing}
      </p>
    );
  }
  return (
    <form
      className="project-settings-form"
      data-testid="project-settings-form"
      data-saved={now.savedAt ? '' : undefined}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (form.canSave) form.save();
      }}
    >
      {place === 'card' && <ResetNotice settings={now.settings} project={project} />}
      <Rows form={form} now={now} requiredFirst={place === 'setup'} />
      {form.error && (
        <p className="form-error" role="alert">
          {form.error}
        </p>
      )}
      <Save form={form} now={now} />
    </form>
  );
}

type Form = ReturnType<typeof useSettings>;

/** The settings, apart: the ones for health data in a block of their own, the advanced ones behind "More settings". */
function Rows({ form, now: { settings, package: its }, requiredFirst }: { form: Form; now: ProjectSettings; requiredFirst: boolean }) {
  const row = (setting: ProjectSetting) => (
    <SettingRow key={setting.env} setting={setting} value={form.valueOf(setting)} problem={form.problems[setting.env] ?? null} disabled={form.busy} onChange={(value) => form.type(setting, value)} />
  );
  const consent = settings.filter(isConsent);
  const advanced = settings.filter((setting) => !isConsent(setting) && setting.advanced);
  const plain = settings.filter((setting) => !isConsent(setting) && !setting.advanced);
  const ordered = requiredFirst ? [...plain.filter(({ required }) => required), ...plain.filter(({ required }) => !required)] : plain;
  // A refused value under "More" opens it.
  const refused = advanced.some(({ env }) => form.problems[env] !== undefined);
  return (
    <>
      <p className="field-hint project-settings-words">
        {its
          ? tx('The names and explanations of these settings are the package’s own words, as {package} gives them.', { package: <span className="project-settings-package">{its}</span> })
          : t('The names and explanations of these settings are the package’s own words.')}
      </p>
      {ordered.length > 0 && <div className="project-settings-rows">{ordered.map(row)}</div>}
      {consent.length > 0 && (
        <section className="project-settings-consent" data-testid="project-settings-consent" aria-label={t('Health data')}>
          <WithHint about={t('Health data')} hint={t('Only you turn these on, here. Nobody can turn them on for you, not the builder and not the assistant.')}>
            <p className="field-label">{t('Health data')}</p>
          </WithHint>
          {consent.map(row)}
        </section>
      )}
      {advanced.length > 0 && (
        <details className="project-settings-more" open={refused || undefined}>
          <summary>{t('More settings')}</summary>
          <div className="project-settings-rows">{advanced.map(row)}</div>
        </details>
      )}
    </>
  );
}

function Save({ form, now }: { form: Form; now: ProjectSettings }) {
  const id = useId();
  return (
    <div className="entry-actions project-settings-actions">
      <span className="field-hint" id={id} role="status">
        {form.saved ? t('Saved.') : now.savedAt === null ? t('Not saved yet: saving takes the values shown, the defaults too.') : ''}
      </span>
      <button type="submit" className="button button-primary button-small" disabled={!form.canSave} aria-describedby={id}>
        {form.busy && <SpinnerIcon size={12} />}
        {t('Save')}
      </button>
    </div>
  );
}

/** What this browser keeps of the notice that an update put settings back: the time of the last one closed. */
const resetKey = (handle: string, project: string) => `tilee.settings-reset:${accountMark(handle)}:${project}`;

function resetClosed(handle: string, project: string): string | null {
  try {
    return window.localStorage.getItem(resetKey(handle, project));
  } catch {
    return null;
  }
}

/** The notice, once: what an update put back to its default, until the person closes it. */
function ResetNotice({ settings, project }: { settings: readonly ProjectSetting[]; project: string }) {
  const { handle } = useSurroundings();
  const [closed, setClosed] = useState(() => resetClosed(handle, project));
  const reset = settings.flatMap((setting) => (setting.from === 'default' && setting.change?.how === 'reset' ? [{ name: settingName(setting), change: setting.change }] : []));
  const last = reset.map(({ change }) => change.at).sort().at(-1);
  if (last === undefined || (closed !== null && closed >= last)) return null;
  const by = reset.find(({ change }) => change.package)?.change.package;
  const names = reset.map(({ name }) => name).join(', ');
  return (
    <div className="dialog-notice project-settings-reset" role="note" data-testid="project-settings-reset">
      <p>
        {by
          ? t('An update put these settings back to their defaults, because {package} changed them: {names}.', { package: by, names })
          : t('An update put these settings back to their defaults, because the package changed them: {names}.', { names })}
      </p>
      <button
        type="button"
        className="button button-small"
        onClick={() => {
          try {
            window.localStorage.setItem(resetKey(handle, project), last);
          } catch {
            // No storage: closed for this page only.
          }
          setClosed(last);
        }}
      >
        {t('Got it')}
      </button>
    </div>
  );
}
