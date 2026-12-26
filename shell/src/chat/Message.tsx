// What somebody said in a conversation: the person, their AI, or a routine.

import { CheckIcon, ClockIcon, FileIcon, WrenchIcon } from '../components/icons.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { fullTime } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { sizeText } from '../i18n/sizes.ts';
import type { ChatMessage } from '../server/index.ts';
import { GivenFiles, withoutFileRefs } from './GivenFiles.tsx';

export function RoutineLabel({ title }: { title: string }) {
  return (
    <span className="chat-routine" title={t('A routine ran this by itself')}>
      <ClockIcon size={11} />
      <span>{title}</span>
    </span>
  );
}

/** The files that the person's message carried: name and size, and a picture's preview; never the file. */
function Attached({ files, title }: { files: NonNullable<ChatMessage['attachments']>; title?: string }) {
  return (
    <ul className="chat-msg-files" aria-label={t('Attached files')} title={title}>
      {files.map(({ id, name, size, preview }) => (
        <li key={id} className="chat-msg-file" data-preview={preview ? '' : undefined}>
          {preview ? <img className="chat-msg-file-preview" src={preview} alt={name} /> : <FileIcon size={13} />}
          <span className="chat-file-name" title={name}>
            {name}
          </span>
          <span className="chat-file-size">{sizeText(size)}</span>
        </li>
      ))}
    </ul>
  );
}

/** What the assistant suggests to ask the builder for. */
function Suggestion({ request, isPassedOn, onPassOn }: { request: string; isPassedOn: boolean; onPassOn: (() => void) | null }) {
  return (
    <div className="chat-suggestion">
      <p className="chat-suggestion-label">
        <WrenchIcon size={12} />
        {t('Suggestion for the builder')}
      </p>
      <p className="chat-suggestion-text">{request}</p>
      {onPassOn &&
        (isPassedOn ? (
          <p className="chat-suggestion-sent">
            <CheckIcon size={12} /> {t('Sent to the builder')}
          </p>
        ) : (
          <button type="button" className="button button-small button-primary" onClick={onPassOn}>
            <WrenchIcon size={12} />
            {t('Ask the builder')}
          </button>
        ))}
    </div>
  );
}

interface Props {
  message: ChatMessage;
  /** It waits for the AI, behind others. */
  waits: boolean;
  /** Its suggestion went to the builder already. */
  isPassedOn: boolean;
  /** Passes its suggestion on; null where there is no builder to take it. */
  onPassOn: (() => void) | null;
}

export function Message({ message: { id, role, at, text, textSaid, routine, files, attachments = [], channel, app, suggestion, model }, waits, isPassedOn, onPassOn }: Props) {
  const time = fullTime(at);
  return (
    <div
      className="chat-msg"
      data-role={role}
      data-waiting={waits ? '' : undefined}
      data-routine={routine ? '' : undefined}
      data-message={id}
      // A jump from the marks at the chat's edge brings the focus here (ChatTopics.tsx).
      tabIndex={role === 'user' || routine ? -1 : undefined}
    >
      {routine && <RoutineLabel title={routine.title} />}
      {(text || attachments.length === 0) && (
        <div className="chat-bubble" title={time}>
          {/* An answer the hub wrote itself (a suggestion only) has its code; the AI's own words have none. */}
          {role === 'agent' ? <Markdown text={withoutFileRefs(saidText(text, textSaid), files)} /> : text}
        </div>
      )}
      <GivenFiles files={files} />
      {/* A message that came through a channel says so, and one that an app of the person's sent (apps with access) names it. */}
      {role === 'user' && channel === 'telegram' && (
        <p className="chat-msg-via" data-testid="chat-via">
          {t('Written on Telegram')}
        </p>
      )}
      {role === 'user' && app && (
        <p className="chat-msg-via" data-testid="chat-via-app">
          {t('Sent from {app}', { app })}
        </p>
      )}
      {attachments.length > 0 && <Attached files={attachments} title={text ? undefined : time} />}
      {suggestion && <Suggestion request={suggestion.request} isPassedOn={isPassedOn} onPassOn={onPassOn} />}
      {/* Which model answered, for whoever wants to know. */}
      {model && (
        <details className="quiet-details">
          <summary>{t('Details')}</summary>
          <p>
            {t('Model')}: <span className="chat-model">{model}</span>
          </p>
        </details>
      )}
      {waits && <span className="chat-waiting">{t('Waiting for your AI')}</span>}
    </div>
  );
}
