// "Contents" in a tile's history: what was in it before its last changes, newest first, each with when,
// who and what changed, and "Put this back". The hub keeps it (crates/boards/src/earlier.rs), so it is there
// without a workspace and while one sleeps. The page never gets the contents themselves, only what
// changed; and nobody but the tile's owner gets even that.
//
// A line stands for what the tile held from then on; the first is what it holds now. Putting one back
// is a change as any other and has a line of its own, so it asks nothing first, except for contents of
// another form than the tile reads now.

import { useEffect, useRef, useState } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { AlertIcon, SpinnerIcon } from '../components/icons.tsx';
import { errorSentence } from '../error-sentence.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { useAnswer } from '../parts/use-answer.ts';
import { HubError } from '../request.ts';
import { savedAt } from '../restored.ts';
import { ask, type ContentsWriter, type EarlierContents, type EarlierContentsResponse, useHeard } from '../server/index.ts';
import { useAround } from './around.ts';
import { changeLine, writerWords } from './contents-words.ts';
import { subscribeData } from './data.ts';

/** A tile's earlier contents are kept this long after they were replaced, and at most so many per tile. */
const EARLIER_CONTENTS_DAYS = 30;
const EARLIER_CONTENTS_PER_TILE = 20;

/** This many lines show at first; the rest on a press, so that how the tile is built is not far below. */
const SHOWN = 5;

/** What a tile held from `at` on. `made`: the change that made it so, where that is known. */
interface Held {
  /** Its id, to put it back; null for what the tile holds now. */
  id: number | null;
  at: string;
  writer: ContentsWriter | null;
  made: EarlierContents['change'] | null;
  otherVersion: boolean;
}

const sameWriter = (a: ContentsWriter, b: ContentsWriter): boolean => a.kind === b.kind && a.own === b.own && a.by?.id === b.by?.id;

/** Whether `change` is what made contents that `writer` stored at `at`: a script's data may have come again since, which the hub does not keep. */
function madeBy(change: EarlierContents['change'] | undefined, at: string, writer: ContentsWriter): boolean {
  if (!change || !sameWriter(change.writer, writer)) return false;
  return (writer.kind !== 'script' && writer.kind !== 'push') || Math.abs(Date.parse(at) - Date.parse(change.until)) < 1000;
}

function heldOf({ updatedAt, present, earlier }: EarlierContentsResponse): Held[] {
  const now: Held[] =
    updatedAt === null
      ? []
      : [{ id: null, at: updatedAt, writer: present?.writer ?? null, made: earlier.find((e) => e.id === present?.replaced)?.change ?? null, otherVersion: false }];
  return [
    ...now,
    ...earlier.map((e, i): Held => {
      const change = earlier[i + 1]?.change;
      return { id: e.id, at: e.storedAt, writer: e.writer, made: change && madeBy(change, e.storedAt, e.writer) ? change : null, otherVersion: e.otherVersion };
    }),
  ];
}

