// A value that a builder's or an assistant's run proposes for a project's setting: a card under the run's answer in the chat,
// the value cut, and first on the project's card in Settings, Projects, the whole value. [Set] makes it the person's own
// value; [Not now] puts it away.

import { useAction } from '../action.ts';
import { SpinnerIcon } from '../components/icons.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t, tx } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { useKept, type ProjectSettingProposal } from '../server/index.ts';
import { answerSetting, projects } from './projects.ts';
import { proposedValue, settingName } from './setting-words.ts';

/** The page's sentence for a refused Set or Not now. */
function proposalError(failure: unknown): string {
  if (failure instanceof HubError && failure.code === 'proposal_gone') return t('This suggestion waits no longer: it was set, put away or replaced.');
  if (failure instanceof HubError && failure.code === 'proposal_unfit') return t('This suggestion no longer fits the setting, as the package declares it now: nothing was set.');
  return errorSentence(failure);
}

function SettingProposalCard({ proposal, cut }: { proposal: ProjectSettingProposal; cut: boolean }) {
  const { id, project, setting: declared, by } = proposal;
  const { busy, error, run } = useAction(proposalError);
  const setting = settingName(declared);
  const values = {
    setting,
    project: proposal.projectTitle,
    old: proposedValue(declared, proposal.current, cut),
    new: <strong className="setting-proposal-value">{proposedValue(declared, proposal.value, cut)}</strong>,
  };
  return (
    <div
      className="routine-proposal setting-proposal"
      data-state="waiting"
      data-proposal={id}
      data-setting={declared.env}
      data-testid="setting-proposal"
      role="group"
      aria-label={by === 'builder' ? t('The builder suggests a value for “{setting}”', { setting }) : t('The assistant suggests a value for “{setting}”', { setting })}
    >
      <p className="routine-proposal-head">
        <span>{by === 'builder' ? tx('The builder suggests for “{setting}” of {project}: {old} → {new}', values) : tx('The assistant suggests for “{setting}” of {project}: {old} → {new}', values)}</span>
      </p>
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void run(() => answerSetting(project, id, true), 'set')}>
          {busy === 'set' && <SpinnerIcon size={12} />}
          {t('Set')}
        </button>
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => answerSetting(project, id, false), 'drop')}>
          {busy === 'drop' && <SpinnerIcon size={12} />}
          {t('Not now')}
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

/** The proposals that wait for a project, first on its card. */
export function SettingProposals({ proposals }: { proposals: readonly ProjectSettingProposal[] }) {
  if (proposals.length === 0) return null;
  return (
    <div className="project-proposals" data-testid="project-proposals">
      {proposals.map((proposal) => (
        <SettingProposalCard key={proposal.id} proposal={proposal} cut={false} />
      ))}
    </div>
  );
}

/** Those of a run, under its answer in the chat. */
export function SettingProposalsOf({ run }: { run: string }) {
  const its = useKept(projects).value?.projects.flatMap(({ settings }) => settings.proposals.filter((proposal) => proposal.run === run)) ?? [];
  if (its.length === 0) return null;
  return (
    <div className="chat-proposals" data-run={run}>
      {its.map((proposal) => (
        <SettingProposalCard key={proposal.id} proposal={proposal} cut />
      ))}
    </div>
  );
}
