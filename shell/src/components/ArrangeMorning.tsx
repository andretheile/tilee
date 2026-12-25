// Settings, Board, "Arrange each morning": the board that arranges itself. A routine of the person's
// own, marked `arranges` (only a session marks one, and at most one routine has the mark), tells them
// what is on today and sends the day's order of the board; the hub adds the arranging to its run's
// prompt, so that its own prompt only asks for the message.
//
// Switching it on asks under the switch, and nothing is on before "Switch on": the time (07:00 offered, in the account's time zone), the
// channels the message also goes to (those the person paired), and, when they have routines, a new
// routine "Morning" or one of theirs. Switching it off takes the mark away; the routine stays and
// still sends its message. Where routines cannot run (no workspace, no agent signed in), the entry
// says so as the routines panel does, and has no switch.

import { useEffect, useId, useRef, useState } from 'react';
import { CHANNEL_NAMES, type ChannelName, type ChannelsResponse, type Routine } from '../shared/index.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { t } from '../i18n/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { WithHint } from './Hint.tsx';
import { SpinnerIcon } from './icons.tsx';
import { scheduleText } from './Routines.tsx';
import { SettingsFoot, useUnsaved } from './settings-foot.tsx';
import { LoadingRows } from './Skeleton.tsx';

/** The time first offered, in the account's time zone. */
const FIRST_TIME = '07:00';

const CHANNEL_TEXT: Record<ChannelName, () => string> = { telegram: () => t('Telegram'), mail: () => t('Mail'), device: () => t('My devices') };

/** The channels the person can be told on: Telegram once paired, mail once switched on, their devices once one is allowed. */
function usableChannels(channels: ChannelsResponse | null): ChannelName[] {
  return CHANNEL_NAMES.filter((name) => (name === 'telegram' ? channels?.telegram?.paired === true : name === 'mail' ? channels?.mail?.on === true : (channels?.device?.devices.length ?? 0) > 0));
}

/** Why no routine can arrange the board here, in the routines panel's words; null when one can. */
function unavailable(state: ClientState): string | null {
  if (state.workspaceMode === 'hub') return t("Routines run with your own AI, which you don't have here yet.");
  const agents = state.agents;
  if (!agents) return null;
  if (agents.active === null) return t('Connect your AI first.');
  if (agents.agents[agents.active]?.signedIn === false) return t('Connect your AI again first.');
  return null;
}

/** The new routine's prompt, in the person's language: the message about the day. The arranging is the hub's paragraph. */
function morningPrompt(): string {
  return t('Write me a short message about today: what is in my calendar, what stands in Today and what is due. Keep it brief.');
}

interface EntryProps {
  state: ClientState;
  client: BoardClient;
  /** Opens Settings, Routines. */
  onRoutines: () => void;
}

