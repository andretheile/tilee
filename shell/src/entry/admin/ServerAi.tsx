// Settings, "Server AI", for administrators: the AI models of this server, on which computer each runs or that it is a paid
// one, how it stands, and who may use it. What is chosen here holds at once, and what is typed with its button. A model is
// added in AddModel.tsx.

import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useAction } from '../../parts/action.ts';
import { AskFirst } from '../../parts/AskFirst.tsx';
import { SpinnerIcon, TrashIcon } from '../../parts/icons.tsx';
import { initials } from '../../parts/people.ts';
import { Segmented } from '../../parts/Segmented.tsx';
import { useUnsaved } from '../../parts/settings-foot.tsx';
import { LoadingRows } from '../../parts/Skeleton.tsx';
import { formatDate, formatNumber, t } from '../../i18n/index.ts';
import { ask, errorSentence, kept, useLoaded, type AdminAccount, type ServerModel, type ServerModelChange, type ServerModelPerson, type Trouble } from '../../server/index.ts';
import { MODEL_TITLE_MAX, modelTitle, money } from '../../words/model-names.ts';
import { AddModel, KeyField, LimitField, limitOf } from './AddModel.tsx';

const models = kept('GET /api/admin/models');
const accounts = kept('GET /api/admin/accounts');

type Computer = Extract<ServerModel['on'], { is: 'computer' }>;

export function ServerAiSettings() {
  const { value: all, error } = useLoaded(models);
  const [isAdding, setAdding] = useState(false);
  /** One that was just added is open: next is who may use it. */
  const [added, setAdded] = useState<number | null>(null);
  if (!all) return error ? <p className="share-hint settings-body">{errorSentence(error)}</p> : <LoadingRows />;
  return (
    <div className="settings-body" data-testid="server-ai">
      {all.models.length > 0 && (
        <ul className="inv-list" aria-label={t('Models')}>
          {all.models.map((model) => (
            <ModelRow key={model.id} model={model} isNew={model.id === added} />
          ))}
        </ul>
      )}
      {isAdding ? (
        <AddModel
          all={all}
          onAdded={(id) => {
            setAdding(false);
            setAdded(id);
          }}
          onClose={() => setAdding(false)}
        />
      ) : (
        <section className="settings-section">
          {all.models.length === 0 && <p className="field-hint">{t('This server has no AI of its own yet. With one, the people you choose need no subscription for the chat.')}</p>}
          <button type="button" className="button button-primary" onClick={() => setAdding(true)}>
            {t('Add a model')}
          </button>
        </section>
      )}
      {all.hasKey && <OtherKey />}
    </div>
  );
}

function trouble(why: Trouble): string {
  switch (why) {
    case 'fetch':
      return t('It cannot fetch the model at the moment and tries again in a few minutes. Is it online?');
    case 'disk':
      return t('It has no room for the model on its disk. Make some, and start the program there again.');
    case 'start':
      return t('The model does not start there. The window of the program on that computer says more.');
  }
}

/** What a computer does that does not answer now, in a sentence. `isKnown`: it has answered before. */
function doing({ there, does }: Computer, isKnown: boolean): string | null {
  if (!there && (does || isKnown)) return t('It is switched off, asleep or not connected. The AI is there again as soon as it is.');
  switch (does?.is) {
    case undefined:
      return t('It has connected and gets ready. When this takes longer than a few minutes, the window of the program there says why.');
    case 'fetching':
      return t('It fetches the model {model}: {percent} %.', { model: modelTitle(does.model), percent: formatNumber(does.percent) });
    case 'starting':
      return t('It loads the model {model}.', { model: modelTitle(does.model) });
    case 'serving':
      return null;
    case 'failing':
      return trouble(does.why);
  }
}

/** How a model stands, only where it does not answer. */
function Stands({ on, isKnown }: { on: ServerModel['on']; isKnown: boolean }) {
  if (on.is !== 'computer' || doing(on, isKnown) === null) return null;
  const isAway = on.does?.is === 'failing' || (!on.there && (on.does !== undefined || isKnown));
  return (
    <span className="inv-chip model-stands" data-tone={isAway ? 'bad' : 'busy'}>
      {isAway ? t('Away#computer') : t('Getting ready')}
    </span>
  );
}

function where(on: ServerModel['on']): string {
  if (on.is === 'server') return t('Set up with this server');
  return on.is === 'computer' ? t('On {name}', { name: on.name }) : t('Paid, through OpenRouter');
}

/** Who gets to read what people write to it. */
function whoReads(on: ServerModel['on']): string {
  switch (on.is) {
    case 'server':
      return t('It was set up with the server itself, and is changed there.');
    case 'computer':
      return t('Whoever has this computer can read what people write to its AI.');
    case 'provider':
      return t('What people write goes to OpenRouter and to {maker}. OpenRouter allows adults only.', { maker: on.maker });
  }
}

