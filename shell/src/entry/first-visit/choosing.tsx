// The first step of /welcome: which AI the person uses, or that they have none of them; and the wait for the server's own AI,
// which nobody signs in to.

import { useEffect, useState, type RefObject } from 'react';
import { agents, startLogin } from '../../agents/index.ts';
import { WithHint } from '../../parts/Hint.tsx';
import { SpinnerIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { errorSentence, useKept, type FirstVisit } from '../../server/index.ts';
import { settingsPlace } from '../../words/settings-place.ts';
import { AGENT_SERVICES, hasSignIn, type AgentName, type SignInAgent } from '../../shared/index.ts';
import { useSurroundings } from '../surroundings.ts';
import { AgentChoices, choicesOf, ONBOARDING_AGENTS } from './AgentChoices.tsx';
import { chooseAi, skipWelcome } from './visit.ts';
import { WorkspaceStrip } from './WorkspaceStrip.tsx';

/** The subscription each AI needs. To be checked against each vendor's current plans. */
const PLAN_NAMES: Record<SignInAgent, () => string> = {
  claude: () => t('Claude Pro or Max'),
  codex: () => t('a paid ChatGPT plan'),
  copilot: () => t('GitHub Copilot#plan'),
  antigravity: () => t('Google AI with your Google account'),
  grok: () => t('SuperGrok or X Premium Plus'),
  opencode: () => t('OpenCode#plan'),
};

/** The subscriptions a person needs one of, for the AIs that they can choose from. */
function planNames(choices: readonly AgentName[]): string {
  const signedInTo = choices.filter(hasSignIn);
  return listText((signedInTo.length > 0 ? signedInTo : ONBOARDING_AGENTS).map((agent) => PLAN_NAMES[agent]()));
}

/** "A, B, C, or D". */
function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return t('{list}, or {last}', { list: items.slice(0, -1).join(', '), last: items.at(-1)! });
}

interface Props {
  visit: FirstVisit;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

export function Choice({ visit, headingRef, onNone, onServer }: Props & { onNone: () => void; onServer: () => void }) {
  const { appName } = useSurroundings();
  const offered = choicesOf(visit.serverModel, useKept(agents).value);
  const chosen = visit.agent;
  const [last, setPicked] = useState<AgentName | null>(chosen);
  // The server's own may have been withdrawn from the account since, and another may not be in the workspace, which says so later.
  const picked = last && offered.includes(last) ? last : null;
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
      if (hasSignIn(picked)) startLogin(picked);
      else onServer();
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
      <WithHint about={t('Which AI do you use?')} hint={t('It works with one of these: {plans}.', { plans: planNames(offered) })}>
        <h1 className="auth-title" id="welcome-title" tabIndex={-1} ref={headingRef}>
          {t('Which AI do you use?')}
        </h1>
      </WithHint>
      <p className="auth-lead">
        {visit.serverModel === undefined
          ? t('{app} works with an AI subscription you already have.', { app: appName })
          : t('{app} works with an AI subscription you already have, or with an AI of its own.', { app: appName })}
      </p>
      <AgentChoices agents={offered} serverModel={visit.serverModel} picked={picked} name="welcome-agent" labelledBy="welcome-title" onPick={setPicked} />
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
          {!picked ? t('Connect') : hasSignIn(picked) ? t('Connect {agent}', { agent: AGENT_SERVICES[picked] }) : t('Use {agent}', { agent: AGENT_SERVICES[picked] })}
        </button>
      </div>
      <WorkspaceStrip workspace={visit.workspace} quiet />
    </form>
  );
}

/** "Go to my board", without an AI that is ready there, beside the way back. */
function OnwardOrBack({ back, onBack }: { back: string; onBack: () => void }) {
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
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="onb-foot">
        <button type="button" className="button" onClick={onBack}>
          {back}
        </button>
        <button type="button" className="button button-primary" disabled={busy} onClick={() => void skip()}>
          {busy && <SpinnerIcon size={13} />}
          {t('Go to my board')}
        </button>
      </div>
    </>
  );
}

/** The person chose the server's own AI: it is there with the workspace, and the visit then ends by itself (visit.ts). */
export function ServerAi({ visit, headingRef, onOther }: Props & { onOther: () => void }) {
  return (
    <div className="onb-step">
      <h1 className="auth-title" tabIndex={-1} ref={headingRef}>
        {t('{agent} is almost ready', { agent: AGENT_SERVICES.server })}
      </h1>
      <p className="auth-lead">{t('You need no subscription for it and no sign-in. You can wait here a moment, or go to your board now: it answers there as soon as it is ready.')}</p>
      <OnwardOrBack back={t('Choose another')} onBack={onOther} />
      <WorkspaceStrip workspace={visit.workspace} />
    </div>
  );
}

export function NoSubscription({ visit, headingRef, onBack }: Props & { onBack: () => void }) {
  const { appName } = useSurroundings();
  const offered = choicesOf(visit.serverModel, useKept(agents).value);
  return (
    <div className="onb-step">
      <h1 className="auth-title" tabIndex={-1} ref={headingRef}>
        {t("You'll need one of these to chat")}
      </h1>
      <p className="auth-lead">
        {visit.serverModel === undefined
          ? t("{app} doesn't come with an AI of its own. It works with your own subscription to one of these: {plans}.", { app: appName, plans: planNames(offered) })
          : t('{agent} needs no subscription: go back to choose it. {app} also works with your own subscription to one of these: {plans}.', { agent: AGENT_SERVICES.server, app: appName, plans: planNames(offered) })}
      </p>
      <p className="auth-lead">{t('Without one you can still use your board and see what other people share with you. You can connect an AI later, in {place}.', { place: settingsPlace('agents') })}</p>
      <OnwardOrBack back={t('Back')} onBack={onBack} />
      <WorkspaceStrip workspace={visit.workspace} quiet />
    </div>
  );
}
