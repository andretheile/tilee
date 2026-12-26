// Server mode: what must fit. A person tells the assistant a rule in one sentence ("every match has four
// cars"); the hub checks it by itself, without AI. The chat shows the assistant's proposal as a card under
// its answer, with what the rule reads and today's result, and only "Watch this" there makes the hub watch
// it. The settings list the rules with what each reads, what it found last, a switch and "Delete".

import { Fragment, useEffect, useState } from 'react';
import { useAction } from '../action.ts';
import { AlertIcon, CheckIcon, CloseIcon, FitsIcon, RefreshIcon, SpinnerIcon, TrashIcon, WarningIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { session } from '../entry/index.ts';
import { errorSentence } from '../error-sentence.ts';
import { navigate } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { toChat } from '../parts/to-chat.ts';
import { useKept, type FitRuleInfo } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { asksForText, doubts, leavesOutText, looksAtText, resultTexts } from './fit-words.ts';
import { deleteRule, fits, switchRule, watchRule } from './fits.ts';
import { useSurroundings } from './surroundings.ts';

/** Each on its own line. */
function Lines({ texts }: { texts: readonly string[] }) {
  return texts.map((text, i) => (
    <Fragment key={text}>
      {i > 0 && (
        <>
          {' '}
          <br />
        </>
      )}
      {text}
    </Fragment>
  ));
}

/** What a rule reads and what it found, as a card and the settings show it. */
function Reading({ info: { rule, tiles, result } }: { info: FitRuleInfo }) {
  return (
    <dl className="routine-proposal-what" data-testid="rule-reading">
      <dt>{t('Looks at')}</dt>
      <dd>{looksAtText(rule.each, tiles)}</dd>
      {rule.each.except && (
        <>
          <dt>{t('Leaves out')}</dt>
          <dd>{leavesOutText(rule.each.except, tiles)}</dd>
        </>
      )}
      <dt>{t('Asks for')}</dt>
      <dd>{asksForText(rule, tiles)}</dd>
      {result && (
        <>
          <dt>{t('Now#rule')}</dt>
          <dd data-testid="rule-result" data-can={result.can} data-count={result.can ? result.count : undefined}>
            <Lines texts={resultTexts(result, rule, tiles)} />
          </dd>
        </>
      )}
    </dl>
  );
}

function Doubts({ info: { rule, result } }: { info: FitRuleInfo }) {
  return (
    <>
      {(result ? doubts(result, rule) : []).map((text) => (
        <p key={text} className="routine-proposal-internet" data-testid="rule-doubt">
          <WarningIcon size={13} />
          <span>{text}</span>
        </p>
      ))}
    </>
  );
}

/**
 * An assistant's proposal: under the answer of the run that made it, and in the settings while it waits.
 * Once the person watches it, the card in the chat says so.
 */
function FitProposal({ info }: { info: FitRuleInfo }) {
  const { appName: app } = useSurroundings();
  const { busy, error, run } = useAction();
  const { rule } = info;
  const all = useKept(fits).value?.rules;
  const replaced = info.replaces === null ? undefined : all?.find((one) => one.id === info.replaces);
  const act = (which: 'watch' | 'no') => run(() => (which === 'watch' ? watchRule(info.id) : deleteRule(info.id)), which);
  if (info.watched) {
    return (
      <div className="routine-proposal" data-state="allowed" data-rule={info.id}>
        <p className="routine-proposal-head">
          <CheckIcon size={12} />
          <span>
            {info.on
              ? tx('{app} watches this: {rule}. You find it in {place}.', { app, rule: <strong>{rule.say}</strong>, place: settingsPlace('fits') })
              : tx('You switched this off: {rule}. You find it in {place}.', { rule: <strong>{rule.say}</strong>, place: settingsPlace('fits') })}
          </span>
        </p>
      </div>
    );
  }
  return (
    <div className="routine-proposal" data-state="waiting" data-rule={info.id} role="group" aria-label={t('Rule “{rule}”: waiting for you', { rule: rule.say })}>
      <p className="routine-proposal-head">
        <FitsIcon size={13} />
        <span>
          <strong>{rule.say}</strong>
          <br />
          {replaced
            ? t('{app} can check this by itself, without AI, in place of your rule “{rule}”.', { app, rule: replaced.rule.say })
            : t('{app} can check this by itself, without AI, and say in Today when something does not fit.', { app })}
        </span>
      </p>
      <Reading info={info} />
      <Doubts info={info} />
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null || info.result?.can === false} onClick={() => void act('watch')}>
          {busy === 'watch' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
          {t('Watch this')}
        </button>
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act('no')}>
          {busy === 'no' ? <SpinnerIcon size={12} /> : <CloseIcon size={12} />}
          {t('No#rule')}
        </button>
      </div>
      {error && (
        <p className="form-error routine-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Under the answer of a run: the rules it proposed. */
export function FitCards({ run }: { run: string }) {
  const proposed = useKept(fits).value?.rules.filter((info) => info.proposedRun === run) ?? [];
  if (proposed.length === 0) return null;
  return (
    <div className="chat-proposals" data-run={run}>
      {proposed.map((info) => (
        <FitProposal key={info.id} info={info} />
      ))}
    </div>
  );
}

/** What the person sends the assistant to have a rule repaired that cannot be checked any more; null without a workspace, where no assistant is. */
export function repairRule(onHub: boolean, rule: { id: string; say: string }): (() => void) | null {
  if (onHub) return null;
  return () => {
    toChat.askAssistant(t('My rule “{rule}” ({id}) can no longer be checked. Look at the tile as it is now and propose the rule again so that it can.', { rule: rule.say, id: rule.id }));
    navigate('/');
  };
}

/** The settings' "What must fit": the person's rules and the proposals that wait. */
export function FitsPanel() {
  const { onHub } = session.use();
  const { value, error } = useKept(fits);
  const [busy, setBusy] = useState(false);
  useEffect(() => void fits.load(), []);
  const rules = value?.rules;
  return (
    <div className="settings-body routines-panel">
      {rules && onHub && (
        <p className="dialog-notice" role="status">
          {t("You have no AI yet. You tell your assistant a rule, and it works with your AI.")}
        </p>
      )}
      {!rules ? (
        error ? (
          <p className="share-hint">{errorSentence(error)}</p>
        ) : (
          <LoadingRows />
        )
      ) : rules.length === 0 ? (
        <div className="routines-empty">
          <p className="chat-empty-title">{t('No rules yet')}</p>
          <p>{t('Tell your assistant in the chat what must fit, for example: every match has four cars. Its answer shows what the rule reads and what it finds today, and “Watch this” there switches it on.')}</p>
        </div>
      ) : (
        <ul className="routine-list" aria-label={t('Your rules')}>
          {rules.map((info) => (
            <li key={info.id} className="routine-row" data-rule={info.id} data-enabled={info.on ? '' : undefined}>
              {info.watched ? (
                <Watched info={info} busy={busy} onBusy={setBusy} />
              ) : (
                <div className="routine-main">
                  <FitProposal info={info} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** How the last check of a rule went, as its line is marked. */
function lastCheck({ on, result }: FitRuleInfo): 'none' | 'ok' | 'skipped' | 'failed' {
  if (!on || result === null) return 'none';
  if (!result.can) return 'failed';
  return result.count > 0 ? 'skipped' : result.looked > 0 ? 'ok' : 'none';
}

/** A rule they watch: what it reads and found last, a switch and "Delete". One thing at a time in the whole list. */
function Watched({ info, busy, onBusy }: { info: FitRuleInfo; busy: boolean; onBusy: (busy: boolean) => void }) {
  const { id, rule, tiles, result, on } = info;
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { onHub } = session.use();
  const repair = result?.can === false ? repairRule(onHub, { id, say: rule.say }) : null;
  const last = lastCheck(info);
  const act = async (action: () => Promise<void>) => {
    onBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      onBusy(false);
    }
  };
  return (
    <>
      <div className="routine-main">
        <p className="routine-title">
          <span>{rule.say}</span>
        </p>
        <Reading info={{ ...info, result: null }} />
        <p className="routine-given" data-testid="rule-result" data-state={last} data-more={last === 'failed' || last === 'skipped' ? '' : undefined}>
          {last === 'ok' ? <CheckIcon size={11} /> : last === 'none' ? null : <AlertIcon size={11} />}
          <span>
            <Lines texts={!on ? [t('Switched off: it is not checked.')] : result ? resultTexts(result, rule, tiles) : [t('It has not been checked yet.')]} />
          </span>
        </p>
        <Doubts info={info} />
        {error && (
          <p className="form-error routine-error" role="alert">
            {error}
          </p>
        )}
        <div className="routine-foot">
          {repair && (
            <button type="button" className="button button-small" onClick={repair}>
              <RefreshIcon size={12} />
              {t('Have it repaired')}
            </button>
          )}
          <button
            type="button"
            className={confirming ? 'button button-small button-danger' : 'button button-small'}
            aria-label={t('Delete {title}', { title: rule.say })}
            disabled={busy}
            onBlur={() => setConfirming(false)}
            onClick={() => (confirming ? void act(() => deleteRule(id)) : setConfirming(true))}
          >
            <TrashIcon size={12} />
            {confirming ? t('Delete it') : t('Delete')}
          </button>
        </div>
      </div>
      <div className="routine-actions">
        <label className="switch" title={on ? t('On: it is checked whenever something changes') : t('Off: it is not checked')}>
          <input type="checkbox" role="switch" aria-label={t('Watch “{rule}”', { rule: rule.say })} checked={on} disabled={busy} onChange={() => void act(() => switchRule(id, !on))} />
          <span aria-hidden="true" />
        </label>
      </div>
    </>
  );
}
