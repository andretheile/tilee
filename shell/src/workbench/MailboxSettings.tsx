// The mailbox in the settings. The vendor's own way comes first, by the agents signed in in this workspace: Claude Code
// brings mail with the person's account; the others bring none. Then what is connected (the server and since when), "Test",
// "Remove", and the form.

import { useState } from 'react';
import { useAction } from '../parts/action.ts';
import { agentOf, agents } from '../agents/index.ts';
import { CheckIcon, MailIcon, SpinnerIcon, TrashIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { fullTime, relativeTime, useNow } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { toldText, type Told } from '../i18n/said.ts';
import { canReach } from '../rules/workspace.ts';
import { useKept, useLoaded, type MailboxHeld, type MailboxStands } from '../server/index.ts';
import { AGENT_NAMES, AGENT_SERVICES, type AgentName } from '../shared/index.ts';
import { useWorkspace, useWaking } from '../workspace/index.ts';
import { mailbox, mailboxErrorText, removeMailbox, testMailbox } from './mailbox.ts';
import { MailboxForm } from './MailboxForm.tsx';

/** claude.ai's page of connectors, where Claude Code's mail and calendar are connected. */
const CLAUDE_CONNECTORS = 'https://claude.ai/settings/connectors';

/** The agents whose vendor brings the person's mail with their account. */
const VENDOR_MAIL: Readonly<Record<AgentName, boolean>> = {
  claude: true,
  codex: false,
  grok: false,
  antigravity: false,
  copilot: false,
  opencode: false,
  server: false,
};

/** What is the case with the workspace, and what to do; null when a mailbox can be connected now. */
function mailboxNotice({ available, reason, publicKey, workspace: { online } }: MailboxStands, wakes: boolean): string | null {
  if (!available) {
    if (reason === 'not_protected') return t('This server needs an update before it can keep a mailbox: it does not yet keep it out of your AI’s reach. Ask your administrator.');
    return online ? t('This server has not said whether it can keep a mailbox, which means it needs an update. Ask your administrator.') : t('Your AI is offline. Its mailbox shows here once it is back.');
  }
  if (!online && wakes) return t('Your AI is waking. What you do here waits for it a moment.');
  if (!online) return t('Your AI is offline. You can connect, test or remove the mailbox once it is back.');
  if (!publicKey) return t('Your AI is starting. The mailbox can be connected in a moment.');
  return null;
}

export function MailboxSettings() {
  const { value } = useLoaded(mailbox);
  const workspace = useWorkspace();
  const { value: reported } = useKept(agents);
  const [unfolded, setUnfolded] = useState(false);
  const [replacing, setReplacing] = useState(false);
  /** What came of the last thing done here. */
  const [done, setDone] = useState<Told | null>(null);
  if (!value) return <LoadingRows />;
  const signedIn = AGENT_NAMES.filter((name) => agentOf(name, reported)?.signedIn === true);
  const { available, workspace: where, mailbox: held } = value;
  // With only agents whose vendor brings mail, the form waits behind "Connect here anyway".
  const folded = !held && !unfolded && signedIn.length > 0 && signedIn.every((agent) => VENDOR_MAIL[agent]);
  const wakes = available && !where.online && canReach(workspace ?? where);
  const notice = mailboxNotice(value, wakes);
  const ready = notice === null || wakes;
  return (
    <div className="settings-body mailbox-settings" data-state={held ? (held.refused ? 'refused' : 'connected') : 'none'}>
      {signedIn.length > 0 && <Vendors agents={signedIn} />}
      {notice && (
        <p className="dialog-notice" role="status" data-testid="mailbox-notice">
          {notice}
        </p>
      )}
      {held && (
        <section className="settings-section" aria-labelledby="mailbox-connected">
          <h3 className="settings-heading" id="mailbox-connected">
            {t('Connected')}
          </h3>
          <Connected
            held={held}
            ready={ready}
            onBusy={() => setDone(null)}
            onReplace={() => {
              setDone(null);
              setReplacing(true);
            }}
            onRemoved={() => {
              setReplacing(false);
              setDone(() => () => t('The mailbox is removed.'));
            }}
          />
        </section>
      )}
      {ready && folded && (
        <button type="button" className="button mailbox-unfold" onClick={() => setUnfolded(true)}>
          {t('Connect here anyway')}
        </button>
      )}
      {ready && (held ? replacing || held.refused : !folded) && (
        <MailboxForm
          held={held}
          onCancel={held && !held.refused ? () => setReplacing(false) : null}
          onDone={(said) => {
            setReplacing(false);
            setDone(() => said ?? (() => t('Connected. Test it to see that the server takes the sign-in.')));
          }}
        />
      )}
      {done && (
        <p className="secret-status" role="status">
          <CheckIcon size={12} /> {toldText(done)}
        </p>
      )}
    </div>
  );
}

function Vendors({ agents }: { agents: readonly AgentName[] }) {
  return (
    <div className="mailbox-vendors" data-testid="mailbox-vendors">
      {agents.map((name) => (
        <p key={name} className="mailbox-vendor" data-agent={name}>
          {VENDOR_MAIL[name] ? (
            <>
              {t('Claude brings your mail and calendar from your Claude account. That is the better way: connect them at claude.ai, allow the tools that read, and leave sending and deleting on ‘ask’.')}{' '}
              <a href={CLAUDE_CONNECTORS} target="_blank" rel="noopener noreferrer">
                {t('Connectors at claude.ai')}
              </a>
            </>
          ) : (
            t('{agent} does not bring your mail. Connect your mailbox here.', { agent: AGENT_SERVICES[name] })
          )}
        </p>
      ))}
    </div>
  );
}

interface ConnectedProps {
  held: MailboxHeld;
  ready: boolean;
  /** Test or Remove began: what was said before goes. */
  onBusy: () => void;
  onReplace: () => void;
  onRemoved: () => void;
}

/** The mailbox that is connected: its server and since when, "Test", "Remove" after a question, and another one in its place. */
function Connected({ held: { server, setAt, refused }, ready, onBusy, onReplace, onRemoved }: ConnectedProps) {
  const now = useNow(60_000);
  const [asking, setAsking] = useState(false);
  const [tested, setTested] = useState<Told | null>(null);
  const { busy, error, run } = useAction(mailboxErrorText);
  const waking = useWaking();
  const test = () => {
    setTested(null);
    onBusy();
    void run(async () => {
      const said = await testMailbox();
      setTested(() => said ?? (() => t('The mailbox can be read.')));
    }, 'test');
  };
  const remove = () => {
    setTested(null);
    onBusy();
    void run(() => removeMailbox().then(onRemoved), 'remove').then(() => setAsking(false));
  };
  const removing = busy === 'remove';
  return (
    <div className="secret-row mailbox-row" data-testid="mailbox-connected" data-state={refused ? 'refused' : 'connected'}>
      <div className="secret-head">
        <MailIcon size={14} />
        <code className="secret-name">{server}</code>
        <span className="secret-meta" title={fullTime(setAt)}>
          {t('Connected {when}', { when: relativeTime(setAt, now) })}
        </span>
        {ready && busy === null && !asking && (
          <span className="secret-actions">
            <button type="button" className="button button-small" onClick={test}>
              {t('Test#mailbox')}
            </button>
            {!refused && (
              <button type="button" className="button button-small" onClick={onReplace}>
                {t('Replace')}
              </button>
            )}
            <button type="button" className="button button-small button-danger" onClick={() => setAsking(true)}>
              <TrashIcon size={12} /> {t('Remove')}
            </button>
          </span>
        )}
      </div>
      {/* Said once: Test's own answer says it where there is one. */}
      {refused && !tested && !error && (
        <p className="form-error" role="alert">
          {t('The mail server refused the user name or password. Nothing is tried until you enter them anew below.')}
        </p>
      )}
      {busy === 'test' && (
        <p className="secret-status mailbox-busy" role="status">
          <SpinnerIcon size={12} /> {waking ? waitingWord() : t('Trying the mailbox once. This takes up to half a minute.')}
        </p>
      )}
      {asking && (
        <div className="secret-confirm" role="group" aria-label={t('Remove the mailbox?')}>
          <p>{t('Remove the mailbox? The user name and the password are deleted, and your assistant can no longer read your mail.')}</p>
          <button type="button" className="button button-small button-danger" disabled={removing} data-waiting={removing && waking ? '' : undefined} onClick={remove}>
            {removing ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />} {removing && waking ? waitingWord() : t('Remove')}
          </button>
          <button type="button" className="button button-small" disabled={removing} onClick={() => setAsking(false)}>
            {t('Keep it')}
          </button>
        </div>
      )}
      {(error !== null || tested) && (
        <p className={error === null ? 'secret-status' : 'form-error'} role={error === null ? 'status' : 'alert'} data-testid="mailbox-answer">
          {error === null && <CheckIcon size={12} />} {error ?? (tested && toldText(tested))}
        </p>
      )}
    </div>
  );
}