function ModelRow({ model: { id: number, model, title: given, on, forChosen, people }, isNew }: { model: ServerModel; isNew: boolean }) {
  const id = String(number);
  const { busy, error, run } = useAction();
  const own = model && modelTitle(model);
  const title = given ?? own ?? (on.is === 'computer' ? on.name : '');
  const does = on.is === 'computer' ? doing(on, model !== undefined) : null;
  const change = (body: ServerModelChange, key: string) => run(async () => models.put(await ask('PUT /api/admin/models/{id}', { id, body })), key);
  return (
    <li className="inv account-row" data-model={model ?? ''}>
      <div className="inv-text">
        <details className="fold fold-plain account-details" open={isNew || undefined}>
          <summary>
            <span className="inv-name">
              <span className="inv-person">{title}</span>
            </span>
            <span className="inv-sub">
              {given && own && <span>{own}</span>}
              {(model ?? given) && <span>{where(on)}</span>}
              <span>{!forChosen ? t('Everyone here') : people.length === 0 ? t('Nobody yet') : t('{n} person|{n} people', { n: people.length })}</span>
              {on.is === 'provider' && <span>{t('{money} in {month}', { money: money(on.spent), month: formatDate(new Date(), { month: 'long', timeZone: 'UTC' }) })}</span>}
            </span>
          </summary>
          <div className="fold-body">
            {does !== null && (
              <p className="field-hint" role="status">
                {does}
              </p>
            )}
            <Name given={given} own={own} busy={busy} onSave={(title) => change({ title }, 'name')} />
            <Segmented
              label={t('Who may use {model}', { model: title })}
              value={forChosen}
              choices={[
                { value: false, label: t('Everyone here') },
                { value: true, label: t('People you choose') },
              ]}
              onChoose={(next) => void change({ forChosen: next }, 'who')}
            />
            {forChosen && (
              <>
                {people.length > 0 && (
                  <ul className="model-people" aria-label={t('Who may use {model}', { model: title })}>
                    {people.map((person) => (
                      <PersonRow
                        key={person.handle}
                        person={person}
                        dollars={on.is === 'provider' ? on.dollars : null}
                        busy={busy !== null}
                        onRemove={() => void run(async () => models.put(await ask('DELETE /api/admin/models/{id}/people/{handle}', { id, handle: person.handle })), person.handle)}
                      />
                    ))}
                  </ul>
                )}
                <AddPerson without={people} onAdd={async (handle) => models.put(await ask('PUT /api/admin/models/{id}/people/{handle}', { id, handle }))} />
              </>
            )}
            {on.is === 'provider' && <Limit dollars={on.dollars} busy={busy} onSave={(dollars) => change({ dollars }, 'limit')} />}
            <p className="field-hint">{whoReads(on)}</p>
            {on.is !== 'server' && (
              <Removal what={on.is === 'computer' ? t('Disconnect') : t('Remove this model')} busy={busy === 'remove'} onRemove={() => void run(async () => models.put(await ask('DELETE /api/admin/models/{id}', { id })), 'remove')}>
                {on.is === 'computer'
                  ? t('Whoever uses this model has to choose another one from now on. A new line connects the computer again.')
                  : t('Whoever uses this model has to choose another one from now on.')}
              </Removal>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
          </div>
        </details>
      </div>
      <Stands on={on} isKnown={model !== undefined} />
    </li>
  );
}

function PersonRow({ person: { handle, name, spent }, dollars, busy, onRemove }: { person: ServerModelPerson; dollars: number | null; busy: boolean; onRemove: () => void }) {
  return (
    <li>
      <span className="avatar" aria-hidden="true">
        {initials(name)}
      </span>
      <span className="model-person">
        <span className="inv-name">
          <span className="inv-person">{name}</span>
          <span className="inv-handle">@{handle}</span>
        </span>
        {dollars !== null && <span className="inv-sub">{t('{spent} of {limit}', { spent: money(spent ?? 0), limit: money(dollars) })}</span>}
      </span>
      <button type="button" className="button button-small" disabled={busy} aria-label={t('Remove {name}', { name })} onClick={onRemove}>
        {t('Remove')}
      </button>
    </li>
  );
}

/** Whom an administrator means: a handle, with or without its sign, or a name that only one account has. */
function meant(text: string, all: readonly AdminAccount[]): string {
  const typed = text.trim().toLowerCase();
  const handle = typed.replace(/^@/, '');
  const known = all.find((account) => account.handle === handle);
  if (known) return known.handle;
  const named = all.filter(({ name }) => name.trim().toLowerCase() === typed);
  if (named.length > 1) throw new Error(t('More than one person here has that name. Type the handle, which starts with @.'));
  if (!named[0]) throw new Error(t('Nobody here has that name or handle.'));
  return named[0].handle;
}

function AddPerson({ without, onAdd }: { without: readonly ServerModelPerson[]; onAdd: (handle: string) => Promise<void> }) {
  const all = useLoaded(accounts).value?.accounts ?? [];
  const [text, setText] = useState('');
  const { busy, error, clear, run } = useAction((failure) => (failure instanceof Error && !('code' in failure) ? failure.message : errorSentence(failure)));
  const id = useId();
  useUnsaved(busy === null && text.trim() !== '');
  const add = async () => {
    await onAdd(meant(text, all));
    setText('');
  };
  return (
    <>
      <form
        className="inline-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) void run(add);
        }}
      >
        <input
          className="input"
          list={id}
          aria-label={t('Name or handle')}
          placeholder={t('Name or handle')}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            clear();
          }}
        />
        <datalist id={id}>
          {all
            .filter(({ handle }) => !without.some((person) => person.handle === handle))
            .map(({ handle, name }) => (
              <option key={handle} value={`@${handle}`}>
                {name}
              </option>
            ))}
        </datalist>
        <button type="submit" className="button" disabled={busy !== null || !text.trim()}>
          {busy !== null && <SpinnerIcon size={13} />}
          {t('Add')}
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

