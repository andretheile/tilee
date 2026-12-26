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

import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { agents } from '../agents/index.ts';
import { WithHint } from '../components/Hint.tsx';
import { SpinnerIcon } from '../components/icons.tsx';
import { SettingsFoot, useUnsaved } from '../components/settings-foot.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { session } from '../entry/index.ts';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { useKept, type Agents, type ChannelName, type Routine, type Routines } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { CHANNEL_TEXT, channels, usableChannels } from './channels.ts';
import { scheduleText } from './routine-words.ts';
import { createRoutine, routines, updateRoutine } from './routines.ts';
import { useSurroundings } from './surroundings.ts';

/** The time first offered, in the account's time zone. */
const FIRST_TIME = '07:00';

/** Why no routine can arrange the board here, in the routines panel's words; null when one can. */
function unavailable(onHub: boolean, agents: Agents | null): string | null {
  if (onHub) return t("Routines run with your own AI, which you don't have here yet.");
  if (!agents) return null;
  if (agents.active === null) return t('Connect your AI first.');
  if (agents.agents[agents.active]?.signedIn === false) return t('Connect your AI again first.');
  return null;
}

/** The new routine's prompt, in the person's language: the message about the day. The arranging is the hub's paragraph. */
function morningPrompt(): string {
  return t('Write me a short message about today: what is in my calendar, what stands in Today and what is due. Keep it brief.');
}

/** `onRoutines`: opens Settings, Routines. */
export function ArrangeMorning({ onRoutines }: { onRoutines: () => void }) {
  const around = useSurroundings();
  const { onHub } = session.use();
  const { value: data, error: unread } = useKept(routines);
  const { value: told } = useKept(channels);
  const { value: ais } = useKept(agents);
  useEffect(() => {
    void routines.load();
    // A board on the hub has no AIs.
    if (!onHub) void agents.load();
    if (around.account !== null) void channels.load();
    // Asked for once, when the entry opens.
  }, []);

  const why = unavailable(onHub, ais);
  if (why) {
    return (
      <div className="settings-body arrange-morning" data-testid="arrange-morning">
        <p className="dialog-notice" role="status">
          {why}
        </p>
      </div>
    );
  }
  if (!data) return unread ? <p className="share-hint settings-body">{errorSentence(unread)}</p> : <LoadingRows n={1} />;
  return <Arranging data={data} channels={usableChannels(told)} onRoutines={onRoutines} />;
}

