// Settings, Board, "Arrange each morning": the board that arranges itself. A routine of the person's
// own, marked `arranges` (only a session marks one, and at most one routine has the mark), tells them
// what is on today and sends the day's order of the board; the hub adds the arranging to its run's
// prompt, so that its own prompt only asks for the message.
//
// Switching it on opens a short dialog: the time (07:00 offered, in the account's time zone), the
// channels the message also goes to (those the person paired), and, when they have routines, a new
// routine "Morning" or one of theirs. Switching it off takes the mark away; the routine stays and
// still sends its message. Where routines cannot run (no workspace, no agent signed in), the entry
// says so as the routines panel does, and has no switch.

import { useEffect, useId, useState } from 'react';
import { CHANNEL_NAMES, type ChannelName, type ChannelsResponse, type Routine } from '../shared/index.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { t } from '../i18n/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { Head, useModal } from './FolderDialogs.tsx';
import { SpinnerIcon } from './icons.tsx';
import { scheduleText } from './Routines.tsx';

/** The time first offered, in the account's time zone. */
const FIRST_TIME = '07:00';

const CHANNEL_TEXT: Record<ChannelName, () => string> = { telegram: () => t('Telegram'), mail: () => t('Mail'), device: () => t('My devices') };

/** The channels the person can be told on: Telegram once paired, mail once switched on, their devices once one is allowed. */
function usableChannels(channels: ChannelsResponse | null): ChannelName[] {
  return CHANNEL_NAMES.filter((name) => (name === 'telegram' ? channels?.telegram?.paired === true : name === 'mail' ? channels?.mail?.on === true : (channels?.device?.devices.length ?? 0) > 0));
}

/** Why no routine can arrange the board here, in the routines panel's words; null when one can. */
function unavailable(state: ClientState): string | null {
  if (state.workspaceMode === 'hub') return t("You don't have a workspace yet. Routines run there, with your AI.");
  const agents = state.agents;
  if (!agents) return null;
  if (agents.active === null) return t('Connect your AI first.');
  if (agents.agents[agents.active]?.signedIn === false) return t('Sign in to your agent again first.');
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
  if (!data) return <p className="share-hint settings-body">{state.routinesError ?? t('Loading…')}</p>;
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
        {/* The entry's lead says what it does; the switch says its state: off, or which routine arranges and when. */}
        <label className="page-switch">
          <span className="switch">
            <input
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
                  setAsking(true);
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
      {asking && <SwitchOnDialog state={state} client={client} routines={data.routines} timezone={data.timezone} onClose={() => setAsking(false)} />}
    </div>
  );
}

interface DialogProps {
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
function SwitchOnDialog({ state, client, routines, timezone, onClose }: DialogProps) {
  const modal = useModal(onClose);
  const titleId = useId();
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
    <dialog
      {...modal}
      onCancel={(event) => {
        // Escape closes this dialog alone, not the settings under it.
        event.stopPropagation();
        modal.onCancel(event);
      }}
      className="dialog arrange-morning-dialog"
      aria-labelledby={titleId}
      data-testid="arrange-morning-dialog"
    >
      <form
        className="dialog-body"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Head id={titleId} title={t('Arrange each morning')} lead={t('A routine runs each morning: it sends you a short message about the day and puts your tiles in the order of what matters today.')} onClose={onClose} />
        <div className="arrange-morning-fields">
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
                    {t('Let {title} arrange too', { title: routine.title })}
                    <span className="field-hint"> · {scheduleText(routine.schedule)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {!chosen && (
            <label className="field">
              <span className="field-label">{t('Time of day')}</span>
              <input className="input routine-time" type="time" step={60} required value={time} onChange={(event) => setTime(event.target.value)} />
              <span className="field-hint">{t('Every day, in {zone}.', { zone: timezone.replace(/_/g, ' ') })}</span>
            </label>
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
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button button-primary" disabled={busy}>
            {busy && <SpinnerIcon size={13} />}
            {t('Switch on')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
