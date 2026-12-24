// A change of a tile that the assistant proposes, because it read it in a file, a picture, a mail or a
// page: the person sees what it would do, and only their press puts it into the tile. The same card
// stands under the answer and in the notices, and "Look" draws the tile with the new contents.
//
// What a tile's own reader made of a file (file-reading.ts) is proposed in the same way, and what it did not
// know in the file stands before anything else.
//
// What the card says of the change is what the hub found when it compared both contents
// (contents-words.ts), never what the assistant or the file says of it. Names and the source are a
// stranger's text: shown as text, the source in quotation marks. What the facts have no word for is
// said in words too, and then "Look" is the button that stands out.

import { Fragment, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { parseWidgetRef, tokensForAnotherAccount, type ProposedContents, type RunProposed, type Unsure } from '../shared/index.ts';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { quoted, unsureWords } from '../file-reading.ts';
import { proposedThings, proposedWords, toldWhole } from '../contents-words.ts';
import { useThemeTokens } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { shownTitle } from '../tile-names.ts';
import { CheckIcon, CloseIcon, PencilIcon, SpinnerIcon, WarningIcon } from './icons.tsx';
import { PreviewFrame } from './Preview.tsx';

/** A tile's title as the page knows it, for one of the person's or one that is shared with them. */
export function contentsTitle(state: ClientState, tile: string): string {
  return shownTitle(state.board?.widgets[tile]?.manifest) ?? shownTitle(state.shared?.widgets.find((w) => w.ref === tile)?.manifest) ?? parseWidgetRef(tile)?.name ?? tile;
}

const source = (from: string): string => t('from “{source}”', { source: quoted(from) });

const waits = (made: ProposedContents): boolean => made.state === 'open' || made.state === 'changed';

/** "adds 2, changes 1 · from “plan.jpg”". */
export function proposedLine(made: ProposedContents): string {
  return made.state === 'changed' ? t('This tile changed since. Read it again?') : `${proposedWords(made.changes)} · ${source(made.from)}`;
}

/** What became of one that waits no longer. */
function endedWords(made: ProposedContents | null): string {
  switch (made?.state) {
    case 'taken':
      return t('Taken over');
    case 'back':
      return t('Put back');
    case 'no':
      return t('Not taken over');
    case 'again':
      return t('Being read again');
    case 'replaced':
      return t('A newer one took its place');
    default:
      return t('No longer kept');
  }
}

/** What a tile's own reader did not know in a file: before anything else that is said of it. */
export function NotKnown({ unsure }: { unsure: Unsure }) {
  return (
    <p className="routine-proposal-internet" data-testid="not-known">
      <WarningIcon size={13} />
      <span>{unsureWords(unsure)}</span>
    </p>
  );
}

/** What its reader did not know, the names of what would change, by kind, and that there is more than these lines can say. */
export function ProposedThings({ made }: { made: ProposedContents }) {
  if (made.state !== 'open' && made.state !== 'taken') return null;
  const rows = proposedThings(made.changes);
  const more = made.state === 'open' && !toldWhole(made.changes);
  if (rows.length === 0 && !more && !made.unsure) return null;
  return (
    <>
      {made.unsure && <NotKnown unsure={made.unsure} />}
      {rows.length > 0 && (
        <dl className="routine-proposal-what">
          {rows.map(({ kind, label, things }) => (
            <Fragment key={kind}>
              <dt>{label}</dt>
              <dd data-kind={kind}>{things}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {more && <p className="field-hint">{t('It changes something that cannot be told in a line. Look at it first.')}</p>}
    </>
  );
}

/** Refusals that say it stands otherwise than the page showed: the list has just been read again and says how. */
const STANDS_OTHERWISE = new Set(['answered', 'not_kept', 'changed', 'not_found', 'read_only', 'unknown_widget']);

interface AnswersProps {
  made: ProposedContents;
  title: string;
  client: BoardClient;
  /** Opens "Look"; left out in it. */
  onLook?: () => void;
  /** An answer went through. */
  onDone?: (what: 'take' | 'no' | 'again') => void;
}

/** The buttons of one that waits, and "Undo" of one that was taken over. */
export function ProposedAnswers({ made, title, client, onLook, onDone }: AnswersProps) {
  const [busy, setBusy] = useState<'take' | 'no' | 'again' | 'undo' | null>(null);
  const [undoing, setUndoing] = useState<'changed' | 'other' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (what: 'take' | 'no' | 'again' | 'undo', run: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await run();
      if (what !== 'undo') onDone?.(what);
    } catch (failure) {
      const code = failure instanceof HubError ? failure.code : '';
      if (what === 'undo' && code === 'other_version') setUndoing('other');
      else if (what === 'undo' && code === 'changed') setUndoing('changed');
      else if (!STANDS_OTHERWISE.has(code)) setError(errorSentence(failure));
    } finally {
      setBusy(null);
    }
  };
  const button = (what: 'take' | 'no' | 'again' | 'undo', label: string, run: () => Promise<void>, primary = false) => (
    <button type="button" className={primary ? 'button button-small button-primary' : 'button button-small'} aria-label={t('{action}: {title}', { action: label, title })} disabled={busy !== null} onClick={() => void act(what, run)}>
      {busy === what && <SpinnerIcon size={12} />}
      {label}
    </button>
  );
  const whole = toldWhole(made.changes);
  const said =
    undoing === 'changed'
      ? t('Changed again since then, so it can no longer be undone here.')
      : undoing === 'other' && made.state === 'taken'
        ? t('What was there before has another form than the tile reads now. It may not show it correctly.')
        : null;
  return (
    <>
      {(waits(made) || made.undo) && (
        <div className="routine-proposal-actions">
          {made.state === 'open' && button('take', t('Take it over'), () => client.takeProposed(made.id), whole || !onLook)}
          {made.state === 'open' && onLook && (
            <button type="button" className={whole ? 'button button-small' : 'button button-small button-primary'} aria-label={t('{action}: {title}', { action: t('Look#at'), title })} disabled={busy !== null} onClick={onLook}>
              {t('Look#at')}
            </button>
          )}
          {made.state === 'changed' && button('again', t('Read it again'), () => client.readProposedAgain(made), true)}
          {waits(made) && button('no', t('No'), () => client.refuseProposed(made.id))}
          {made.undo && (undoing === 'other' ? button('undo', t('Put it back all the same'), () => client.undoProposed(made.id, true)) : button('undo', t('Undo'), () => client.undoProposed(made.id, false)))}
        </div>
      )}
      {said && <p role="status">{said}</p>}
      {error && (
        <p className="form-error routine-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Under an answer whose run proposed changes of tiles: a card for each. */
export function ProposedChanges({ run, proposed, client, state }: { run: string; proposed: readonly RunProposed[]; client: BoardClient; state: ClientState }) {
  const [look, setLook] = useState<number | null>(null);
  return (
    <div className="chat-proposals" data-run={run} data-testid="proposed-changes">
      {proposed.map((one) => (
        <ProposedCard key={one.id} one={one} client={client} state={state} onLook={() => setLook(one.id)} />
      ))}
      {look !== null && <ProposedLook id={look} client={client} onClose={() => setLook(null)} />}
    </div>
  );
}

function ProposedCard({ one, client, state, onLook }: { one: RunProposed; client: BoardClient; state: ClientState; onLook: () => void }) {
  const known = state.proposed?.proposed.find((made) => made.id === one.id) ?? null;
  // An answer can be here before the list that has its proposal: it is no longer kept only once a list asked for since has none.
  const [asked, setAsked] = useState(false);
  const missing = known === null && !asked;
  useEffect(() => {
    if (!missing) return;
    let here = true;
    void client.loadProposed().then(() => here && setAsked(true));
    return () => {
      here = false;
    };
  }, [missing, client]);
  if (missing) return null;
  const title = <strong>{contentsTitle(state, one.tile)}</strong>;
  const name = contentsTitle(state, one.tile);
  const waiting = known !== null && waits(known);
  return (
    <div
      className="routine-proposal"
      role="group"
      aria-label={t('Proposed change: {title}', { title: name })}
      data-testid="proposed-change"
      data-proposed={one.id}
      data-tile={one.tile}
      data-stands={known?.state ?? 'gone'}
      data-state={waiting ? 'waiting' : known?.state === 'taken' ? 'allowed' : 'declined'}
    >
      <p className="routine-proposal-head">
        {waiting ? <PencilIcon size={13} /> : known?.state === 'taken' ? <CheckIcon size={12} /> : <CloseIcon size={12} />}
        <span role={waiting ? undefined : 'status'}>
          {tx('{title}: {changes}', { title, changes: known && waiting ? proposedLine(known) : known ? `${endedWords(known)} · ${source(known.from)}` : endedWords(null) })}
        </span>
      </p>
      {known && <ProposedThings made={known} />}
      {known && <ProposedAnswers made={known} title={name} client={client} onLook={onLook} />}
    </div>
  );
}

/**
 * "Look": the tile as it would be, drawn in a preview's frame (Preview.tsx), which answers it apart from
 * the board: whatever is pressed in it, nothing is kept and nothing reaches the hub.
 */
export function ProposedLook({ id, client, onClose }: { id: number; client: BoardClient; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [shown, setShown] = useState<{ made: ProposedContents; data: unknown } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    let here = true;
    client.lookAtProposed(id).then(
      ({ proposed, data }) => here && setShown({ made: proposed, data }),
      (failure) => here && (setError(errorSentence(failure)), void client.loadProposed()),
    );
    return () => {
      here = false;
    };
  }, [client, id]);
  const made = state.proposed?.proposed.find((one) => one.id === id) ?? shown?.made ?? null;
  const tile = made?.tile ?? '';
  const ref_ = parseWidgetRef(tile);
  // Somebody else's tile that is not on the board is in the list of what is shared.
  const url = state.board?.widgets[tile]?.url || state.shared?.widgets.find((w) => w.ref === tile)?.url || '';
  const ask = ref_ !== null && url === '';
  useEffect(() => {
    if (ask) void client.loadShared();
  }, [ask, client]);
  const own = useThemeTokens(state.board?.theme);
  const tokens = useMemo(() => (ref_ ? tokensForAnotherAccount(own) : own), [own, ref_ !== null]);
  const title = contentsTitle(state, tile);
  return (
    <dialog
      ref={ref}
      className="dialog proposed-dialog"
      aria-labelledby={titleId}
      data-testid="proposed-look"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id={titleId}>{made ? t('“{title}” with this change', { title }) : t('Look#at')}</h2>
            {made && waits(made) && <p className="dialog-lead">{proposedLine(made)}</p>}
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>
        {made && <ProposedThings made={made} />}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : !shown || url === '' ? (
          <p className="field-hint" role="status">
            <SpinnerIcon size={13} /> {t('Loading…')}
          </p>
        ) : (
          <>
            <p className="field-hint">{t('This is how the tile would look. Nothing you press in it here is kept.')}</p>
            <div className="tile gallery-preview" data-live="">
              <PreviewFrame url={url} name={ref_?.name ?? tile} example={shown.data} title={title} tokens={tokens} tryIn={null} live onEscape={() => ref.current?.close()} />
            </div>
          </>
        )}
        {made && waits(made) && (
          <footer className="dialog-foot">
            <div>
              <ProposedAnswers made={made} title={title} client={client} onDone={() => ref.current?.close()} />
            </div>
          </footer>
        )}
      </div>
    </dialog>
  );
}
