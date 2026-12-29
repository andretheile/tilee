// Settings, "Accounts": the server's own AI, an open model. An administrator connects a computer that has it, mostly one at
// home, with one line for its terminal, sees how far that computer is and whether it is there, and says who may use the AI.
// Where whoever runs the server set the model up themselves, only the last of these is here.

import { useState } from 'react';
import { useAction } from '../../parts/action.ts';
import { CopyField } from '../../parts/CopyField.tsx';
import { PlugIcon, SpinnerIcon, TrashIcon } from '../../parts/icons.tsx';
import { Segmented } from '../../parts/Segmented.tsx';
import { Step } from '../../parts/Steps.tsx';
import { SwitchRow } from '../../parts/SwitchRow.tsx';
import { formatDate, formatNumber, t } from '../../i18n/index.ts';
import { ask, kept, type AdminAccounts, type ModelComputer, type ModelComputerCode, type ServerModel as Model, type Trouble } from '../../server/index.ts';
import { AGENT_SERVICES, SOURCE_REPOSITORY_URL } from '../../shared/index.ts';
import { version } from '../../../../package.json';

const accounts = kept('GET /api/admin/accounts');

type System = 'windows' | 'other';

/** The program of `crates/ai` as it was released with this version of Tilee, for each system. */
const PROGRAM = `${SOURCE_REPOSITORY_URL}/releases/download/v${version}/tilee-ai`;

/** Fetches the program into the person's own folder and starts it with the code. What a terminal fetches starts without a warning. */
const LINE: Record<System, (code: string) => string> = {
  // One that both of Windows' terminals understand.
  windows: (code) => `cmd /c "cd /d %USERPROFILE% && curl -fLo tilee-ai.exe ${PROGRAM}-Windows-x86_64.exe && .\\tilee-ai.exe ${code}"`,
  other: (code) => `cd && curl -fLo tilee-ai ${PROGRAM}-$(uname -s)-$(uname -m) && chmod +x tilee-ai && ./tilee-ai ${code}`,
};

