// How much internet the assistant and the routines have.

import { useRef, useState } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { errorSentence } from '../error-sentence.ts';
import { useReveal } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { cannotText, levelName } from '../internet.ts';
import { kept, useKept, type InternetSettings } from '../server/index.ts';
import { AGENT_SERVICES, INTERNET_LEVELS, internetFit, type AgentName, type InternetLevel } from '../shared/index.ts';
import { agentOf, agents, setInternet } from './agents.ts';
import { SiteList } from './SiteList.tsx';

/** The kinds of run that have a level of internet (INTERNET_LEVELS). */
const INTERNET_KINDS = ['assistant', 'routine'] as const;
type InternetKind = (typeof INTERNET_KINDS)[number];

const INTERNET_KIND_NAMES: Record<InternetKind, () => string> = { assistant: () => t('Assistant'), routine: () => t('Routines') };

/** What the levels mean for one agent in particular, when the agent answering the chat is it. */
const INTERNET_AGENT_NOTES: Partial<Record<AgentName, () => string>> = {
  copilot: () => t('GitHub Copilot searches with GitHub’s own search, which GitHub offers it only while it is signed in with a GitHub account.'),
};

/**
 * The level for the assistant and for routines, and the list of sites when a level uses it or it has
 * names. What stays true at every level stands behind the title's "?".
 */
export function InternetChoice({ internet: saved, noBuilder, atInternet }: { internet: InternetSettings; noBuilder: boolean; atInternet: boolean }) {
  const sectionRef = useRef<HTMLElement>(null);
  // Opened from a run that did not start for its level of internet: the choice is what to look at,
  // once the dialog is open and while what is above it still grows.
  useReveal(sectionRef, atInternet);
  const [status, setStatus] = useState<{ kind: InternetKind; text: string; error: boolean } | null>(null);
  // The level just chosen shows at once, before the hub has answered; a refusal puts it back.
  const [chosen, setChosen] = useState<Partial<Record<InternetKind, InternetLevel>>>({});
  const { value: routines } = useKept(kept('GET /api/routines'));
  const { value: all } = useKept(agents);
  const internet = { ...saved, ...chosen };
  // What the workspace really does: the active agent's runner says which levels it can give.
  const active = all?.active ?? null;
  const given = active ? agentOf(active, all)?.internetLevels : undefined;
  const cannot = (level: InternetLevel) => (active && given ? cannotText(AGENT_SERVICES[active], level, given) : null);
  // A level the agent gives less of is a note; one at which its runs do not start, a warning.
  const fit = (level: InternetLevel) => (given ? internetFit(level, given)?.kind : undefined);
  // A routine of its own at `sites` uses the list too.
  const routineSites = (routines?.routines ?? []).some((r) => r.internet === 'sites');
  const showSites = internet.assistant === 'sites' || internet.routine === 'sites' || routineSites || internet.sites.length > 0;

  const choose = async (kind: InternetKind, level: InternetLevel) => {
    setChosen((c) => ({ ...c, [kind]: level }));
    setStatus(null);
    try {
      await setInternet({ [kind]: level });
      setStatus({ kind, text: t('Saved.'), error: false });
    } catch (failure) {
      setStatus({ kind, text: errorSentence(failure), error: true });
    } finally {
      setChosen(({ [kind]: _, ...rest }) => rest);
    }
  };

  return (
    <section ref={sectionRef} className="settings-section internet" aria-labelledby="internet-title" data-testid="internet-settings">
      <WithHint
        about={t('Internet')}
        hint={
          <>
            <p>{t('Text from the web is text from strangers, and a run that reads it can be steered by it. The level decides what such a run could send out, not whether it can be steered.')}</p>
            <p>{noBuilder ? t('The commands of a run have no network at any level.') : t('The builder always has the internet. The commands of an assistant or routine run have no network at any level.')}</p>
            {active && INTERNET_AGENT_NOTES[active] && <p>{INTERNET_AGENT_NOTES[active]()}</p>}
          </>
        }
      >
        <h3 className="settings-heading" id="internet-title">
          {t('Internet')}
        </h3>
      </WithHint>
      <div className="internet-kinds">
        {INTERNET_KINDS.map((kind) => (
          <fieldset key={kind} className="internet-kind" data-kind={kind}>
            <legend className="model-name">
              {INTERNET_KIND_NAMES[kind]()}
            </legend>
            <div className="internet-levels" role="radiogroup" aria-label={t('Internet for {kind}', { kind: INTERNET_KIND_NAMES[kind]() })}>
              {INTERNET_LEVELS.map((level) => (
                <label
                  key={level}
                  className="internet-level"
                  data-level={level}
                  data-checked={internet[kind] === level ? '' : undefined}
                  data-cannot={cannot(level) ? '' : undefined}
                  data-fit={fit(level)}
                >
                  <input type="radio" name={`internet-${kind}`} value={level} checked={internet[kind] === level} onChange={() => void choose(kind, level)} />
                  <span className="internet-level-text">
                    {levelName(level)}
                    {/* Still a choice: the user may switch to an agent that can give it. */}
                    {cannot(level) && (
                      <span className="internet-level-cannot" data-fit={fit(level)}>
                        {cannot(level)}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
            {status?.kind === kind && (
              <p className="model-status" role={status.error ? 'alert' : 'status'} data-error={status.error ? '' : undefined}>
                {status.text}
              </p>
            )}
          </fieldset>
        ))}
      </div>
      {showSites && <SiteList sites={internet.sites} used={internet.assistant === 'sites' || internet.routine === 'sites' || routineSites} />}
    </section>
  );
}
