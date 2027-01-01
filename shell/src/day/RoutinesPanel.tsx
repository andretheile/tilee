// The settings' Routines: the person's routines, their runs today, and making or changing one.

import { useEffect, useState, type ReactNode } from 'react';
import { availability, chooseAgent, models, untilText } from '../agents/index.ts';
import { littleLeft } from '../parts/Hint.tsx';
import { PlusIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { session } from '../entry/index.ts';
import { useNow } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { cannotText } from '../words/internet.ts';
import { canReach } from '../rules/workspace.ts';
import { errorSentence, useKept, type Agents, type Routine, type Routines } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';
import { AGENT_SERVICES } from '../shared/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import { channels } from './channels.ts';
import { RoutineForm } from './RoutineForm.tsx';
import { RoutineRow } from './RoutineRow.tsx';
import { createRoutine, routines, updateRoutine } from './routines.ts';
import { useRunner } from './runner.ts';
import { useSurroundings } from './surroundings.ts';

/** How many routines a person can have. */
const ROUTINES_MAX = 20;

interface RoutinesPanelProps {
  /** The title over the panel while a routine is made or changed; null for the entry's own. */
  onTitle: (title: string | null) => void;
  /** What stands above the list, and not above the form. */
  children: ReactNode;
}

export function RoutinesPanel({ onTitle, children }: RoutinesPanelProps) {
  const around = useSurroundings();
  const { value: data, error } = useKept(routines);
  const now = useNow(20_000);
  const [editing, setEditing] = useState<Routine | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void routines.load();
    // The person's level for routines, which the form names.
    void models.load();
    // Where a routine's result can be told besides the board.
    if (around.account !== null) void channels.load();
    // Asked for once, when the panel opens.
  }, []);

  const title = editing === 'new' ? t('New routine') : editing ? t('Edit “{title}”', { title: editing.title }) : null;
  useEffect(() => {
    onTitle(title);
  }, [title, onTitle]);
  useEffect(() => () => onTitle(null), [onTitle]);

  const limited = data !== null && data.runsToday >= data.dailyLimit;
  // One frame for the list and the form: the window's own scrolling begins anew at the form only if the frame stays.
  return (
    <div className="settings-body routines-panel">
      {editing ? (
        <Editing key={editing === 'new' ? 'new' : editing.id} routine={editing === 'new' ? null : editing} all={data?.routines ?? []} onDone={() => setEditing(null)} />
      ) : (
        <>
          {data && <Notices data={data} now={now} />}
          {children}
          {!data ? (
            error ? (
              <p className="share-hint">{errorSentence(error)}</p>
            ) : (
              <LoadingRows />
            )
          ) : data.routines.length === 0 ? (
            <div className="routines-empty">
              <p className="chat-empty-title">{t('No routines yet')}</p>
              <p>{t('For example: every weekday at 07:00, look at my calendar and the weather, and put what matters into Today.')}</p>
            </div>
          ) : (
            <ul className="routine-list" aria-label={t('Your routines')}>
              {data.routines.map((routine) => (
                <RoutineRow key={routine.id} routine={routine} now={now} limited={limited} busy={busy} onBusy={setBusy} onEdit={() => setEditing(routine)} />
              ))}
            </ul>
          )}
          <div className="entry-actions">
            <button type="button" className="button" disabled={!data || data.routines.length >= ROUTINES_MAX} onClick={() => setEditing('new')}>
              <PlusIcon size={13} />
              {t('New routine')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** The form for a new routine (`null`) or one of theirs, in place of the list. */
function Editing({ routine, all, onDone }: { routine: Routine | null; all: readonly Routine[]; onDone: () => void }) {
  const tiles = useSurroundings().tiles();
  const { agents, level: routineLevel } = useRunner();
  const active = agents?.active ?? null;
  const levels = active ? agents?.agents[active]?.internetLevels : undefined;
  return (
    <RoutineForm
      routine={routine}
      widgets={tiles}
      taken={new Map(all.flatMap((one) => (one.widget ? [[one.widget, one.id] as const] : [])))}
      routineLevel={routineLevel}
      // What the agent that runs routines really gives here.
      levelNote={(level) => (active && levels ? cannotText(AGENT_SERVICES[active], level, levels) : null)}
      onCancel={onDone}
      onSave={async (input) => {
        await (routine ? updateRoutine(routine.id, input) : createRoutine(input));
        onDone();
      }}
    />
  );
}

/** Why routines that come due are skipped while the agent is paused or its time is up; null while it is there. */
function unavailableText(agents: Agents | null, now: number): string | null {
  const active = agents?.active ?? null;
  if (!active) return null;
  const there = availability(agents?.agents[active], now);
  const agent = AGENT_SERVICES[active];
  if (there?.kind === 'time-up') return t('The time you chose for {agent} is up: routines that come due are skipped until you sign in again.', { agent });
  if (there?.kind !== 'paused') return null;
  if (there.until === null) return t('{agent} is paused until you resume it: routines that come due are skipped. Resume it in {place}.', { agent, place: settingsPlace('agents') });
  return t('{agent} is paused until {until}: routines that come due are skipped. Resume it in {place}.', { agent, until: untilText(there.until, now), place: settingsPlace('agents') });
}

/** Above the list: how many runs are left today, and why routines do not run now. */
function Notices({ data, now }: { data: Routines; now: number }) {
  const { onHub } = session.use();
  // A run started now wakes a sleeping workspace and waits for it in its queue,
  // and a routine that comes due wakes it too: nothing is skipped for sleeping.
  const online = canReach(useWorkspace());
  const { agents } = useRunner();
  const unavailable = unavailableText(agents, now);
  // After a takeover, routines wait until the person chooses an agent by hand.
  const tookOver = agents?.activeChosenBy === 'takeover' ? agents.active : null;
  return (
    <>
      {littleLeft(data.runsToday, data.dailyLimit) && (
        <p className="dialog-notice" role="status" data-testid="routine-usage">
          {data.runsToday >= data.dailyLimit ? t('The daily limit is reached: routines wait for tomorrow.') : t('Runs today: {runs} of {limit}', { runs: data.runsToday, limit: data.dailyLimit })}
        </p>
      )}
      {!online && (
        <p className="dialog-notice" role="status">
          {onHub ? t("Routines run with your own AI, which you don't have here yet.") : t('Your AI is offline: routines that come due now are skipped.')}
        </p>
      )}
      {online && unavailable && (
        <p className="dialog-notice" role="status" data-testid="routines-unavailable">
          {unavailable}
        </p>
      )}
      {!unavailable && tookOver && (
        <div className="dialog-notice routines-took-over" role="status" data-testid="routines-took-over">
          <span>
            {t('{agent} took over the chat by itself when the AI you chose was signed out. Routines that come due are skipped until you choose the AI for them.', {
              agent: AGENT_SERVICES[tookOver],
            })}
          </span>
          <button type="button" className="button button-small button-primary" onClick={() => void chooseAgent(tookOver).catch(() => {})}>
            {t('Choose {agent}', { agent: AGENT_SERVICES[tookOver] })}
          </button>
        </div>
      )}
    </>
  );
}
