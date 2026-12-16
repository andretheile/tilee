// Server mode: a project's settings, as its package's contract declares them and the person sets them.
// One form, in two places: the part "Settings" of the project's card under Settings, Projects, and a
// tile's set-up step that does `settings` (TileSetup.tsx), where the required settings come first.
//
// What the package brings (a setting's label, its help, a choice's label) is a stranger's words: shown
// as text only, in the page's language where the package gives it and else in English, and marked as
// the package's: the part says whose words they are, and a help sentence stands in quotes. A
// `consent` switch stands in a block of its own with the platform's sentence about health data under
// the package's. A `time_zone` and a `language` setting are the account's: a line with the account's
// value and the way to where it is changed, never a field.
//
// What a builder's or an assistant's run proposes for a setting waits as a card (SettingProposalCard):
// under that run's answer in the chat and first on the project's card, its value as text only.
//
// The hub is the one that keeps and checks the values (hub/src/project-settings.ts): the page sends
// what the person changed, all or none is kept, and a value that does not fit comes back with its
// sentence, which the page shows under its field in its own words where the shared rules
// (rules/project-settings.ts) name the fault.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { checkValue, settingRequired, type DeclaredSetting, type ProjectSettingsResponse, type ProjectSettingProposal, type ProjectSettingsSummary, type ProjectSettingView, type SettingWords } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { navigate, SETTINGS_ENTRY } from '../hooks.ts';
import { formatDate, language, t, tx } from '../i18n/index.ts';
import { accountMark } from '../marks.ts';
import { settingsOfPath, settingsPath, settingsPlace, type ShownEntry } from '../settings-place.ts';
import { SpinnerIcon } from './icons.tsx';

/** The package's words in the page's language, else in English. */
function words(text: SettingWords | undefined): string | null {
  if (!text) return null;
  return text[language()] ?? text.en ?? null;
}

const labelOf = (s: DeclaredSetting) => words(s.label) ?? s.env;

/** Opens the settings at an entry: in place where the window is open, else as the window. */
function openSettingsAt(entry: ShownEntry): void {
  if (settingsOfPath(window.location.pathname) !== null) navigate(settingsPath(entry), { replace: true, state: window.history.state, scroll: false });
  else navigate(settingsPath(entry), { state: { [SETTINGS_ENTRY]: true }, scroll: false });
}

/**
 * Whether a tile's `settings` step is done, as the hub knows it: every required setting has a value
 * and the person saved them once. A project whose contract declares none (or none that count, or a
 * repository) leaves nothing to set. Never from the tile's data.
 */
export function settingsStepDone(summary: ProjectSettingsSummary | undefined): boolean {
  if (!summary) return false;
  if (summary.state === 'not_read') return false;
  if (summary.state !== 'declared' || summary.count === 0) return true;
  return summary.missing.length === 0 && summary.savedAt !== null;
}

/** Whether a project has settings the person can set (the tile's menu offers them then). */
export function hasSettings(summary: ProjectSettingsSummary | undefined): boolean {
  return summary?.state === 'declared' && summary.count > 0;
}

/** A value that does not fit its setting, in the page's words; null where the rules find no fault. */
function problemOf(entry: DeclaredSetting, value: string): string | null {
  const checked = checkValue(entry, value);
  if (!('problem' in checked)) return null;
  if (value === '' && settingRequired(entry)) return entry.type === 'choices' ? t('Choose at least one: the package needs it.') : t('Needs a value: the package needs it.');
  switch (entry.type) {
    case 'text': {
      const most = entry.max_length ?? 120;
      return [...value].length > most ? t('At most {n} characters.', { n: String(most) }) : t('One line of plain text, without control or direction characters.');
    }
    case 'number': {
      if (!/^-?(?:0|[1-9][0-9]{0,8})$/.test(value.trim())) return t('A whole number, such as 10.');
      const n = Number(value);
      if (entry.min !== undefined && n < entry.min) return t('At least {n}.', { n: String(entry.min) });
      if (entry.max !== undefined && n > entry.max) return t('At most {n}.', { n: String(entry.max) });
      return t('A whole number, such as 10.');
    }
    default:
      return t('This value does not fit this setting.');
  }
}

