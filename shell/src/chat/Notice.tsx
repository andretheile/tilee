// What the hub says in a conversation, and what can be done about it.

import type { ReactNode } from 'react';
import { AgentIcon, AlertIcon, CheckIcon, GlobeIcon, SendIcon, StopIcon, WarningIcon } from '../components/icons.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { fullTime } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import type { ChatMessage } from '../server/index.ts';
import { GivenFiles, withoutFileRefs } from './GivenFiles.tsx';
import { Suggests } from './Suggests.tsx';

export interface Step {
  label: string;
  run: () => void;
}

/** What a failed request offers; a function is null where it cannot be done now. */
export interface SendAgain {
  again: (() => void) | null;
  elsewhere: (() => void) | null;
  /** The one other AI it would go to; null where the person chooses among several. */
  elsewhereName: string | null;
  /** The builder's: what it had changed before it failed is still there. */
  changed: boolean;
  busy: boolean;
}

/** What a notice offers, while it still applies. */
export interface NoticeOffers {
  step: Step | null;
  /** Several to choose from, the first the likeliest. */
  choices: readonly Step[];
  sendAgain: SendAgain | null;
}

type Tone = 'danger' | 'warning' | 'success' | 'info' | 'muted';

const TONES: Partial<Record<NonNullable<ChatMessage['notice']>, Tone>> = {
  auth: 'danger',
  failed: 'danger',
  reverted: 'warning',
  model: 'warning',
  routine: 'warning',
  unavailable: 'warning',
  attachment: 'warning',
  channel: 'warning',
  'signed-in': 'success',
  welcome: 'success',
  command: 'info',
};

function toneOf({ notice, textSaid }: ChatMessage): Tone {
  // How much internet a run had: less than asked is a calm fact; more is not, as its code says.
  if (notice === 'internet' && textSaid?.code.startsWith('chat.internet.more')) return 'warning';
  return (notice && TONES[notice]) ?? 'muted';
}

function icon(tone: Tone, notice: ChatMessage['notice']): ReactNode {
  if (tone === 'danger') return <AlertIcon size={13} />;
  if (tone === 'warning') return <WarningIcon size={13} />;
  if (tone === 'success') return <CheckIcon size={13} />;
  if (notice === 'internet') return <GlobeIcon size={13} />;
  // Another AI answers the chat now; a calm fact.
  if (notice === 'agent') return <AgentIcon size={13} />;
  // What the assistant sent outside the board on purpose, as it was sent.
  if (notice === 'told') return <SendIcon size={13} />;
  if (tone !== 'info') return <StopIcon size={10} />;
  // The answer to a command of the chat.
  return (
    <span className="chat-command-icon" aria-hidden="true">
      /
    </span>
  );
}

const SENT_BY = {
  mail: () => t('Sent to you by mail:'),
  device: () => t('Sent to your devices:'),
  telegram: () => t('Sent to you on Telegram:'),
};

function Again({ of: { again, elsewhere, elsewhereName, changed, busy } }: { of: SendAgain }) {
  return (
    <div className="chat-notice-actions chat-again">
      {changed && <p className="chat-again-note">{t('What the builder had changed by then is still there.')}</p>}
      {again && (
        <button type="button" className="button button-small button-primary" disabled={busy} onClick={again}>
          {t('Send again')}
        </button>
      )}
      {elsewhere && (
        <button type="button" className="button button-small" disabled={busy} title={elsewhereName ? t('Sends it again to {agent}, which answers from then on', { agent: elsewhereName }) : undefined} onClick={elsewhere}>
          {t('Use another AI')}
        </button>
      )}
    </div>
  );
}

interface Props {
  message: ChatMessage;
  offers: NoticeOffers;
  /** Puts something that the notice suggests into the input. */
  onSuggest: (text: string) => void;
}

export function Notice({ message, offers: { step, choices, sendAgain }, onSuggest }: Props) {
  const { notice, at, routine, channel, text, textSaid, files, suggestions = [], suggestionsSaid } = message;
  if (notice === 'conversation') {
    return (
      <p className="chat-divider" role="separator">
        <span>{t('New conversation')}</span>
      </p>
    );
  }
  const tone = toneOf(message);
  return (
    <div className="chat-notice" data-tone={tone} data-notice={notice} title={fullTime(at)}>
      {icon(tone, notice)}
      <div className="chat-notice-text">
        {routine && <strong className="chat-notice-routine">{routine.title}: </strong>}
        {notice === 'told' && <strong className="chat-notice-routine">{SENT_BY[channel === 'mail' || channel === 'device' ? channel : 'telegram']()} </strong>}
        {/* The hub's or the runner's sentence in the page's language. */}
        <Markdown text={withoutFileRefs(saidText(text, textSaid), files)} />
        <GivenFiles files={files} />
      </div>
      {step && (
        <button type="button" className="button button-small" onClick={step.run}>
          {step.label}
        </button>
      )}
      {sendAgain && <Again of={sendAgain} />}
      {notice === 'workspace' && textSaid?.code === 'workspace.handover_left' && (
        // What the workspace did not take, kept for a time.
        <div className="chat-notice-actions">
          <a className="button button-small" href="/api/me/workspace/left" download data-testid="handover-left-download">
            {t('Download these files')}
          </a>
        </div>
      )}
      {choices.length > 0 && (
        <div className="chat-notice-actions">
          {choices.map(({ label, run }, i) => (
            <button key={label} type="button" className={`button button-small${i === 0 ? ' button-primary' : ''}`} onClick={run}>
              {label}
            </button>
          ))}
        </div>
      )}
      {/* In the page's language, and so into the input. */}
      {suggestions.length > 0 && <Suggests words={suggestions.map((words, i) => saidText(words, suggestionsSaid?.[i]))} onPick={onSuggest} />}
    </div>
  );
}