export function ArrangeMorningEntry({ state, client, onRoutines }: EntryProps) {
  const stateId = useId();
  const switchRef = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The routine whose mark was just taken away: it stays, and the entry says so.
  const [left, setLeft] = useState<string | null>(null);
  useEffect(() => {
    void client.loadRoutines();
    if (state.workspaceMode !== 'hub') void client.loadAgents();
    void client.loadChannels();
  }, [client]);

  const data = state.routines;
  const why = unavailable(state);
  if (why) {
    return (
      <div className="settings-body arrange-morning" data-testid="arrange-morning">
        <p className="dialog-notice" role="status">
          {why}
        </p>
      </div>
    );
  }
  if (!data) return state.routinesError ? <p className="share-hint settings-body">{state.routinesError}</p> : <LoadingRows n={1} />;
  const marked = data.routines.find((routine) => routine.arranges) ?? null;
  const on = marked !== null;

  const switchOff = async (routine: Routine) => {
    setBusy(true);
    setError(null);
    try {
      await client.updateRoutine(routine.id, { arranges: false });
      setLeft(routine.title);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-body arrange-morning" data-testid="arrange-morning" data-on={on ? '' : undefined}>
      <section className="settings-section">
        {/* The title's "?" says what it does; the switch says its state: off, or which routine arranges and when. */}
        <label className="page-switch">
          <span className="switch">
            <input
              ref={switchRef}
              type="checkbox"
              role="switch"
              aria-label={t('Arrange each morning')}
              aria-describedby={stateId}
              aria-busy={busy || undefined}
              checked={on}
              onChange={() => {
                if (busy) return;
                if (marked) void switchOff(marked);
                else {
                  setLeft(null);
                  setAsking(!asking);
                }
              }}
            />
            <span />
          </span>
          <span className="page-switch-text">
            <span className="page-switch-name" id={stateId} data-testid={marked ? 'arrange-morning-routine' : undefined}>
              {!marked
                ? t('Off')
                : marked.enabled
                  ? t('{routine} arranges your board, {schedule}.', { routine: marked.title, schedule: scheduleText(marked.schedule, true) })
                  : t('{routine} arranges your board, but it is switched off and does not run.', { routine: marked.title })}
            </span>
          </span>
        </label>
        {marked && (
          <p className="arrange-morning-state">
            <button type="button" className="link-button" onClick={onRoutines}>
              {t('Show it in Routines')}
            </button>
          </p>
        )}
        {!marked && left && (
          <p className="arrange-morning-state" role="status" data-testid="arrange-morning-left">
            {t('{routine} no longer arranges your board. It stays and still sends its message; to remove it, delete it in {place}.', { routine: left, place: settingsPlace('routines') })}{' '}
            <button type="button" className="link-button" onClick={onRoutines}>
              {t('Show it in Routines')}
            </button>
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </section>
      {asking && !marked && (
        <SwitchOn
          state={state}
          client={client}
          routines={data.routines}
          timezone={data.timezone}
          onClose={() => {
            setAsking(false);
            switchRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

interface SwitchOnProps {
  state: ClientState;
  client: BoardClient;
  routines: readonly Routine[];
  /** The time zone the routines' times are in. */
  timezone: string;
  onClose: () => void;
}

/**
 * Switching it on: the time and the channels for a new routine "Morning", or one of the person's
 * routines that arranges too. "Switch on" makes or marks it, with the session.
 */
function SwitchOn({ state, client, routines, timezone, onClose }: SwitchOnProps) {
  const form = useRef<HTMLFormElement>(null);
  const formId = useId();
  const timeId = useId();
  // A routine of theirs may arrange too once it runs: allowed and switched on.
  const theirs = routines.filter((routine) => routine.approved && routine.enabled);
  const [choice, setChoice] = useState<'new' | string>('new');
  const chosen = choice === 'new' ? null : (theirs.find((routine) => routine.id === choice) ?? null);
  const [time, setTime] = useState(FIRST_TIME);
  const usable = usableChannels(state.channels);
  // The channels ticked, per choice: a routine of theirs starts from its own.
  const [tells, setTells] = useState<Record<string, ChannelName[]>>({});
  const toldNow = tells[choice] ?? chosen?.tell ?? [];
  const setTold = (next: ChannelName[]) => setTells((was) => ({ ...was, [choice]: next }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUnsaved(!busy && (time !== FIRST_TIME || choice !== 'new' || Object.keys(tells).length > 0));
  useEffect(() => form.current?.querySelector('input')?.focus(), []);

  const submit = async () => {
    if (!chosen && !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) return setError(t('Choose a time of day.'));
    setBusy(true);
    setError(null);
    try {
      if (chosen) await client.updateRoutine(chosen.id, { arranges: true, tell: toldNow });
      else {
        await client.createRoutine({
          title: t('Morning#routine'),
          prompt: morningPrompt(),
          schedule: { kind: 'daily', times: [time] },
          quiet: false,
          tell: toldNow,
          arranges: true,
        });
      }
      onClose();
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };

  return (
    <form
      ref={form}
      id={formId}
      className="settings-section arrange-morning-fields"
      data-testid="arrange-morning-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {theirs.length > 0 && (
        <fieldset className="field arrange-morning-which">
          <legend className="field-label">{t('Which routine')}</legend>
          <label className="arrange-morning-choice">
            <input type="radio" name="arranging-routine" checked={choice === 'new'} onChange={() => setChoice('new')} />
            <span>{t('A new routine “{title}”', { title: t('Morning#routine') })}</span>
          </label>
          {theirs.map((routine) => (
            <label key={routine.id} className="arrange-morning-choice">
              <input type="radio" name="arranging-routine" checked={choice === routine.id} onChange={() => setChoice(routine.id)} />
              <span>
                {t('Let {title} arrange too', { title: routine.title })} <span className="field-hint">{scheduleText(routine.schedule)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {!chosen && (
        <div className="field">
          <WithHint about={t('Time of day')} hint={t('Every day, in {zone}.', { zone: timezone.replace(/_/g, ' ') })}>
            <label className="field-label" htmlFor={timeId}>
              {t('Time of day')}
            </label>
          </WithHint>
          <input id={timeId} className="input routine-time" type="time" step={60} required value={time} onChange={(event) => setTime(event.target.value)} />
        </div>
      )}
      <fieldset className="field arrange-morning-tell">
        <legend className="field-label">{t('The morning message')}</legend>
        {usable.length > 0 ? (
          <>
            <span className="field-hint">{t('It comes in the assistant’s conversation, and also:')}</span>
            {usable.map((name) => (
              <label key={name} className="arrange-morning-choice">
                <input
                  type="checkbox"
                  checked={toldNow.includes(name)}
                  onChange={(event) => setTold(event.target.checked ? [...toldNow, name] : toldNow.filter((each) => each !== name))}
                />
                <span>{CHANNEL_TEXT[name]()}</span>
              </label>
            ))}
          </>
        ) : (
          <span className="field-hint" data-testid="arrange-morning-no-channel">
            {t('It comes in the assistant’s conversation. To get it on Telegram or by mail too, pair one in {place}.', { place: settingsPlace('channels') })}
          </span>
        )}
      </fieldset>
      <SettingsFoot>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="button" onClick={onClose}>
          {t('Cancel')}
        </button>
        <button type="submit" form={formId} className="button button-primary" disabled={busy}>
          {busy && <SpinnerIcon size={13} />}
          {t('Switch on')}
        </button>
      </SettingsFoot>
    </form>
  );
}
