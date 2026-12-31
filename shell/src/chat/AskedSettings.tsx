// Under an answer whose run asked its person for something in the settings: a card with the changes that it proposes, or a
// button that opens a page there. The page draws all of it, outside any tile, and out of names that the hub checked. Nothing
// that an AI or a tile wrote stands in a card, and the chat's text has no fields and no buttons (markdown.ts), so neither
// can make one that looks like these. A yes sets exactly what the card shows, through the same requests as the settings.

import { useEffect } from 'react';
import { agents, setModel } from '../agents/index.ts';
import { ChangeCard } from '../parts/ChangeCard.tsx';
import { CheckIcon, CloseIcon, SettingsIcon } from '../parts/icons.tsx';
import { chooseLanguage, setTimezone } from '../entry/index.ts';
import { LANGUAGE_NAMES, t, type Language } from '../i18n/index.ts';
import { zoneLabel } from '../i18n/zones.ts';
import { askedLabel } from '../parts/asked-settings.ts';
import { ask, errorSentence, HubError, kept, useKept, type AgentName, type AskedChange, type AskedSettings as Asked, type ChannelName, type ServerAi } from '../server/index.ts';
import { AGENT_SERVICES } from '../shared/index.ts';
import { joinAnd } from '../tile/index.ts';
import { calledHere } from '../words/model-names.ts';
import { setSleep } from '../workspace/index.ts';
import { page, shownBoard } from './around.ts';
import { ofAgent, stepsOf, type AskedStep } from './asked-settings.ts';
import type { OfAnswer } from './cards.ts';

const askedSettings = kept('GET /api/chat/settings');

/** Asks for the list again. Several cards that ask at once are one request. */
let loading: Promise<void> | null = null;
const loadAsked = (): Promise<void> => (loading ??= askedSettings.load().finally(() => (loading = null)));

function valueText({ name, agent }: AskedChange, value: string, offers: readonly ServerAi[]): string {
  if (name === 'language') return LANGUAGE_NAMES[value as Language] ?? value;
  if (name === 'timezone') return zoneLabel(value);
  if (value === 'default') return t('Default');
  if (value === 'on') return t('on');
  if (value === 'off') return t('off');
  const offer = agent === 'server' ? offers.find(({ model }) => model === value) : undefined;
  return offer ? calledHere(offer) : value;
}

/** The label with the AI it is for, where that is not the one that answers the chat now. */
function changeLabel({ name, agent }: AskedChange, active: AgentName | null): string {
  const label = askedLabel(name);
  return agent && agent !== active ? t('{setting}, {agent}', { setting: label, agent: AGENT_SERVICES[agent] }) : label;
}

/** Refusals that say it stands otherwise than the page showed: the list was just read again and says how. */
function askedError(failure: unknown): string {
  if (failure instanceof HubError && ['already_answered', 'unknown_proposal', 'not_set'].includes(failure.code)) return t('This changed meanwhile. Look at it again.');
  return errorSentence(failure);
}

/** Each way to the person has a request of its own. */
const SET_CHANNEL: Record<ChannelName, (body: Record<string, boolean>) => Promise<unknown>> = {
  telegram: (body) => ask('PATCH /api/channels/telegram', { body }),
  mail: (body) => ask('PATCH /api/channels/mail', { body }),
  device: (body) => ask('PATCH /api/channels/device', { body }),
};

function make(step: AskedStep): Promise<unknown> {
  switch (step.set) {
    case 'timezone':
      return setTimezone(step.to);
    case 'model':
      return setModel(step.agent, step.kind, step.to);
    case 'sleep':
      return setSleep(step.to);
    case 'channel':
      return SET_CHANNEL[step.channel](step.to);
    case 'language':
      return chooseLanguage(step.to, shownBoard.get()?.mode === 'server');
  }
}

/** What the person says to the changes, which only a press of theirs calls. A yes is told to the hub once everything is set. */
async function answer({ run, changes }: Asked, yes: boolean): Promise<void> {
  try {
    if (yes) {
      const now = changes.some(ofAgent) ? (await ask('GET /api/agents/models')).settings : null;
      for (const step of stepsOf(changes, now)) await make(step);
    }
    await ask('POST /api/chat/settings/{run}', { run, body: { set: yes } });
  } finally {
    await askedSettings.load();
    // It waited there too.
    void kept('GET /api/notices').load();
  }
}

/** The changes of settings that a run proposed, or what became of them. */
function SettingsCard({ run }: { run: string }) {
  // Asked for anew with every card that comes: the settings may have changed since the list was read.
  useEffect(() => void loadAsked(), [run]);
  const { active = null, serverAi = [] } = useKept(agents).value ?? {};
  const asked = useKept(askedSettings).value?.proposals.find((one) => one.run === run);
  if (!asked) return null;
  const { became, changes } = asked;
  const data = { 'data-testid': 'asked-settings', 'data-run': run, 'data-became': became ?? 'waits' } as const;
  if (became !== null) {
    const settings = joinAnd(changes.map((change) => changeLabel(change, active)));
    const says = () => {
      if (became === 'set') return joinAnd(changes.map((change) => t('{setting}: {value}', { setting: changeLabel(change, active), value: valueText(change, change.value, serverAi) })));
      return became === 'no' ? t('Not changed: {settings}', { settings }) : t('There is a newer suggestion: {settings}', { settings });
    };
    return (
      <div className="routine-proposal" data-state={became === 'set' ? 'allowed' : 'declined'} {...data}>
        <p className="routine-proposal-head">
          {became === 'set' ? <CheckIcon size={12} /> : <CloseIcon size={12} />}
          <span role="status">{says()}</span>
        </p>
      </div>
    );
  }
  // What goes together with another change of the card is possible with it.
  const isGone = changes.some(({ name, now }) => now === null && !(name === 'mail.assistant' && changes.some((other) => other.name === 'mail.on')));
  return (
    <ChangeCard
      name={t('Proposed change of your settings')}
      rows={changes.map((change) => ({
        key: change.name,
        label: changeLabel(change, active),
        before: change.now === null ? t('off') : valueText(change, change.now, serverAi),
        after: valueText(change, change.value, serverAi),
      }))}
      blocked={isGone ? t('This can no longer be changed.') : null}
      onChange={() => answer(asked, true)}
      onRefuse={() => answer(asked, false)}
      sentence={askedError}
      data={data}
    />
  );
}

export function AskedSettings({ message: { run, settings } }: OfAnswer) {
  if (!run || !settings) return null;
  return (
    <div className="chat-proposals" data-run={run}>
      <SettingsCard run={run} />
    </div>
  );
}

/** The pages of the settings that a run handed over: a button for each that this session is offered. */
export function AskedPages({ message: { pages = [] } }: OfAnswer) {
  const settingsPage = page.useSettingsPage();
  const offered = pages.flatMap((name) => settingsPage(name) ?? []);
  if (offered.length === 0) return null;
  return (
    <div className="chat-next asked-pages" data-testid="asked-pages">
      {offered.map(({ entry, title, open }) => (
        <button key={entry} type="button" className="button button-small" data-entry={entry} onClick={open}>
          <SettingsIcon size={12} />
          {t('Open {title}', { title })}
        </button>
      ))}
    </div>
  );
}
