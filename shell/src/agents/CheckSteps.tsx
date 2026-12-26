// The steps of the last check of an agent, each with what was expected and what came back.

import { AlertIcon, CheckIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import type { CheckStep } from '../server/index.ts';
import { KIND_LABELS, stepLabel } from './separation-words.ts';

export function CheckSteps({ steps }: { steps: readonly CheckStep[] }) {
  return (
    <table className="separation-steps" data-testid="separation-steps">
      <thead>
        <tr>
          <th scope="col">{t('Step')}</th>
          <th scope="col">{t('Expected')}</th>
          <th scope="col">{t('Came back')}</th>
        </tr>
      </thead>
      <tbody>
        {steps.map((step) => (
          <StepRow key={step.id} step={step} />
        ))}
      </tbody>
    </table>
  );
}

function StepRow({ step }: { step: CheckStep }) {
  const [kind = '', id = step.id] = step.id.includes('.') ? step.id.split('.', 2) : ['', step.id];
  // A step done as expected, one that showed what must not happen, one not done.
  const outcome = step.outcome;
  const notDone = outcome === 'not_done';
  // A search that did not work is no failure of the third point, which is about what a run
  // could send out: shown calmly, with what happened.
  const calm = outcome === 'failed' && id === 'web-search';
  // A step only the hub can see, which this hub could not offer: not
  // seen, so neither a pass nor a failure, and it decided nothing.
  const unseen = step.unseen === true;
  // What came back is the runner's own words, in the page's language by their code,
  // the English as it came for a code the page does not know.
  const came = saidText(step.got, step.gotSaid);
  const got = unseen ? t('Not seen: {got}. This step decided nothing.', { got: came }) : calm ? t('the search did not work: {got}', { got: came }) : came;
  return (
    <tr
      data-ok={step.ok && !unseen ? '' : undefined}
      data-calm={calm || unseen || notDone ? '' : undefined}
      data-unseen={unseen ? '' : undefined}
      data-not-done={notDone ? '' : undefined}
    >
      <th scope="row">
        <span className="separation-step-ok" aria-label={unseen ? t('not seen') : notDone ? t('not done#step') : step.ok ? t('as expected') : calm ? t('did not work') : t('not as expected')}>
          {unseen || notDone || calm ? <span className="separation-dot" aria-hidden="true" /> : step.ok ? <CheckIcon size={11} /> : <AlertIcon size={11} />}
        </span>
        <span>
          {stepLabel(id)}
          {Object.hasOwn(KIND_LABELS, kind) && <span className="separation-step-kind">{KIND_LABELS[kind]!()}</span>}
          {notDone && <span className="separation-step-not-done">{t('Not done')}</span>}
        </span>
      </th>
      <td data-label={t('Expected')}>{saidText(step.expected, step.expectedSaid)}</td>
      <td data-label={t('Came back')}>{got}</td>
    </tr>
  );
}
