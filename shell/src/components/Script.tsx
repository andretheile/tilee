// A script of the person's own, without an AI (a widget.json of kind "script"): what its tile shows,
// which is the end of what the last run printed; the form it is written and changed in; and the card in
// the gallery that opens the form. The script itself is in the workspace only: the form asks for it when
// it opens and sends it when it is saved (crates/workbench).

import { useEffect, useId, useState } from 'react';
import {
  SCRIPT_CODE_MAX,
  SCRIPT_LANGUAGES,
  SCRIPT_TIMES,
  SCRIPT_TITLE_MAX,
  type BoardResponse,
  type RefreshStatus,
  type ScriptLanguage,
  type ShownScript,
  type TileScript,
} from '../shared/index.ts';
import { useAction } from '../action.ts';
import { canReach, errorSentence, type BoardClient } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { secretNameText } from '../i18n/errors.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { settingsPlace } from '../settings-place.ts';
import { whenWorkspaceBack } from '../tile/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { firstSentence } from './GalleryCards.tsx';
import { CheckIcon, SpinnerIcon } from './icons.tsx';
import { LoadingRows } from './Skeleton.tsx';
import { useWaking, waitingWord } from './Waking.tsx';

/** What the last run printed, and under it why it failed. It is text, whatever is in it. */
export function ScriptBody({ status }: { status: RefreshStatus | undefined }) {
  const failure = status?.ok === false ? saidText(status.message.trim(), status.messageSaid) : '';
  const output = status?.output ?? '';
  const quiet = !status || status.ok === null ? t('It has not run yet. What it prints shows here.') : output === '' && failure === '' ? t('It ran and printed nothing.') : null;
  return (
    // Focusable, so that the keyboard scrolls a long output.
    <div className="script-body" tabIndex={0} role="group" aria-label={t('What the script printed')} data-testid="script-output">
      {quiet ? <p className="script-quiet">{quiet}</p> : output && <pre>{output}</pre>}
      {failure && <pre data-failed="">{failure}</pre>}
    </div>
  );
}

const languageName = (language: ScriptLanguage): string => ({ python: 'Python', javascript: 'JavaScript', shell: t('Shell (bash)') })[language]; // i18n-ignore

/** What an empty field of the script shows, one for each language. */
const EXAMPLES: Record<ScriptLanguage, string> = {
  // i18n-ignore
  python: 'import shutil\n\nfree = shutil.disk_usage("/").free\nprint(f"{free / 1e9:.1f} GB free")',
  // i18n-ignore
  javascript: 'const res = await fetch("https://example.org");\nconsole.log(res.ok ? "It is up." : `It answers ${res.status}.`);',
  // i18n-ignore
  shell: 'date\nuptime',
};

/** "1h" as words. */
function everyText(every: string): string {
  const [, count = '', unit] = /^(\d+)([mhd])$/.exec(every) ?? [];
  if (unit === 'm') return t('Every {minutes} minutes', { minutes: count });
  if (unit === 'h') return count === '1' ? t('Every hour') : t('Every {hours} hours', { hours: count });
  return count === '1' ? t('Every day') : t('Every {days} days', { days: count });
}

const NEW: TileScript = { title: '', language: 'python', code: '', every: '1h', whileAsleep: false, secrets: [] };

/** The names in what the person typed, each once. */
const namesIn = (text: string): string[] => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];

