// The first step of /welcome: which AI the person uses, or that they have none of them. Where the server has an AI of its own
// for them they are not asked: that is theirs, nobody signs in to it, and the page says whose computer answers.

import { useEffect, useState, type RefObject } from 'react';
import { agents, startLogin, whoReads } from '../../agents/index.ts';
import { WithHint } from '../../parts/Hint.tsx';
import { SpinnerIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { errorSentence, useKept, type FirstVisit } from '../../server/index.ts';
import { calledHere } from '../../words/model-names.ts';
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
  opencode: () => t('a key from a provider such as OpenRouter'),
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
  const [serverAi] = visit.serverAi;
  const offered = choicesOf(serverAi, useKept(agents).value);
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
        {serverAi === undefined
          ? t('{app} works with an AI subscription you already have, or with a key from a provider.', { app: appName })
          : t('{app} works with an AI of its own, or with one that you already have.', { app: appName })}
      </p>
      <AgentChoices agents={offered} serverAi={serverAi} picked={picked} name="welcome-agent" labelledBy="welcome-title" onPick={setPicked} />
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
function OnwardOrBack({ onBack }: { onBack?: () => void }) {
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
        {onBack ? (
          <button type="button" className="button" onClick={onBack}>
            {t('Back')}
          </button>
        ) : (
          <span />
        )}
        <button type="button" className="button button-primary" disabled={busy} onClick={() => void skip()}>
          {busy && <SpinnerIcon size={13} />}
          {t('Go to my board')}
        </button>
      </div>
    </>
  );
}

/**
 * The server's own AI is theirs: it is there with the workspace, and the visit then ends by itself (visit.ts). `onBack`, for
 * whoever came here from the choice.
 */
export function WaitForServerAi({ visit, headingRef, onBack }: Props & { onBack?: () => void }) {
  const [serverAi] = visit.serverAi;
  const model = serverAi ? calledHere(serverAi) : '';
  return (
    <div className="onb-step">
      <h1 className="auth-title" tabIndex={-1} ref={headingRef}>
        {t('{agent} is almost ready', { agent: AGENT_SERVICES.server })}
      </h1>
      <p className="auth-lead">
        {serverAi?.stands === 'comes'
          ? t('You don’t need a subscription or a sign-in. Its model, {model}, is still downloading, which can take an hour. You can use your board before that.', { model })
          : t('It is {model}, and you don’t need a subscription or a sign-in. Wait here a moment, or go to your board now. It answers there as soon as it is ready.', { model })}
      </p>
      <p className="auth-lead" data-testid="server-ai-reads">
        {serverAi && whoReads(serverAi)}
      </p>
      <p className="auth-lead">{t('You can connect another AI at any time, in {place}.', { place: settingsPlace('agents') })}</p>
      <OnwardOrBack onBack={onBack} />
      <WorkspaceStrip workspace={visit.workspace} />
    </div>
  );
}

export function NoSubscription({ visit, headingRef, onBack }: Props & { onBack: () => void }) {
  const { appName } = useSurroundings();
  const [serverAi] = visit.serverAi;
  const offered = choicesOf(serverAi, useKept(agents).value);
  return (
    <div className="onb-step">
      <h1 className="auth-title" tabIndex={-1} ref={headingRef}>
        {t("You'll need one of these to chat")}
      </h1>
      <p className="auth-lead">
        {serverAi === undefined
          ? t("{app} doesn't come with an AI of its own. It works with one of these: {plans}.", { app: appName, plans: planNames(offered) })
          : t('{agent} needs no subscription: go back to choose it. {app} also works with one of these: {plans}.', { agent: AGENT_SERVICES.server, app: appName, plans: planNames(offered) })}
      </p>
      <p className="auth-lead">{t('Without one you can still use your board and see what other people share with you. You can connect an AI later, in {place}.', { place: settingsPlace('agents') })}</p>
      <OnwardOrBack onBack={onBack} />
      <WorkspaceStrip workspace={visit.workspace} quiet />
    </div>
  );
}