/** What the tile held, and what a person does with it here: puts one back, or deletes all of it. */
function useHeldContents(name: string, now: number) {
  const [sending, setSending] = useState<number | 'all' | null>(null);
  /** The contents of another form that wait for a second yes. */
  const [asking, setAsking] = useState<number | null>(null);
  /** What came of the last press. */
  const [said, setSaid] = useState<{ notice?: string; error?: string }>({});

  const { value: data, error: loadError, again } = useAnswer(() => ask('GET /api/widgets/{tile}/contents', { tile: name }), [name, useHeard()]);
  // What is in the tile is another now: so is what was in it before.
  useEffect(() => subscribeData(name, again), [name, again]);

  const putBack = async (one: Held, otherVersion: boolean) => {
    if (one.id === null || !data?.updatedAt) return;
    setSending(one.id);
    setSaid({});
    try {
      await ask('POST /api/widgets/{tile}/contents/{id}/restore', { tile: name, id: String(one.id), body: { base: data.updatedAt, ...(otherVersion && { otherVersion }) } });
      setAsking(null);
      setSaid({ notice: t('Put back what was there on {time}.', { time: savedAt(Date.parse(one.at), now) }) });
    } catch (failure) {
      const code = failure instanceof HubError ? failure.code : '';
      if (code === 'other_version') setAsking(one.id);
      else {
        setAsking(null);
        setSaid({
          error:
            code === 'changed'
              ? t('The tile changed just now, so nothing was put back. The list below is up to date again.')
              : code === 'not_kept'
                ? t('What was there before is no longer kept.')
                : errorSentence(failure),
        });
      }
    } finally {
      again();
      setSending(null);
    }
  };

  const deleteAll = async () => {
    setSending('all');
    setSaid({});
    try {
      await ask('DELETE /api/widgets/{tile}/contents', { tile: name });
      again();
      setSaid({ notice: t('The earlier contents are deleted.') });
    } catch (failure) {
      setSaid({ error: errorSentence(failure) });
    } finally {
      setSending(null);
    }
  };

  return { data, loadError, held: data ? heldOf(data) : [], sending, asking, setAsking, said, putBack, deleteAll };
}

export function TileContents({ name, title }: { name: string; title: string }) {
  const acting = useAround((page) => page.actor() !== null);
  const now = useNow();
  const section = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  /** The question before all of it is deleted stands open. */
  const [deleting, setDeleting] = useState(false);
  /** Where the focus goes back to when a question is cancelled. */
  const [refocus, setRefocus] = useState<string | null>(null);
  const { data, loadError, held, sending, asking, setAsking, said, putBack, deleteAll } = useHeldContents(name, now);

  useEffect(() => {
    if (!refocus) return;
    section.current?.querySelector<HTMLElement>(refocus)?.focus();
    setRefocus(null);
  }, [refocus]);

  const shown = all ? held : held.slice(0, SHOWN);
  return (
    <section className="widget-history-part tile-contents" ref={section} aria-labelledby="widget-history-contents" data-testid="history-contents">
      <ContentsHeading />
      {said.notice && (
        <p className="panel-notice" data-tone="muted" role="status">
          {said.notice}
        </p>
      )}
      {(said.error !== undefined || (data && loadError !== null)) && (
        <p className="panel-notice" data-tone="danger" role="alert">
          {said.error ?? errorSentence(loadError)}
        </p>
      )}
      {!data ? (
        <p className="panel-empty" role={loadError === null ? undefined : 'alert'}>
          {loadError === null ? t('Loading the history…') : errorSentence(loadError)}
        </p>
      ) : data.earlier.length === 0 ? (
        <p className="share-hint">{t('Nothing earlier is kept. Once something in this tile changes, what was there before is here.')}</p>
      ) : (
        <ol className="commits" aria-label={t('Contents of “{title}”', { title })}>
          {shown.map((one) => (
            <HeldLine
              key={one.id ?? 'now'}
              one={one}
              now={now}
              acting={acting}
              sending={typeof sending === 'number' ? sending : null}
              asking={asking !== null && asking === one.id}
              onPutBack={(yes) => (one.otherVersion && !yes ? setAsking(one.id) : void putBack(one, yes))}
              onCancel={() => {
                setAsking(null);
                setRefocus(`[data-contents="${one.id}"] .commit-restore`);
              }}
            />
          ))}
        </ol>
      )}
      {held.length > SHOWN && !all && (
        <div>
          <button type="button" className="button button-small" onClick={() => setAll(true)}>
            {t('Show {n} more|Show {n} more', { n: held.length - SHOWN })}
          </button>
        </div>
      )}
      {deleting ? (
        <DeleteQuestion
          title={title}
          sends={sending === 'all'}
          onDelete={() => void deleteAll().then(() => setDeleting(false))}
          onCancel={() => {
            setDeleting(false);
            setRefocus('.history-delete');
          }}
        />
      ) : (
        data &&
        data.earlier.length > 0 && (
          <div>
            <button type="button" className="button button-small history-delete" onClick={() => setDeleting(true)}>
              {t('Delete earlier contents')}
            </button>
          </div>
        )
      )}
    </section>
  );
}

