// The first step of /welcome: which AI the person uses, or that they have none of them.

import { useEffect, useState, type RefObject } from 'react';
import { agents, startLogin } from '../../agents/index.ts';
import { WithHint } from '../../parts/Hint.tsx';
import { SpinnerIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { errorSentence, useKept, type FirstVisit } from '../../server/index.ts';
import { settingsPlace } from '../../words/settings-place.ts';
import { AGENT_SERVICES, type AgentName } from '../../shared/index.ts';
import { useSurroundings } from '../surroundings.ts';
import { AgentChoices, choicesOf } from './AgentChoices.tsx';
import { chooseAi, skipWelcome } from './visit.ts';
import { WorkspaceStrip } from './WorkspaceStrip.tsx';

/** The subscription each AI needs. To be checked against each vendor's current plans. */
const PLAN_NAMES: Record<AgentName, () => string> = {
  claude: () => t('Claude Pro or Max'),
  codex: () => t('a paid ChatGPT plan'),
  copilot: () => t('GitHub Copilot#plan'),
  antigravity: () => t('Google AI with your Google account'),
  grok: () => t('SuperGrok or X Premium Plus'),
  opencode: () => t('OpenCode#plan'),
};

/** The subscriptions a person needs one of. */
const planNames = (choices: readonly AgentName[]) => listText(choices.map((agent) => PLAN_NAMES[agent]()));

/** "A, B, C, or D". */
function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return t('{list}, or {last}', { list: items.slice(0, -1).join(', '), last: items.at(-1)! });
}

interface Props {
  visit: FirstVisit;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

export function Choice({ visit, headingRef, onNone }: Props & { onNone: () => void }) {
  const { appName } = useSurroundings();
  const chosen = visit.agent;
  const choices = choicesOf(useKept(agents).value);
  const [last, setPicked] = useState<AgentName | null>(chosen);
  const picked = last && choices.includes(last) ? last : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The hub keeps the choice: one made on another device shows here when nothing is picked yet.
  useEffect(() => {
    setPicked((current) => current ?? chosen);
  }, [chosen]);

  const go = async () => {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await chooseAi(picked);
      startLogin(picked);
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };

  return (
    <form
      className="onb-step"
      onSubmit={(event) => {
        event.preventDefault();
        void go();
      }}
    >
      <WithHint about={t('Which AI do you use?')} hint={t('It works with one of these: {plans}.', { plans: planNames(choices) })}>
        <h1 className="auth-title" id="welcome-title" tabIndex={-1} ref={headingRef}>
          {t('Which AI do you use?')}
        </h1>
      </WithHint>
      <p className="auth-lead">{t('{app} works with an AI subscription you already have.', { app: appName })}</p>
      <AgentChoices agents={choices} picked={picked} name="welcome-agent" labelledBy="welcome-title" onPick={setPicked} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="onb-foot">
        <button type="button" className="link-button" onClick={onNone}>
          {t("I don't have any of these")}
        </button>
        <button type="submit" className="button button-primary" disabled={!picked || busy}>
          {busy && <SpinnerIcon size={13} />}
          {picked ? t('Connect {agent}', { agent: AGENT_SERVICES[picked] }) : t('Connect')}
        </button>
      </div>
      <WorkspaceStrip workspace={visit.workspace} quiet />
    </form>
  );
}

export function NoSubscription({ visit, headingRef, onBack }: Props & { onBack: () => void }) {
  const { appName } = useSurroundings();
  const choices = choicesOf(useKept(agents).value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const skip = async () => {
    setBusy(true);
    setError(null);
    try {
      await skipWelcome();
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <div className="onb-step">
      <h1 className="auth-title" tabIndex={-1} ref={headingRef}>
        {t("You'll need one of these to chat")}
      </h1>
      <p className="auth-lead">
        {t("{app} doesn't come with an AI of its own. It works with your own subscription to one of these: {plans}.", {
          app: appName,
          plans: planNames(choices),
        })}
      </p>
      <p className="auth-lead">{t('Without one you can still use your board and see what other people share with you. You can connect an AI later, in {place}.', { place: settingsPlace('agents') })}</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="onb-foot">
        <button type="button" className="button" onClick={onBack}>
          {t('Back')}
        </button>
        <button type="button" className="button button-primary" disabled={busy} onClick={() => void skip()}>
          {busy && <SpinnerIcon size={13} />}
          {t('Go to my board')}
        </button>
      </div>
      <WorkspaceStrip workspace={visit.workspace} quiet />
    </div>
  );
}