/** The form of a script: a new one, or with `widget` the one of that tile. */
export function ScriptDialog({ client, widget, title, onClose, onAdded }: { client: BoardClient; widget?: string; title?: string; onClose: () => void; onAdded?: (widget: string) => void }) {
  const titleId = useId();
  const [shown, setShown] = useState<ShownScript | null>(null);
  const [unread, setUnread] = useState<unknown>(null);
  /** Something was written that closing would lose. */
  const [written, setWritten] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // A press beside the window or Escape never throws away what somebody wrote.
  const leave = () => (written && !leaving ? setLeaving(true) : onClose());
  const modal = useModal(leave);

  useEffect(() => {
    if (widget === undefined) return;
    let wanted = true;
    const read = () =>
      client.readScript(widget).then(
        (script) => {
          if (!wanted) return;
          wanted = false;
          setShown(script);
          setUnread(null);
        },
        (failure: unknown) => wanted && setUnread(failure),
      );
    void read();
    // Opened in a moment in which the workspace was not reached: read once it is back.
    const stop = whenWorkspaceBack(widget, (there) => {
      if (there && wanted) void read();
    });
    return () => {
      wanted = false;
      stop?.();
    };
  }, [client, widget]);

  const save = async (script: TileScript) => {
    if (widget !== undefined && shown) await client.changeScript(widget, script, shown.base);
    else onAdded?.(await client.addScript(script));
    onClose();
  };

  return (
    <dialog {...modal} className="dialog script-dialog" aria-labelledby={titleId} data-testid="script-dialog">
      <div className="dialog-body">
        <Head
          id={titleId}
          title={widget === undefined ? t('A script of your own') : t('Script of “{title}”', { title: title ?? widget })}
          lead={t('Its tile shows what it prints.')}
          onClose={leave}
        />
        {leaving && (
          <div className="dialog-notice script-leaving" role="alert">
            <p>{t('What you wrote is not saved.')}</p>
            <button type="button" className="button button-small" onClick={() => setLeaving(false)}>
              {t('Go on writing')}
            </button>
            <button type="button" className="button button-small button-danger" onClick={onClose}>
              {t('Discard')}
            </button>
          </div>
        )}
        {unread !== null ? (
          <p className="form-error" role="alert">
            {errorSentence(unread)}
          </p>
        ) : widget !== undefined && !shown ? (
          <LoadingRows />
        ) : (
          <ScriptForm client={client} script={shown?.script ?? NEW} adds={widget === undefined} onWritten={() => setWritten(true)} onSave={save} />
        )}
      </div>
    </dialog>
  );
}

