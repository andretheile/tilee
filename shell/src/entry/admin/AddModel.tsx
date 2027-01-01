// Settings, "Server AI": how an administrator adds a model. A computer, mostly one at home, is connected with one line for its
// terminal; a paid model is picked from the provider's list, with a key and a limit.

import { useEffect, useId, useState, type ReactNode } from 'react';
import { useAction } from '../../parts/action.ts';
import { CopyField } from '../../parts/CopyField.tsx';
import { PlugIcon, SpinnerIcon } from '../../parts/icons.tsx';
import { Segmented } from '../../parts/Segmented.tsx';
import { useUnsaved } from '../../parts/settings-foot.tsx';
import { LoadingRows } from '../../parts/Skeleton.tsx';
import { Step } from '../../parts/Steps.tsx';
import { fold, searchWords } from '../../rules/fold.ts';
import { formatDate, t, tx } from '../../i18n/index.ts';
import { ask, kept, type ModelComputerCode, type PaidModel, type ServerModels } from '../../server/index.ts';
import { SOURCE_REPOSITORY_URL } from '../../shared/index.ts';
import { money } from '../../words/model-names.ts';
import { version } from '../../../../package.json';

const models = kept('GET /api/admin/models');

interface Props {
  all: ServerModels;
  onAdded: (id: number) => void;
  onClose: () => void;
}

export function AddModel({ all, onAdded, onClose }: Props) {
  const [isPaid, setPaid] = useState(false);
  const id = useId();
  return (
    <section className="settings-section model-new" aria-labelledby={id} data-testid="add-model">
      <h3 className="settings-heading" id={id}>
        {t('Add a model')}
      </h3>
      <Segmented
        label={t('Add a model')}
        value={isPaid}
        choices={[
          { value: false, label: t('On a computer') },
          { value: true, label: t('Paid, with a key') },
        ]}
        onChoose={setPaid}
      />
      {isPaid ? <Paid all={all} onAdded={onAdded} onClose={onClose} /> : <OnComputer all={all} onAdded={onAdded} onClose={onClose} />}
    </section>
  );
}

/** One that was not there before. */
const addedTo = (before: ServerModels, now: ServerModels): number | undefined => now.models.find(({ id }) => !before.models.some((model) => model.id === id))?.id;

type System = 'windows' | 'other';

/** The program of `crates/ai` as it was released with this version of Tilee, for each system. */
const PROGRAM = `${SOURCE_REPOSITORY_URL}/releases/download/v${version}/tilee-ai`;

/** Fetches the program into the person's own folder and starts it with the code. What a terminal fetches starts without a warning. */
const LINE: Record<System, (code: string) => string> = {
  // One that both of Windows' terminals understand.
  windows: (code) => `cmd /c "cd /d %USERPROFILE% && curl -fLo tilee-ai.exe ${PROGRAM}-Windows-x86_64.exe && .\\tilee-ai.exe ${code}"`,
  other: (code) => `cd && curl -fLo tilee-ai ${PROGRAM}-$(uname -s)-$(uname -m) && chmod +x tilee-ai && ./tilee-ai ${code}`,
};

