// With which model, and at which thinking level, one agent does one kind of run.

import { useEffect, useRef, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import type { Models, RunSetting } from '../server/index.ts';
import { AGENT_SERVICES, MODEL_NAME_MAX, modelNameProblem, type AgentName, type RunKind } from '../shared/index.ts';
import { setModel } from './agents.ts';

const KIND_NAMES: Record<RunKind, () => string> = {
  builder: () => t('Builder'),
  assistant: () => t('Assistant'),
  routine: () => t('Routines'),
};

/** Why a name is none that this agent takes. */
function problemText(problem: NonNullable<ReturnType<typeof modelNameProblem>>, agent: AgentName): string {
  switch (problem) {
    case 'slash':
      return agent === 'codex'
        ? t('ChatGPT takes a "/" only for its local models: ollama/<model> or lmstudio/<model>.')
        : t('{agent} takes a model name without "/".', { agent: AGENT_SERVICES[agent] });
    case 'provider':
      return t('OpenCode takes a model as provider/model, such as openrouter/anthropic/claude-sonnet-4.');
    default:
      return t('A model name has letters, digits, ".", "_", ":", "-", "[" and "]", at most {max}, and "/" only between a provider and its model.', { max: MODEL_NAME_MAX });
  }
}

/** How much it thinks: one of the agent's own levels, or empty for the default. */
function EffortField({ label, efforts, fallback, value, onChange }: { label: string; efforts: readonly string[]; fallback: string | null; value: string; onChange: (value: string) => void }) {
  return (
    <label className="model-field">
      <span className="field-label">{t('Thinking')}</span>
      <select className="input" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{fallback ? t('Default: {effort}', { effort: fallback }) : t('Default')}</option>
        {efforts.map((level) => (
          <option key={level} value={level}>
            {level}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Saves a model and its thinking level, one field at a time, and knows how that went. */
function useSaving(agent: AgentName, kind: RunKind, { model, effort }: RunSetting) {
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // What was last asked for: a change to one field must not send the other as it was before the
  // previous change came back.
  const wanted = useRef<RunSetting>({ model, effort });
  useEffect(() => {
    wanted.current = { model, effort };
  }, [model, effort]);
  const save = async (patch: Partial<RunSetting>) => {
    const next = { ...wanted.current, ...patch };
    wanted.current = next;
    setError(null);
    setSaved(false);
    try {
      await setModel(agent, kind, next);
      setSaved(true);
    } catch (failure) {
      setError(errorSentence(failure));
    }
  };
  return { error, setError, saved, setSaved, wanted, save };
}

export function ModelRow({
  agent,
  kind,
  runs,
  listId,
  onTyping,
}: {
  agent: AgentName;
  kind: RunKind;
  /** Each agent's models: chosen, by default, and to choose from. */
  runs: Models;
  listId: string;
  /** Told while the field holds a name that is not the stored one, and when it no longer does. */
  onTyping: (agent: AgentName, kind: RunKind, typed: boolean) => void;
}) {
  const setting = runs.settings[agent][kind];
  const fallback = runs.defaults[agent][kind];
  const efforts = runs.choices[agent].efforts;
  const [model, setTyped] = useState(setting.model ?? '');
  const [effort, setEffort] = useState(setting.effort ?? '');
  const { error, setError, saved, setSaved, wanted, save } = useSaving(agent, kind, setting);
  const label = AGENT_SERVICES[agent];
  useEffect(() => {
    setTyped(setting.model ?? '');
    setEffort(setting.effort ?? '');
  }, [setting.model, setting.effort]);
  const typed = (model.trim() || null) !== setting.model;
  useEffect(() => {
    if (!typed) return;
    onTyping(agent, kind, true);
    return () => onTyping(agent, kind, false);
  }, [typed, agent, kind, onTyping]);

  const commitModel = () => {
    const value = model.trim();
    if ((value || null) === wanted.current.model) return;
    // The same rule for a model's name as the hub and the runner keep.
    const problem = value ? modelNameProblem(agent, value) : null;
    if (problem) {
      setError(problemText(problem, agent));
      return;
    }
    void save({ model: value || null });
  };

  const defaultModel = fallback.model ? t('default: {model}', { model: fallback.model }) : t("default: {agent}'s own", { agent: label });
  const kindName = KIND_NAMES[kind]();
  return (
    <li className="model-row" data-kind={kind}>
      <p className="model-name">{kindName}</p>
      <label className="model-field">
        <span className="field-label">{t('Model')}</span>
        <input
          className="input"
          list={listId}
          aria-label={t('Model for {kind}', { kind: kindName })}
          placeholder={defaultModel}
          spellCheck={false}
          autoCapitalize="none"
          maxLength={MODEL_NAME_MAX}
          value={model}
          onChange={(event) => {
            setTyped(event.target.value);
            setSaved(false);
          }}
          onBlur={commitModel}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitModel();
            }
          }}
        />
      </label>
      {efforts.length > 0 && (
        <EffortField
          label={t('Thinking level for {kind}', { kind: kindName })}
          efforts={efforts}
          fallback={fallback.effort}
          value={effort}
          onChange={(value) => {
            setEffort(value);
            void save({ effort: value || null });
          }}
        />
      )}
      <p className="model-status" role={error ? 'alert' : 'status'} data-error={error ? '' : undefined}>
        {error ?? (saved ? t('Saved.') : '')}
      </p>
    </li>
  );
}