/** The switch, which says its state, and what is asked before it is on. */
function Arranging({ data, channels, onRoutines }: { data: Routines; channels: readonly ChannelName[]; onRoutines: () => void }) {
  const switchRef = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The routine whose mark was just taken away: it stays, and the entry says so.
  const [left, setLeft] = useState<string | null>(null);
  const marked = data.routines.find((routine) => routine.arranges) ?? null;

  const switchOff = async (routine: Routine) => {
    setBusy(true);
    setError(null);
    try {
      await updateRoutine(routine.id, { arranges: false });
      setLeft(routine.title);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  const press = () => {
    if (busy) return;
    if (marked) return void switchOff(marked);
    setLeft(null);
    setAsking(!asking);
  };
  const toRoutines = (
    <button type="button" className="link-button" onClick={onRoutines}>
      {t('Show it in Routines')}
    </button>
  );

  return (
    <div className="settings-body arrange-morning" data-testid="arrange-morning" data-on={marked ? '' : undefined}>
      <section className="settings-section">
        <Switch input={switchRef} marked={marked} busy={busy} onPress={press} />
        {marked && <p className="arrange-morning-state">{toRoutines}</p>}
        {!marked && left && (
          <p className="arrange-morning-state" role="status" data-testid="arrange-morning-left">
            {t('{routine} no longer arranges your board. It stays and still sends its message; to remove it, delete it in {place}.', { routine: left, place: settingsPlace('routines') })} {toRoutines}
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
          data={data}
          channels={channels}
          onClose={() => {
            setAsking(false);
            switchRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/** The title's "?" says what it does; the switch says its state: off, or which routine arranges and when. */
function Switch({ input, marked, busy, onPress }: { input: Ref<HTMLInputElement>; marked: Routine | null; busy: boolean; onPress: () => void }) {
  const stateId = useId();
  return (
    <label className="page-switch">
      <span className="switch">
        <input
          ref={input}
          type="checkbox"
          role="switch"
          aria-label={t('Arrange each morning')}
          aria-describedby={stateId}
          aria-busy={busy || undefined}
          checked={marked !== null}
          onChange={onPress}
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
  );
}

interface SwitchOnProps {
  /** Their routines, and the time zone the routines' times are in. */
  data: Routines;
  /** Where the message can go besides the board. */
  channels: readonly ChannelName[];
  onClose: () => void;
}

/**
 * Switching it on: the time and the channels for a new routine "Morning", or one of the person's
 * routines that arranges too. "Switch on" makes or marks it, with the session.
 */
function SwitchOn({ data, channels, onClose }: SwitchOnProps) {
  const form = useRef<HTMLFormElement>(null);
  const formId = useId();
  // A routine of theirs may arrange too once it runs: allowed and switched on.
  const theirs = data.routines.filter((routine) => routine.approved && routine.enabled);
  const [choice, setChoice] = useState<'new' | string>('new');
  const chosen = choice === 'new' ? null : (theirs.find((routine) => routine.id === choice) ?? null);
  const [time, setTime] = useState(FIRST_TIME);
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
      if (chosen) await updateRoutine(chosen.id, { arranges: true, tell: toldNow });
      else {
        await createRoutine({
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
      {theirs.length > 0 && <WhichRoutine theirs={theirs} choice={choice} onChoose={setChoice} />}
      {!chosen && <TimeOfDay timezone={data.timezone} time={time} onChange={setTime} />}
      <MorningMessage channels={channels} told={toldNow} onChange={setTold} />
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

/** A new routine, or one of theirs. */
function WhichRoutine({ theirs, choice, onChoose }: { theirs: readonly Routine[]; choice: string; onChoose: (choice: string) => void }) {
  return (
    <fieldset className="field arrange-morning-which">
      <legend className="field-label">{t('Which routine')}</legend>
      <label className="arrange-morning-choice">
        <input type="radio" name="arranging-routine" checked={choice === 'new'} onChange={() => onChoose('new')} />
        <span>{t('A new routine “{title}”', { title: t('Morning#routine') })}</span>
      </label>
      {theirs.map((routine) => (
        <label key={routine.id} className="arrange-morning-choice">
          <input type="radio" name="arranging-routine" checked={choice === routine.id} onChange={() => onChoose(routine.id)} />
          <span>
            {t('Let {title} arrange too', { title: routine.title })} <span className="field-hint">{scheduleText(routine.schedule)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function TimeOfDay({ timezone, time, onChange }: { timezone: string; time: string; onChange: (time: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <WithHint about={t('Time of day')} hint={t('Every day, in {zone}.', { zone: timezone.replace(/_/g, ' ') })}>
        <label className="field-label" htmlFor={id}>
          {t('Time of day')}
        </label>
      </WithHint>
      <input id={id} className="input routine-time" type="time" step={60} required value={time} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

/** Where the message goes besides the board: `told` are the channels ticked. */
function MorningMessage({ channels, told, onChange }: { channels: readonly ChannelName[]; told: readonly ChannelName[]; onChange: (told: ChannelName[]) => void }) {
  return (
    <fieldset className="field arrange-morning-tell">
      <legend className="field-label">{t('The morning message')}</legend>
      {channels.length > 0 ? (
        <>
          <span className="field-hint">{t('It comes in the assistant’s conversation, and also:')}</span>
          {channels.map((name) => (
            <label key={name} className="arrange-morning-choice">
              <input type="checkbox" checked={told.includes(name)} onChange={(event) => onChange(event.target.checked ? [...told, name] : told.filter((each) => each !== name))} />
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
  );
}