function ContentsHeading() {
  return (
    <WithHint
      about={t('Contents')}
      hint={
        <>
          <p>{t('What was in this tile before. Putting something back is a change of its own, which you can undo here too.')}</p>
          <p>
            {t('Kept for {days} days, at most {n} changes. What is in your database is not part of this.', {
              days: formatNumber(EARLIER_CONTENTS_DAYS),
              n: EARLIER_CONTENTS_PER_TILE,
            })}
          </p>
        </>
      }
    >
      <h3 className="settings-heading" id="widget-history-contents">
        {t('Contents')}
      </h3>
    </WithHint>
  );
}

function DeleteQuestion({ title, sends, onDelete, onCancel }: { title: string; sends: boolean; onDelete: () => void; onCancel: () => void }) {
  return (
    <div className="commit-confirm" role="group" aria-label={t('Delete earlier contents')}>
      <p>{t('Delete all earlier contents of “{title}”? What is in the tile now stays. This cannot be undone.', { title })}</p>
      <div className="commit-confirm-actions">
        <button type="button" className="button button-danger" disabled={sends} onClick={onDelete}>
          {t('Delete earlier contents')}
        </button>
        {/* The question takes the focus that its button had, on the answer that deletes nothing. */}
        <button type="button" className="button" autoFocus onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </div>
  );
}

interface LineProps {
  one: Held;
  now: number;
  /** Several people manage this account: who of them changed it is not told. */
  acting: boolean;
  sending: number | null;
  asking: boolean;
  onPutBack: (yes: boolean) => void;
  onCancel: () => void;
}

function HeldLine({ one, now, acting, sending, asking, onPutBack, onCancel }: LineProps) {
  const { id, at, writer, made } = one;
  const who = writer && !(acting && writer.own && writer.kind === 'person') ? writerWords(writer) : '';
  const what = made?.putBack
    ? t('Back to what was there on {time}', { time: savedAt(Date.parse(made.putBack), now) })
    : made
      ? changeLine(made.changes)
      : id === null
        ? t('What is in it now')
        : t('Earlier contents');
  return (
    <li className="commit" data-current={id === null || undefined} data-contents={id ?? 'now'}>
      <span className="commit-rail" aria-hidden="true" />
      <div className="commit-body">
        <p className="commit-message">{what}</p>
        <p className="commit-meta">
          <time dateTime={at} title={fullTime(at)}>
            {relativeTime(at, now)}
          </time>
          {who && <span>{who}</span>}
        </p>
        {asking && (
          <div className="commit-confirm" role="group" aria-label={t('Put this back')}>
            <p className="commit-data-note">
              <AlertIcon size={13} />
              <span>{t('What was there before has another form than the tile reads now. It may not show it correctly.')}</span>
            </p>
            <div className="commit-confirm-actions">
              <button type="button" className="button" autoFocus disabled={sending !== null} onClick={() => onPutBack(true)}>
                {sending === id && <SpinnerIcon size={13} />}
                {t('Put it back all the same')}
              </button>
              <button type="button" className="button" onClick={onCancel}>
                {t('Cancel')}
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="commit-side">
        {id === null ? (
          <span className="badge">{t('Now#contents')}</span>
        ) : (
          !asking && (
            <button
              type="button"
              className="button button-small commit-restore"
              disabled={sending !== null}
              aria-label={t('Put this back: {time}', { time: fullTime(at) })}
              onClick={() => onPutBack(false)}
            >
              {sending === id && <SpinnerIcon size={13} />}
              {t('Put this back')}
            </button>
          )
        )}
      </div>
    </li>
  );
}
