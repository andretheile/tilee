// The settings' Models and internet: the model and thinking level for the builder, the assistant and routines, and how
// much internet the assistant and routines have (Internet.tsx). The hub keeps them.

import { useCallback, useRef, useState } from 'react';
import { WithHint } from '../parts/Hint.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { t, tx } from '../i18n/index.ts';
import { useKept, useLoaded } from '../server/index.ts';
import { AGENT_NAMES, AGENT_SERVICES, hasSignIn, RUN_KINDS, type AgentName, type RunKind } from '../shared/index.ts';
import { calledHere } from '../words/model-names.ts';
import { agentOf, agents, models } from './agents.ts';
import { InternetChoice } from './Internet.tsx';
import { ModelRow, OfferRow } from './ModelRow.tsx';

interface AgentSettingsProps {
  /** An administrator switched the builder off: no row for it. */
  noBuilder: boolean;
  /** Opened for the internet, which is what to look at. */
  atInternet: boolean;
}

export function AgentSettings({ noBuilder, atInternet }: AgentSettingsProps) {
  const { value: all } = useKept(agents);
  const { value: runs } = useLoaded(models);
  const installed = AGENT_NAMES.filter((name) => agentOf(name, all)?.installed);
  // The form shows the agent that answers the chat, also when that becomes known or changes, until
  // the person picks one here. While a model name typed in a row is not stored, the form stays on
  // that row's agent, so a change of the active agent elsewhere does not take the typing away.
  const [picked, setPicked] = useState<AgentName | null>(null);
  const [held, setHeld] = useState<AgentName | null>(null);
  const typing = useRef(new Set<RunKind>());
  const onTyping = useCallback((rowAgent: AgentName, kind: RunKind, typed: boolean) => {
    if (typed) typing.current.add(kind);
    else typing.current.delete(kind);
    setHeld(typing.current.size > 0 ? rowAgent : null);
  }, []);
  const agent = picked ?? held ?? all?.active ?? installed[0] ?? 'claude';

  if (!runs) return <LoadingRows />;
  const choices = runs.choices[agent];
  const listId = `models-${agent}`;
  const offers = all?.serverAi ?? [];
  // With one there is nothing to choose, unless another was chosen that is no longer there: nothing runs until that is undone.
  const oneModel = offers.length < 2 && RUN_KINDS.every((kind) => [null, offers[0]?.model].includes(runs.settings[agent][kind].model));
  return (
    <div className="settings-body">
      <WithHint
        about={t('Models')}
        hint={
          <>
            <p>{t("A larger model and a higher thinking level use more of your plan's allowance. Routines run often and by themselves: they are the place to save.")}</p>
            <p>
              {tx('In a chat, {model} and {effort} change the setting of that conversation, and {help} lists the commands.', {
                model: <code>{'/model'}</code>,
                effort: <code>{'/effort'}</code>,
                help: <code>{'/help'}</code>,
              })}
            </p>
          </>
        }
      >
        <h3 className="settings-heading">{t('Models')}</h3>
      </WithHint>
      {(installed.length > 1 || (all?.active && !installed.includes(all.active))) && (
        <label className="field settings-agent">
          <span className="field-label">{t('For')}</span>
          <select className="input" value={agent} onChange={(event) => setPicked(event.target.value as AgentName)}>
            {(installed.length > 0 ? installed : AGENT_NAMES).map((name) => (
              <option key={name} value={name}>
                {all?.active === name ? t('{agent} (answers the chat)', { agent: AGENT_SERVICES[name] }) : AGENT_SERVICES[name]}
              </option>
            ))}
          </select>
        </label>
      )}
      <datalist id={listId}>
        {choices.models.map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
      {!hasSignIn(agent) && oneModel ? (
        <p data-testid="server-model">{t('{agent} has one model for you, {model}.', { agent: AGENT_SERVICES[agent], model: offers[0] ? calledHere(offers[0]) : '' })}</p>
      ) : (
        <ul className="model-rows" aria-label={t('Models of {agent}', { agent: AGENT_SERVICES[agent] })}>
          {RUN_KINDS.filter((kind) => !(noBuilder && kind === 'builder')).map((kind) =>
            hasSignIn(agent) ? (
              <ModelRow key={`${agent}:${kind}`} agent={agent} kind={kind} runs={runs} listId={listId} onTyping={onTyping} />
            ) : (
              <OfferRow key={`${agent}:${kind}`} kind={kind} setting={runs.settings[agent][kind]} offers={offers} />
            ),
          )}
        </ul>
      )}
      <InternetChoice noBuilder={noBuilder} atInternet={atInternet} internet={runs.internet} />
    </div>
  );
}