/** The line about a setting's last change, or where its value comes from. */
function changeLine(s: ProjectSettingView): string | null {
  const date = (at: string) => formatDate(at, { day: 'numeric', month: 'short' });
  if (s.from === null) return t('Not set yet: the project’s programs do not start until it is.');
  if (!s.change) return null;
  switch (s.change.how) {
    case 'person':
      return t('Set by you, {date}.', { date: date(s.change.at) });
    case 'proposal:assistant':
      return t('Suggested by the assistant, set by you, {date}.', { date: date(s.change.at) });
    case 'proposal:builder':
      return t('Suggested by the builder, set by you, {date}.', { date: date(s.change.at) });
    case 'reset':
      return s.change.package ? t('Back to the default: {package} changed this setting.', { package: s.change.package }) : t('Back to the default: an update of the package changed this setting.');
  }
}

/** The account's value of a `time_zone` or `language` setting, and where it is changed. */
function AccountLine({ s }: { s: ProjectSettingView }) {
  const zone = s.type === 'time_zone';
  const value = zone ? s.value.replace(/_/g, ' ') : s.value === 'de' ? 'Deutsch' : s.value === 'en' ? 'English' : s.value; // i18n-ignore
  const entry: ShownEntry = zone ? 'timezone' : 'look';
  return (
    <p className="project-setting-account" data-testid="project-setting-account">
      <span>{t('Your account’s: {value}', { value })}</span>{' '}
      <a
        href={settingsPath(entry)}
        onClick={(event) => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openSettingsAt(entry);
        }}
      >
        {zone ? t('Change it in {place}', { place: settingsPlace('timezone') }) : t('Change it in {place}', { place: settingsPlace('look') })}
      </a>
    </p>
  );
}

interface FieldProps {
  s: ProjectSettingView;
  value: string;
  problem: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}