function OnComputer({ all, onAdded, onClose }: Props) {
  /** The code that was made here, and the models that there were then. */
  const [made, setMade] = useState<{ code: ModelComputerCode; before: ServerModels } | null>(null);
  /** The computer has a program with a model already, and is to use that. */
  const [hasOne, setHasOne] = useState(false);
  const { busy, error, run } = useAction();
  // Another one is there now: somebody followed the steps, and the code holds no longer.
  const added = made ? addedTo(made.before, all) : undefined;
  useEffect(() => {
    if (added !== undefined) onAdded(added);
  }, [added, onAdded]);
  return (
    <>
      <div className="field">
        <span className="field-label" aria-hidden="true">
          {t('Its model')}
        </span>
        <Segmented
          label={t('Its model')}
          value={hasOne}
          choices={[
            { value: false, label: t('Tilee picks one') },
            { value: true, label: t('It has one already') },
          ]}
          onChoose={setHasOne}
        />
      </div>
      {made ? (
        <Steps code={made.code} hasOne={hasOne} />
      ) : (
        <p className="field-hint">
          {hasOne
            ? t('For a computer that already runs Ollama, LM Studio, vLLM or llama.cpp. You don’t have to open anything in your network. Anyone who uses that computer can read what people write to its AI.')
            : t('For a Windows or Linux computer whose graphics card has 8 GB or more, or a Mac with an M chip and 16 GB. You don’t have to open anything in your network. Anyone who uses that computer can read what people write to its AI.')}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="model-new-does">
        {!made && (
          <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => void run(async () => setMade({ code: await ask('POST /api/admin/models/computer'), before: all }))}>
            {busy !== null ? <SpinnerIcon size={14} /> : <PlugIcon size={14} />} {t('Connect a computer')}
          </button>
        )}
        <button type="button" className="button" onClick={onClose}>
          {made ? t('Hide the steps') : t('Cancel')}
        </button>
      </div>
    </>
  );
}

/** The three steps on that computer. */
function Steps({ code: { code, until }, hasOne }: { code: ModelComputerCode; hasOne: boolean }) {
  const [system, setSystem] = useState<System>(() => (/Mac OS X|X11|Wayland/.test(navigator.userAgent) && !/iPhone|iPad|Android/.test(navigator.userAgent) ? 'other' : 'windows'));
  return (
    <div className="settings-section" data-testid="model-computer-steps">
      <span className="field-label" aria-hidden="true">
        {t('What the computer runs')}
      </span>
      <Segmented
        label={t('What the computer runs')}
        value={system}
        choices={[
          { value: 'windows', label: 'Windows' }, // i18n-ignore: a name
          { value: 'other', label: t('Mac or Linux') },
        ]}
        onChoose={setSystem}
      />
      <ol className="first-steps-list steps-to-follow">
        <Step n={1} state="open" next={false} level={4} title={t('Open a terminal on that computer')}>
          <p>
            {system === 'windows'
              ? t('Press the Windows key, type “Terminal” and press Enter.')
              : t('On a Mac, press Command and the space bar, type “Terminal” and press Enter.')}
          </p>
        </Step>
        <Step n={2} state="open" next={false} level={4} title={t('Paste this line and press Enter')}>
          <CopyField value={LINE[system](hasOne ? `${code} --mine` : code)} label={t('The line for that computer')} says={t('Copy line')} />
          <p>{t('It works once, until {time}. Keep it to yourself. Anyone who has it can connect their own computer in its place.', { time: formatDate(until, { timeStyle: 'short' }) })}</p>
        </Step>
        <Step n={3} state="open" next={false} level={4} title={t('Let it work')}>
          <p>
            {hasOne
              ? t('It finds the models you have in Ollama, LM Studio, vLLM or llama.cpp there, asks you which one to use, and connects. The AI is available while the program runs and the computer is awake.')
              : t('It picks a model that fits, downloads it (3 to 16 GB) and connects. You can watch the progress here. The AI is available while the program runs and the computer is awake.')}
          </p>
        </Step>
      </ol>
    </div>
  );
}

const MOST = 1000;
const USUAL_LIMIT = '5';

/** Whole dollars as they were typed; null for what is no limit. */
export function limitOf(text: string): number | null {
  const dollars = Number(text);
  return Number.isInteger(dollars) && dollars >= 1 && dollars <= MOST ? dollars : null;
}

interface LimitFieldProps {
  text: string;
  onChange: (text: string) => void;
  note?: string | null;
  /** The button that saves it, where it has one of its own. */
  children?: ReactNode;
}

/** What each person can spend a month. */
export function LimitField({ text, onChange, note, children }: LimitFieldProps) {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {t('Limit for each person a month')}
      </label>
      <span className="model-limit">
        <span aria-hidden="true">{'$'}</span>
        <input
          id={id}
          className="input"
          type="number"
          inputMode="numeric"
          min={1}
          max={MOST}
          step={1}
          value={text}
          aria-invalid={limitOf(text) === null || undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        {children}
        <span className="field-hint" role="status">
          {limitOf(text) === null ? t('Whole dollars, from {least} to {most}.', { least: 1, most: MOST }) : note}
        </span>
      </span>
    </div>
  );
}

export function KeyField({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  return (
    <div className="field">
      <label className="field">
        <span className="field-label">{t('Key from OpenRouter')}</span>
        <input className="input" type="password" autoComplete="off" spellCheck={false} maxLength={400} value={value} onChange={(event) => onChange(event.target.value)} />
      </label>
      <span className="field-hint">
        {tx('You make one at {site}. The server keeps it encrypted, and nobody can see it here again.', {
          site: (
            <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer">
              {/* i18n-ignore: an address */}
              openrouter.ai
            </a>
          ),
        })}
      </span>
    </div>
  );
}

/** How many models stand below the field for the search. */
const SHOWN = 5;

function found(all: readonly PaidModel[], query: string): PaidModel[] {
  const words = searchWords(query);
  return all.filter(({ model, title, maker }) => words.every((word) => fold(`${maker} ${title} ${model}`).includes(word)));
}

function Paid({ all, onAdded, onClose }: Props) {
  const [offers, setOffers] = useState<readonly PaidModel[] | null>(null);
  const [key, setKey] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [limit, setLimit] = useState(USUAL_LIMIT);
  const looks = useAction();
  const adds = useAction();
  useUnsaved(adds.busy === null && (key !== '' || picked !== null || limit !== USUAL_LIMIT));
  const load = () => looks.run(async () => setOffers(await ask('GET /api/admin/models/paid')));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it is opened
  }, []);
  const dollars = limitOf(limit);
  const add = async (model: string, dollars: number) => {
    const now = await ask('POST /api/admin/models/paid', { body: { model, dollars, key: all.hasKey ? undefined : key.trim() } });
    models.put(now);
    const added = addedTo(all, now);
    if (added === undefined) onClose();
    else onAdded(added);
  };
  if (looks.error) {
    return (
      <>
        <p className="form-error" role="alert">
          {looks.error}
        </p>
        <div className="model-new-does">
          <button type="button" className="button" onClick={() => void load()}>
            {t('Try again')}
          </button>
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
        </div>
      </>
    );
  }
  if (!offers) return <LoadingRows />;
  return (
    <form
      className="model-new"
      onSubmit={(event) => {
        event.preventDefault();
        if (picked !== null && dollars !== null) void adds.run(() => add(picked, dollars));
      }}
    >
      {!all.hasKey && <KeyField value={key} onChange={setKey} />}
      <PickModel offers={offers} picked={picked} onPick={setPicked} />
      <LimitField text={limit} onChange={setLimit} />
      <p className="field-hint">{t('You pay for everyone who uses it. When someone reaches the limit, it stops for them until the next month.')}</p>
      {adds.error && (
        <p className="form-error" role="alert">
          {adds.error}
        </p>
      )}
      <div className="model-new-does">
        <button type="submit" className="button button-primary" disabled={adds.busy !== null || picked === null || dollars === null || (!all.hasKey && !key.trim())}>
          {adds.busy !== null && <SpinnerIcon size={14} />}
          {t('Add')}
        </button>
        <button type="button" className="button" onClick={onClose}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}

function PickModel({ offers, picked, onPick }: { offers: readonly PaidModel[]; picked: string | null; onPick: (model: string) => void }) {
  const [query, setQuery] = useState('');
  const id = useId();
  const all = found(offers, query);
  const shown = all.slice(0, SHOWN);
  // What was picked stays in sight, whatever is typed after it.
  const chosen = offers.find(({ model }) => model === picked);
  const listed = chosen && !shown.includes(chosen) ? [chosen, ...shown.slice(0, SHOWN - 1)] : shown;
  return (
    <div className="field">
      <span className="settings-heading">
        <label htmlFor={id}>{t('Model')}</label>
        <span className="field-hint">{t('Price for about 700,000 words')}</span>
      </span>
      <input id={id} className="input" type="search" autoComplete="off" spellCheck={false} placeholder={t('Search {n} models', { n: offers.length })} value={query} onChange={(event) => setQuery(event.target.value)} />
      {listed.length === 0 ? (
        <p className="field-hint">{t('No model matches.')}</p>
      ) : (
        <div className="choices" role="radiogroup" aria-label={t('Model')}>
          {listed.map(({ model, title, maker, reads, writes }) => (
            <label key={model} className="choice" data-on={model === picked ? '' : undefined}>
              <input type="radio" name={id} checked={model === picked} onChange={() => onPick(model)} />
              <span className="choice-text">
                <span className="choice-name">{title}</span>
                <span className="choice-note">{t('{maker}. {reads} read, {writes} written.', { maker, reads: money(reads), writes: money(writes) })}</span>
              </span>
              <span className="choice-radio" aria-hidden="true" />
            </label>
          ))}
        </div>
      )}
      {query.trim() !== '' && all.length > SHOWN && <p className="field-hint">{t('{n} more matches. Type more of the name to see it.|{n} more match. Type more of the name to see them.', { n: all.length - SHOWN })}</p>}
    </div>
  );
}