export function ServerModel({ data: { model, computer, takesComputer } }: { data: AdminAccounts }) {
  /** The code that was made here, and since when the computer was connected that was there then. */
  const [made, setMade] = useState<{ code: ModelComputerCode; before: string | undefined } | null>(null);
  const { busy, error, run } = useAction();
  if (!model && !takesComputer) return null;

  // Another one is there now: somebody followed the steps, and the code holds no longer.
  if (made && made.before !== computer?.since) setMade(null);
  const connect = () => run(async () => setMade({ code: await ask('POST /api/admin/model/computer'), before: computer?.since }), 'connect');
  return (
    <section className="settings-section" data-testid="server-model-for">
      <h3 className="settings-heading">{AGENT_SERVICES.server}</h3>
      {computer ? (
        <TheComputer computer={computer} model={model} busy={busy} onConnect={() => void connect()} onPart={() => void run(async () => accounts.put(await ask('DELETE /api/admin/model/computer')), 'part')} />
      ) : (
        takesComputer && (
          <>
            <p className="field-hint">
              {t('A computer of yours can be the AI of this server, for you and for everyone you choose: a Windows or Linux computer whose graphics card has 8 GB or more, or a Mac with an M chip and 16 GB. Nobody needs a subscription for it, and nothing has to be opened in your network at home. Whoever has that computer can read what people write to this AI.')}
            </p>
            {!made && (
              <button type="button" className="button" disabled={busy !== null} onClick={() => void connect()}>
                {busy === 'connect' ? <SpinnerIcon size={14} /> : <PlugIcon size={14} />} {t('Connect a computer')}
              </button>
            )}
          </>
        )
      )}
      {made && <ToConnect code={made.code} onDone={() => setMade(null)} />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {model && <WhoUsesIt model={model} />}
    </section>
  );
}

/** The three steps on that computer. */
function ToConnect({ code: { code, until }, onDone }: { code: ModelComputerCode; onDone: () => void }) {
  const [system, setSystem] = useState<System>(() => (/Mac OS X|X11|Wayland/.test(navigator.userAgent) && !/iPhone|iPad|Android/.test(navigator.userAgent) ? 'other' : 'windows'));
  return (
    <div className="settings-section" data-testid="model-computer-steps">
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
          <CopyField value={LINE[system](code)} label={t('The line for that computer')} says={t('Copy line')} />
          <p>{t('It works once, until {time}. It is only for you: whoever has it can put their own computer there.', { time: formatDate(until, { timeStyle: 'short' }) })}</p>
        </Step>
        <Step n={3} state="open" next={false} level={4} title={t('Let it work')}>
          <p>{t('It chooses a model that fits, fetches it, 3 to 16 GB, and connects. You see here how far it is. The AI is there for as long as the program runs and the computer is awake.')}</p>
        </Step>
      </ol>
      <button type="button" className="button" onClick={onDone}>
        {t('Hide the steps')}
      </button>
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

/** What the computer does, in a sentence. */
function doing({ there, does }: ModelComputer, model: Model | undefined): string {
  if (!there && (does || model)) return t('It is switched off, asleep or not connected. The AI is there again as soon as it is.');
  switch (does?.is) {
    case undefined:
      return t('It has connected and gets ready. When this takes longer than a few minutes, the window of the program there says why.');
    case 'fetching':
      return t('It fetches the model {model}: {percent} %.', { model: does.model, percent: formatNumber(does.percent) });
    case 'starting':
      return t('It loads the model {model}.', { model: does.model });
    case 'serving':
      return t('It is there and answers with {model}.', { model: does.model });
    case 'failing':
      return trouble(does.why);
  }
}

function TheComputer({ computer, model, busy, onConnect, onPart }: { computer: ModelComputer; model: Model | undefined; busy: string | null; onConnect: () => void; onPart: () => void }) {
  const [asking, setAsking] = useState(false);
  const serves = computer.there && computer.does?.is === 'serving';
  const fails = computer.does?.is === 'failing' || (!computer.there && (computer.does !== undefined || model !== undefined));
  return (
    <div className="secret-row" data-testid="model-computer">
      <div className="secret-head">
        <span className="secret-name">{computer.name}</span>
        <span className="inv-chip" data-tone={serves ? 'ok' : fails ? 'bad' : 'busy'}>
          {serves ? t('Connected#computer') : fails ? t('Away#computer') : t('Getting ready')}
        </span>
      </div>
      <p className="field-hint" role="status">
        {doing(computer, model)}
      </p>
      {asking ? (
        <div className="secret-confirm" role="alertdialog" aria-label={t('Disconnect {name}?', { name: computer.name })}>
          <p>{t('Whoever uses this AI has none from now on, until a computer is connected with a new line.')}</p>
          <button type="button" className="button button-small" autoFocus onClick={() => setAsking(false)}>
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="button button-small button-danger"
            disabled={busy !== null}
            onClick={() => {
              setAsking(false);
              onPart();
            }}
          >
            {t('Disconnect')}
          </button>
        </div>
      ) : (
        <div className="secret-form">
          <button type="button" className="button button-small" disabled={busy !== null} onClick={onConnect}>
            {busy === 'connect' && <SpinnerIcon size={11} />}
            {t('Connect another computer instead')}
          </button>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => setAsking(true)}>
            {busy === 'part' ? <SpinnerIcon size={11} /> : <TrashIcon size={12} />} {t('Disconnect')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Whether every account may use it, or those alone that it is given to. */
function WhoUsesIt({ model: { name, forChosen } }: { model: Model }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <SwitchRow
        label={t('Everyone here may use {model}', { model: name })}
        hint={t('It is the open model of this server. An account that may use it needs no subscription and no sign-in for the chat. All of them share it: when many ask at once, they wait for each other.')}
        note={forChosen ? t('Only the accounts you choose may use it: open an account below and switch it on there.') : undefined}
        checked={!forChosen}
        busy={busy !== null}
        onChange={(all) => void run(async () => accounts.put(await ask('PUT /api/admin/model', { body: { forChosen: !all } })))}
      />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