function ScriptForm({ client, script, adds, onWritten, onSave }: { client: BoardClient; script: TileScript; adds: boolean; onWritten: () => void; onSave: (script: TileScript) => Promise<void> }) {
  const [draft, setDraft] = useState(script);
  const [secrets, setSecrets] = useState(script.secrets.join(' '));
  const [secretFault, setSecretFault] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const waking = useWaking(client);
  const hintId = useId();
  const set = (change: Partial<TileScript>) => {
    setDraft((now) => ({ ...now, ...change }));
    onWritten();
  };
  const submit = () => {
    const names = namesIn(secrets);
    const wrong = names.find((name) => secretNameText(name) !== null);
    setSecretFault(wrong ?? null);
    if (wrong === undefined) void run(() => onSave({ ...draft, secrets: names }));
  };
  const times: readonly string[] = (SCRIPT_TIMES as readonly string[]).includes(script.every) ? SCRIPT_TIMES : [script.every, ...SCRIPT_TIMES];
  return (
    <form
      className="script-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label className="field">
        <span className="field-label">{t('Title')}</span>
        <input className="input" name="title" required maxLength={SCRIPT_TITLE_MAX} value={draft.title} autoFocus={adds} onChange={(event) => set({ title: event.target.value })} />
      </label>
      <div className="script-choices">
        <label className="field">
          <span className="field-label">{t('Written in')}</span>
          <select className="input" name="language" value={draft.language} onChange={(event) => set({ language: event.target.value as ScriptLanguage })}>
            {SCRIPT_LANGUAGES.map((language) => (
              <option key={language} value={language}>
                {languageName(language)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t('Runs')}</span>
          <select className="input" name="every" value={draft.every} onChange={(event) => set({ every: event.target.value })}>
            {times.map((every) => (
              <option key={every} value={every}>
                {everyText(every)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span className="field-label">{t('Script')}</span>
        <textarea
          className="input script-code"
          name="code"
          dir="ltr"
          rows={12}
          required
          maxLength={SCRIPT_CODE_MAX}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          placeholder={EXAMPLES[draft.language]}
          value={draft.code}
          onChange={(event) => set({ code: event.target.value })}
        />
        <span className="field-hint">{t('One run takes a minute at most. The tile shows the end of what it prints.')}</span>
      </label>
      <label className="share-option routine-quiet-option">
        <input type="checkbox" name="whileAsleep" checked={draft.whileAsleep} onChange={(event) => set({ whileAsleep: event.target.checked })} />
        <span className="share-option-text">
          <span className="share-option-name">{t('Also while nobody looks at the board')}</span>
          <span className="share-option-meta">{t('Otherwise it rests while your AI sleeps, and runs when you open the board. A sleeping AI wakes for it only as often as this server allows.')}</span>
        </span>
      </label>
      <label className="field">
        <span className="field-label">{t('Keys it gets')}</span>
        <input
          className="input script-secrets"
          name="secrets"
          dir="ltr"
          spellCheck={false}
          autoCapitalize="characters"
          autoComplete="off"
          placeholder="WEATHER_API_KEY" // i18n-ignore
          value={secrets}
          aria-describedby={hintId}
          aria-invalid={secretFault !== null}
          onChange={(event) => {
            setSecrets(event.target.value);
            setSecretFault(null);
            onWritten();
          }}
        />
        <span className="field-hint" id={hintId}>
          {t('Only their names, with a space between them. The script reads each from its environment; you enter the values in {place}.', { place: settingsPlace('secrets') })}
        </span>
      </label>
      {(secretFault ?? error) && (
        <p className="form-error" role="alert">
          {secretFault === null ? error : `${secretFault}: ${secretNameText(secretFault)}`}
        </p>
      )}
      <div className="dialog-foot">
        <button type="submit" className="button button-primary" disabled={busy !== null}>
          {busy !== null && <SpinnerIcon size={12} />} {busy !== null && waking ? waitingWord() : adds ? t('Add to my board') : t('Save')}
        </button>
      </div>
    </form>
  );
}

const cardTitle = () => t('A script of your own');
const cardText = () => t('Write a few lines in Python, JavaScript or for the shell. They run as often as you say, without an AI, and the tile shows what they print. Only you see it.');

/** Whether the search's words fit the card. */
export function scriptFits(query: string): boolean {
  const words = `${cardTitle()} ${cardText()}`.toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every((word) => words.includes(word));
}

/** The card in the gallery, for a board with a workspace. A board has as many scripts as the person likes. */
export function ScriptCard({ board, client }: { board: BoardResponse; client: BoardClient }) {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const reachable = canReach(board.workspace);
  return (
    <article className="gallery-card" aria-labelledby={titleId} data-testid="script-card">
      <div className="gallery-card-head">
        <h3 id={titleId} className="gallery-card-title">
          {cardTitle()}
        </h3>
      </div>
      <p className="gallery-card-desc">{firstSentence(cardText())}</p>
      <div className="tile gallery-preview">
        <div className="preview script-example" aria-hidden="true">
          <pre>{t('Backup: done, 03:12\nDisk: 61 % used\nWebsite: up for 41 days')}</pre>
        </div>
      </div>
      <div className="gallery-actions">
        <button type="button" className="button" aria-describedby={titleId} disabled={!reachable} title={reachable ? undefined : t('Your AI is offline')} onClick={() => setOpen(true)}>
          {t('Write a script')}
        </button>
        {added !== null && (
          <p className="gallery-added" role="status">
            <CheckIcon size={13} />
            <span>{t('Added.')}</span>
            <a
              className="button button-small"
              href="/"
              onClick={(event) => {
                linkTo('/')(event);
                if (event.defaultPrevented) client.showTile(added);
              }}
            >
              {t('Open my board')}
            </a>
          </p>
        )}
      </div>
      {open && <ScriptDialog client={client} onClose={() => setOpen(false)} onAdded={setAdded} />}
    </article>
  );
}