/** One setting: its label, its field, the package's help under it, the line about its last change, a refusal. */
function SettingRow({ s, value, problem, disabled, onChange }: FieldProps) {
  const id = useId();
  const label = labelOf(s);
  const help = words(s.help);
  const line = s.from === 'account' ? null : changeLine(s);
  const described = [help ? `${id}-help` : '', line ? `${id}-line` : '', problem ? `${id}-problem` : ''].filter(Boolean).join(' ') || undefined;
  const below = (
    <>
      {help && (
        <span className="field-hint project-setting-help" id={`${id}-help`}>
          <q>{help}</q>
        </span>
      )}
      {line && (
        <span className="field-hint project-setting-change" id={`${id}-line`} data-from={s.from ?? 'none'}>
          {line}
        </span>
      )}
      {problem && (
        <span className="form-error project-setting-problem" id={`${id}-problem`} role="alert">
          {problem}
        </span>
      )}
    </>
  );
  const common = { 'data-setting': s.env, 'data-type': s.type };

  if (s.type === 'time_zone' || s.type === 'language') {
    return (
      <div className="project-setting" {...common}>
        <span className="field-label">{label}</span>
        <AccountLine s={s} />
        {below}
      </div>
    );
  }
  if (s.type === 'switch') {
    return (
      <div className="project-setting" {...common}>
        <label className="page-switch">
          <span className="switch">
            <input type="checkbox" role="switch" checked={value === 'true'} disabled={disabled} aria-describedby={described} onChange={(event) => onChange(event.target.checked ? 'true' : 'false')} />
            <span aria-hidden="true" />
          </span>
          <span className="page-switch-text">
            <span className="page-switch-name">{label}</span>
          </span>
        </label>
        {below}
        {s.consent === 'health' && <span className="field-hint project-setting-consent-note">{t('This lets the project fetch and keep health data, a special kind of personal data. Your assistant can read what it keeps, so it reaches your model’s provider.')}</span>}
      </div>
    );
  }
  if (s.type === 'choices') {
    const picked = new Set(value === '' ? [] : value.split(','));
    const choices = s.choices ?? [];
    return (
      <fieldset className="project-setting project-setting-choices" {...common} disabled={disabled} aria-describedby={described}>
        <legend className="field-label">{label}</legend>
        <div className="project-setting-boxes">
          {choices.map((c) => (
            <label key={c.value} className="project-setting-box">
              <input
                type="checkbox"
                checked={picked.has(c.value)}
                onChange={(event) => {
                  const next = new Set(picked);
                  if (event.target.checked) next.add(c.value);
                  else next.delete(c.value);
                  onChange(choices.filter((x) => next.has(x.value)).map((x) => x.value).join(','));
                }}
              />
              <span>{words(c.label) ?? c.value}</span>
            </label>
          ))}
        </div>
        {below}
      </fieldset>
    );
  }
  return (
    <div className="project-setting field" {...common}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {s.type === 'choice' ? (
        <select id={id} className="input" value={value} disabled={disabled} aria-describedby={described} aria-invalid={problem ? true : undefined} onChange={(event) => onChange(event.target.value)}>
          {(!s.required || value === '') && <option value="">{s.required ? t('Choose…') : t('Not set')}</option>}
          {(s.choices ?? []).map((c) => (
            <option key={c.value} value={c.value}>
              {words(c.label) ?? c.value}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className="input"
          type={s.type === 'number' ? 'number' : 'text'}
          inputMode={s.type === 'number' ? 'numeric' : undefined}
          min={s.type === 'number' ? s.min : undefined}
          max={s.type === 'number' ? s.max : undefined}
          step={s.type === 'number' ? 1 : undefined}
          value={value}
          disabled={disabled}
          required={s.required}
          aria-describedby={described}
          aria-invalid={problem ? true : undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {below}
    </div>
  );
}

/** Of a proposed value, at most this many characters under an answer in the chat; the whole on the card in Settings. */
const PROPOSAL_SHOWN_MAX = 60;

/**
 * A value as a proposal shows it: a choice by the package's words for it, a switch as on or off,
 * anything else as the text it is. Text only, never markup; cut in the chat.
 */
function proposalValue(setting: DeclaredSetting, value: string, cut: boolean): string {
  if (value === '') return t('not set');
  const choice = (v: string) => words(setting.choices?.find((c) => c.value === v)?.label) ?? v;
  let text: string;
  if (setting.type === 'switch') text = value === 'true' ? t('on') : t('off');
  else if (setting.type === 'choice') text = choice(value);
  else if (setting.type === 'choices') text = value.split(',').map(choice).join(', ');
  else text = value;
  const points = [...text];
  return cut && points.length > PROPOSAL_SHOWN_MAX ? `${points.slice(0, PROPOSAL_SHOWN_MAX - 1).join('')}…` : text;
}

/** The page's sentence for a refused Set or Not now. */
function proposalError(failure: unknown): string {
  if (failure instanceof HubError && failure.code === 'proposal_gone') return t('This suggestion waits no longer: it was set, put away or replaced.');
  if (failure instanceof HubError && failure.code === 'proposal_unfit') return t('This suggestion no longer fits the setting, as the package declares it now: nothing was set.');
  return errorSentence(failure);
}

/**
 * A value a builder's or an assistant's run proposes for a setting: under the run's answer in the chat
 * (`chat`, the value cut) and first on the project's card in Settings, Projects (`card`, the whole
 * value). [Set] makes it the person's own value; [Not now] puts it away.
 */
export function SettingProposalCard({ proposal, client, place }: { proposal: ProjectSettingProposal; client: BoardClient; place: 'chat' | 'card' }) {
  const [busy, setBusy] = useState<'set' | 'drop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cut = place === 'chat';
  const label = labelOf(proposal.setting);
  const values = {
    setting: label,
    project: proposal.project,
    old: proposalValue(proposal.setting, proposal.current, cut),
    new: <strong className="setting-proposal-value">{proposalValue(proposal.setting, proposal.value, cut)}</strong>,
  };
  const act = async (set: boolean) => {
    setBusy(set ? 'set' : 'drop');
    setError(null);
    try {
      if (set) await client.setSettingProposal(proposal.project, proposal.id);
      else await client.dropSettingProposal(proposal.project, proposal.id);
    } catch (failure) {
      setError(proposalError(failure));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div
      className="routine-proposal setting-proposal"
      data-state="waiting"
      data-proposal={proposal.id}
      data-setting={proposal.setting.env}
      data-testid="setting-proposal"
      role="group"
      aria-label={proposal.by === 'builder' ? t('The builder suggests a value for {setting}', { setting: label }) : t('The assistant suggests a value for {setting}', { setting: label })}
    >
      <p className="routine-proposal-head">
        <span>
          {proposal.by === 'builder' ? tx('The builder suggests: {setting}, {project}: {old} → {new}', values) : tx('The assistant suggests: {setting}, {project}: {old} → {new}', values)}
        </span>
      </p>
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void act(true)}>
          {busy === 'set' && <SpinnerIcon size={12} />}
          {t('Set')}
        </button>
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act(false)}>
          {busy === 'drop' && <SpinnerIcon size={12} />}
          {t('Not now')}
        </button>
      </div>
      {error && (
        <p className="form-error routine-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The proposals that wait for a project, first on its card. */
export function SettingProposals({ proposals, client }: { proposals: readonly ProjectSettingProposal[]; client: BoardClient }) {
  if (proposals.length === 0) return null;
  return (
    <div className="project-proposals" data-testid="project-proposals">
      {proposals.map((p) => (
        <SettingProposalCard key={p.id} proposal={p} client={client} place="card" />
      ))}
    </div>
  );
}

/** What this browser keeps of the notice that an update put settings back: the time of the last one closed. */
function resetKey(handle: string, project: string): string {
  return `tilee.settings-reset:${accountMark(handle)}:${project}`;
}

function resetClosed(handle: string, project: string): string | null {
  try {
    return window.localStorage.getItem(resetKey(handle, project));
  } catch {
    return null;
  }
}

/** The notice, once: what an update put back to its default, until the person closes it. */
function ResetNotice({ settings, project, handle }: { settings: readonly ProjectSettingView[]; project: string; handle: string }) {
  const reset = settings.filter((s) => s.from === 'default' && s.change?.how === 'reset');
  const last = reset.map((s) => s.change!.at).sort().at(-1) ?? null;
  const [closed, setClosed] = useState(() => resetClosed(handle, project));
  if (last === null || (closed !== null && closed >= last)) return null;
  const pkg = reset.find((s) => s.change?.package)?.change?.package ?? null;
  const names = reset.map(labelOf).join(', ');
  return (
    <div className="dialog-notice project-settings-reset" role="note" data-testid="project-settings-reset">
      <p>
        {pkg
          ? t('An update put these settings back to their defaults, because {package} changed them: {names}.', { package: pkg, names })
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

/** The sentence of a state in which there is nothing to set. */
function stateSentence(view: ProjectSettingsResponse): string | null {
  switch (view.state) {
    case 'not_read':
      return t('The workspace reads this project’s settings after it is installed.');
    case 'none':
      return t('This project has no settings.');
    case 'repository':
      return t('Settings are read only for a project of packages, not for a repository.');
    case 'refused':
      return view.problem ? t('The package declares its settings in a way the workspace does not take, so none of them count: {why}', { why: view.problem }) : t('The package declares its settings in a way the workspace does not take, so none of them count.');
    case 'declared':
      return view.settings.length === 0 ? t('This project has no settings.') : null;
  }
}

interface FormProps {
  project: string;
  client: BoardClient;
  /** The list's word on the settings: when it changes (a save in another tab, an update), they are read again. */
  summary: ProjectSettingsSummary | undefined;
  /** `card`: in the order the package lists them; `setup`: the required ones first. */
  place: 'card' | 'setup';
  /** The account's handle, for what this browser keeps. */
  handle: string;
}

/** The form of a project's settings, read from the hub, saved to it all or none. */
export function ProjectSettingsForm({ project, client, summary, place, handle }: FormProps) {
  const [view, setView] = useState<ProjectSettingsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const statusId = useId();
  const shownPackage = useRef<string | null | undefined>(undefined);
  const key = summary ? JSON.stringify(summary) : '';

  const load = useCallback(async () => {
    try {
      const next = await client.loadProjectSettings(project);
      // Another version of the package: what was saved before is no word on these.
      if (shownPackage.current !== undefined && shownPackage.current !== next.package) setSaved(false);
      shownPackage.current = next.package;
      setView(next);
      setLoadError(null);
    } catch (failure) {
      setLoadError(errorSentence(failure));
    }
  }, [client, project]);

  useEffect(() => {
    void load();
  }, [load, key]);

  if (!view) {
    return loadError ? (
      <p className="form-error" role="alert">
        {loadError}
      </p>
    ) : (
      <p className="share-hint">{t('Loading…')}</p>
    );
  }
  const empty = stateSentence(view);
  if (empty !== null) {
    return (
      <p className={view.state === 'refused' ? 'form-error' : 'field-hint'} data-testid="project-settings-state" data-state={view.state}>
        {empty}
      </p>
    );
  }

  const valueOf = (s: ProjectSettingView) => edits[s.env] ?? s.value;
  const changed = view.settings.filter((s) => s.from !== 'account' && edits[s.env] !== undefined && edits[s.env] !== s.value);
  // A required setting without a value goes with them, so that the hub says under it that it needs one.
  const sent = view.settings.filter((s) => changed.includes(s) || (s.from === null && s.required));
  const canSave = !busy && (changed.length > 0 || view.savedAt === null || view.missing.length > 0);

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const next = await client.saveProjectSettings(project, Object.fromEntries(sent.map((s) => [s.env, edits[s.env] ?? s.value])));
      setView(next);
      setEdits({});
      setFields({});
      setSaved(true);
    } catch (failure) {
      if (failure instanceof HubError && failure.code === 'invalid_settings') {
        const said = (failure.details.fields ?? {}) as Record<string, string>;
        // The page's own words where the shared rules name the fault, else the hub's sentence.
        const own: Record<string, string> = {};
        for (const [name, sentence] of Object.entries(said)) {
          const entry = view.settings.find((s) => s.env === name);
          own[name] = (entry && problemOf(entry, edits[name] ?? entry.value)) ?? sentence;
        }
        setFields(own);
        setError(Object.keys(own).length > 0 ? t('Nothing was saved: a value does not fit its setting.') : errorSentence(failure));
      } else setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };

  const row = (s: ProjectSettingView) => (
    <SettingRow
      key={s.env}
      s={s}
      value={valueOf(s)}
      problem={fields[s.env] ?? null}
      disabled={busy}
      onChange={(value) => {
        setEdits((now) => ({ ...now, [s.env]: value }));
        setSaved(false);
      }}
    />
  );
  const plain = view.settings.filter((s) => !s.consent && !s.advanced);
  const ordered = place === 'setup' ? [...plain.filter((s) => s.required), ...plain.filter((s) => !s.required)] : plain;
  const consent = view.settings.filter((s) => s.consent === 'health');
  const advanced = view.settings.filter((s) => !s.consent && s.advanced);
  // A refused value under "More" opens it.
  const moreOpen = advanced.some((s) => fields[s.env] !== undefined);

  return (
    <form
      className="project-settings-form"
      data-testid="project-settings-form"
      data-saved={view.savedAt ? '' : undefined}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) void save();
      }}
    >
      {place === 'card' && <ResetNotice settings={view.settings} project={project} handle={handle} />}
      <p className="field-hint project-settings-words">
        {view.package
          ? tx('The names and explanations of these settings are the package’s own words, as {package} gives them.', { package: <span className="project-settings-package">{view.package}</span> })
          : t('The names and explanations of these settings are the package’s own words.')}
      </p>
      {ordered.length > 0 && <div className="project-settings-rows">{ordered.map(row)}</div>}
      {consent.length > 0 && (
        <section className="project-settings-consent" data-testid="project-settings-consent" aria-label={t('Health data')}>
          <p className="field-label">{t('Health data')}</p>
          <p className="field-hint">{t('Only you turn these on, here. Nobody can turn them on for you, not the builder and not the assistant.')}</p>
          {consent.map(row)}
        </section>
      )}
      {advanced.length > 0 && (
        <details className="project-settings-more" open={moreOpen || undefined}>
          <summary>{t('More settings')}</summary>
          <div className="project-settings-rows">{advanced.map(row)}</div>
        </details>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="entry-actions project-settings-actions">
        <span className="field-hint" id={statusId} role="status">
          {saved ? t('Saved.') : view.savedAt === null ? t('Not saved yet: saving takes the values shown, the defaults too.') : ''}
        </span>
        <button type="submit" className="button button-primary button-small" disabled={!canSave} aria-describedby={statusId}>
          {busy && <SpinnerIcon size={12} />}
          {t('Save')}
        </button>
      </div>
    </form>
  );
}