interface TypedProps<T> {
  /** What is being saved at this model. */
  busy: string | null;
  onSave: (next: T) => Promise<boolean>;
}

function SaveTyped({ isSaving, disabled }: { isSaving: boolean; disabled: boolean }) {
  return (
    <button type="submit" className="button" disabled={disabled}>
      {isSaving && <SpinnerIcon size={13} />}
      {t('Save')}
    </button>
  );
}

/** What people here read in place of the model's own name. */
function Name({ given = '', own, busy, onSave }: TypedProps<string> & { given: string | undefined; own: string | undefined }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [isSaved, setSaved] = useState(false);
  const id = useId();
  const changed = typed !== null && typed.trim() !== given;
  useUnsaved(busy !== 'name' && changed);
  return (
    <form
      className="field"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed || busy !== null) return;
        void onSave(typed).then((done) => {
          if (!done) return;
          setTyped(null);
          setSaved(true);
        });
      }}
    >
      <label className="field-label" htmlFor={id}>
        {t('Name')}
      </label>
      <span className="inline-form">
        <input
          id={id}
          className="input"
          aria-describedby={`${id}-hint`}
          autoComplete="off"
          maxLength={MODEL_TITLE_MAX}
          placeholder={own}
          value={typed ?? given}
          onChange={(event) => {
            setTyped(event.target.value);
            setSaved(false);
          }}
        />
        <SaveTyped isSaving={busy === 'name'} disabled={!changed || busy !== null} />
      </span>
      <span id={`${id}-hint`} className="field-hint" role="status">
        {isSaved ? t('Saved.') : t("Everyone here sees this name instead of the model's own. Leave it empty to show that one again.")}
      </span>
    </form>
  );
}

/** The limit of a paid one. */
function Limit({ dollars, busy, onSave }: TypedProps<number> & { dollars: number }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [isSaved, setSaved] = useState(false);
  const text = typed ?? String(dollars);
  const next = limitOf(text);
  const changed = next !== dollars;
  useUnsaved(busy !== 'limit' && changed);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (next === null || !changed || busy !== null) return;
        void onSave(next).then((done) => {
          if (!done) return;
          setTyped(null);
          setSaved(true);
        });
      }}
    >
      <LimitField
        text={text}
        onChange={(now) => {
          setTyped(now);
          setSaved(false);
        }}
        note={isSaved ? t('Saved.') : null}
      >
        <SaveTyped isSaving={busy === 'limit'} disabled={next === null || !changed || busy !== null} />
      </LimitField>
    </form>
  );
}

/** Asks first, in a row under its button. */
function Removal({ what, busy, onRemove, children }: { what: string; busy: boolean; onRemove: () => void; children: ReactNode }) {
  const [isAsking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="button button-small button-danger model-removes" disabled={busy} aria-expanded={isAsking} onClick={() => setAsking(true)}>
        {busy ? <SpinnerIcon size={11} /> : <TrashIcon size={12} />} {what}
      </button>
      {isAsking && (
        <AskFirst
          about={what}
          yes={what}
          busy={busy}
          onYes={() => {
            setAsking(false);
            onRemove();
          }}
          onNo={() => setAsking(false)}
        >
          {children}
        </AskFirst>
      )}
    </>
  );
}

/** Another key for all paid models, where the first one was deleted at OpenRouter or somebody else pays from now on. */
function OtherKey() {
  const [key, setKey] = useState('');
  const [isSaved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useUnsaved(busy === null && key !== '');
  const save = async (event: FormEvent) => {
    event.preventDefault();
    await run(async () => {
      models.put(await ask('PUT /api/admin/models/key', { body: { key: key.trim() } }));
      setKey('');
      setSaved(true);
    });
  };
  return (
    <details className="fold fold-plain">
      <summary>{t('Use another key from OpenRouter')}</summary>
      <form className="fold-body" onSubmit={(event) => void save(event)}>
        <KeyField
          value={key}
          onChange={(next) => {
            setKey(next);
            setSaved(false);
          }}
        />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {isSaved && (
          <p className="field-hint" role="status">
            {t('Saved.')}
          </p>
        )}
        <button type="submit" className="button model-removes" disabled={busy !== null || !key.trim()}>
          {busy !== null && <SpinnerIcon size={13} />}
          {t('Save')}
        </button>
      </form>
    </details>
  );
}
