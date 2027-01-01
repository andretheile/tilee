// Where the person writes: the files of the message, the field with its buttons, and under it only what matters now.

import { useRef, type KeyboardEvent } from 'react';
import { Facts } from '../parts/Facts.tsx';
import { CloseIcon, FileIcon, PaperclipIcon, SendIcon, SpinnerIcon } from '../parts/icons.tsx';
import { formatNumber, t } from '../i18n/index.ts';
import { COMMAND_TEXT } from '../i18n/said.ts';
import { sizeText } from '../i18n/sizes.ts';
import { useHeld } from '../parts/held.ts';
import { isOfInputMethod } from '../parts/shortcut.ts';
import type { Conversation } from '../server/index.ts';
import { AGENT_SERVICES, CHAT_COMMANDS, conversationMode } from '../shared/index.ts';
import { whyNotThere } from '../workspace/index.ts';
import type { AttachedFile } from './attachments.ts';
import { conversations } from './conversations.ts';
import { TEXT_MAX, waitingFor } from './send-words.ts';
import { outbox } from './sending.ts';
import type { Attaching } from './use-attaching.ts';
import type { Composing } from './use-composing.ts';
import { fit, type Field } from './use-field.ts';
import type { Standing } from './use-standing.ts';
import { MicrophoneButton, VoiceLine } from './voice/VoiceParts.tsx';

/** Text that begins like a command of the chat. */
const COMMAND = /^\/[a-z]*$/i;
type Command = (typeof CHAT_COMMANDS)[number]['name'];
const commandsFor = (typed: string) => CHAT_COMMANDS.filter(({ name }) => name.startsWith(typed.toLowerCase()));
/** A command as the field gets it: room for what it is given, where it takes something. */
const written = (command: Command): string => (command === '/model' || command === '/effort' ? `${command} ` : command);

/**
 * The commands of the chat, offered while the person types the first word of a message that begins with "/". Anything else
 * that begins with "/" goes to the AI as it is.
 */
function Commands({ typed, onPick }: { typed: string; onPick: (text: string) => void }) {
  if (!COMMAND.test(typed)) return null;
  const matches = commandsFor(typed);
  return (
    <ul className="chat-commands" role="listbox" aria-label={t('Chat commands')}>
      {matches.map(({ name, usage }) => (
        <li key={name} role="option" aria-selected={false}>
          <button type="button" className="chat-command" onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(written(name))}>
            <code>{usage}</code>
            <span>{COMMAND_TEXT[name]()}</span>
          </button>
        </li>
      ))}
      {matches.length === 0 && <li className="chat-command-other">{t('This isn’t a board command, so it goes to your AI as it is.')}</li>}
    </ul>
  );
}

function OneFile({ file: { name, size, state, progress, preview, error }, onRemove }: { file: AttachedFile; onRemove: () => void }) {
  const percent = Math.round(progress * 100);
  return (
    <li className="chat-file" data-state={state}>
      {preview ? <img className="chat-file-preview" src={preview} alt="" /> : <FileIcon size={14} />}
      <span className="chat-file-text">
        <span className="chat-file-name" title={name}>
          {name}
        </span>
        <span className="chat-file-size">{state === 'uploading' ? t('{percent}% of {size}', { percent, size: sizeText(size) }) : sizeText(size)}</span>
      </span>
      <button type="button" className="icon-button chat-file-remove" aria-label={t('Remove {name}', { name })} onClick={onRemove}>
        <CloseIcon size={11} />
      </button>
      {state === 'uploading' && (
        <span className="chat-file-bar" role="progressbar" aria-label={t('Sending {name}', { name })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span style={{ width: `${percent}%` }} />
        </span>
      )}
      {error && (
        <p className="chat-file-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** What the empty field says: whom it asks, or why it takes nothing. */
function usePlaceholder(mode: 'assistant' | 'builder', tileTitle: string | null, { status, blocked, online, fresh }: Standing): string {
  const notThere = whyNotThere.use();
  if (status === 'getting-ready' && fresh) return t('Getting {agent} ready…', { agent: AGENT_SERVICES[fresh] });
  if (status === 'no-workspace') return t('No AI yet');
  if (blocked) return online ? t('Connect your AI') : notThere ? t('No AI yet') : t('AI offline');
  if (tileTitle !== null) return t('Ask about {title}', { title: tileTitle });
  return mode === 'assistant' ? t('Ask the assistant') : t('Ask the builder#input');
}

interface Props {
  conversation: Conversation;
  tileTitle: string | null;
  standing: Standing;
  composing: Composing;
  attaching: Attaching;
  field: Field;
  /** Why the last thing that was asked did not work. */
  error: string | null;
}

function Attach({ attaching: { isFull, unavailable, attach, refuse }, standing: { status, blocked } }: { attaching: Attaching; standing: Standing }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="chat-attach"
        aria-label={t('Attach files')}
        title={status === 'no-workspace' ? t('No AI yet') : (unavailable ?? t('Attach files: choose them, drop them on the chat, or paste a picture'))}
        data-unavailable={unavailable ? '' : undefined}
        disabled={blocked || isFull}
        onClick={() => (unavailable ? refuse() : picker.current?.click())}
      >
        <PaperclipIcon size={16} />
      </button>
      <input
        ref={picker}
        className="chat-picker"
        type="file"
        multiple
        hidden
        aria-label={t('Files to attach')}
        onChange={(event) => {
          attach([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
    </>
  );
}

/** The field with its buttons. */
function Form({ conversation, tileTitle, standing, composing, attaching, field, waits }: Omit<Props, 'error'> & { waits: boolean }) {
  const { blocked } = standing;
  const { text, type, send, isSending, voice } = composing;
  const { files, attach } = attaching;
  const mode = conversationMode(conversation);
  const placeholder = usePlaceholder(mode, tileTitle, standing);
  const isUploading = files.some(({ state }) => state === 'uploading');
  const hasFailed = files.some(({ state }) => state === 'failed');
  const onKeyDown = (event: KeyboardEvent) => {
    // Tab completes the first command that fits what was typed.
    const first = COMMAND.test(text) ? commandsFor(text)[0]?.name : undefined;
    if (event.key === 'Tab' && !event.shiftKey && first && first !== text) {
      event.preventDefault();
      composing.change(written(first));
    } else if (event.key === 'Enter' && !event.shiftKey && !isOfInputMethod(event.nativeEvent)) {
      event.preventDefault();
      send();
    }
  };
  return (
    <form
      className="chat-composer"
      // The message stays in the field's place, shown as sent, while it waits for the workspace.
      data-waiting={waits ? '' : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <Attach attaching={attaching} standing={standing} />
      <textarea
        ref={field.ref}
        className="chat-input"
        aria-label={tileTitle !== null ? t('Message in the chat of {title}', { title: tileTitle }) : mode === 'assistant' ? t('Message to the assistant') : t('Message to the builder')}
        placeholder={placeholder}
        rows={1}
        maxLength={TEXT_MAX}
        value={text}
        disabled={blocked}
        onChange={(event) => {
          type(event.target.value);
          fit(event.target);
        }}
        onPaste={(event) => {
          // A picture (or any file) pasted is attached; pasted text stays text.
          const pasted = [...event.clipboardData.files];
          if (pasted.length === 0) return;
          event.preventDefault();
          attach(pasted);
        }}
        onKeyDown={onKeyDown}
      />
      {voice.offered && <MicrophoneButton voice={voice} disabled={blocked} />}
      <button
        type="submit"
        className="chat-send"
        aria-label={t('Send')}
        title={isUploading ? t('Waiting for the files to arrive') : hasFailed ? t('Remove the files that couldn’t be attached first') : undefined}
        disabled={blocked || isSending || isUploading || hasFailed || (!text.trim() && files.length === 0)}
      >
        {isSending ? <SpinnerIcon size={14} /> : <SendIcon size={15} />}
      </button>
    </form>
  );
}

export function Composer({ error, ...of }: Props) {
  const { conversation, standing, composing, attaching, field } = of;
  const { text, voice, change } = composing;
  const mode = conversationMode(conversation);
  const outgoing = useHeld(outbox)[conversation];
  const { views, queued: inMode } = useHeld(conversations);
  const queued = views[conversation] ? inMode[mode] : 0;
  // The message on its way waits for the workspace's wake: the hub holds it until the runner is there.
  const waitsForWake = outgoing?.waiting === null && standing.waking;
  return (
    <>
      <Commands
        typed={text}
        onPick={(command) => {
          change(command);
          field.focus();
        }}
      />
      {attaching.files.length > 0 && (
        <ul className="chat-files" aria-label={t('Files attached to the message')}>
          {attaching.files.map((file) => (
            <OneFile key={file.key} file={file} onRemove={() => attaching.remove([file.key])} />
          ))}
        </ul>
      )}
      {voice.isOn && <VoiceLine voice={voice} />}
      {attaching.error && (
        <p className="form-error chat-attach-error" role="alert">
          {attaching.error}
        </p>
      )}
      <Form {...of} waits={waitsForWake} />
      {error ? (
        <p className="form-error chat-error" role="alert">
          {error}
        </p>
      ) : outgoing?.waiting ? (
        <p className="chat-waiting" role="status">
          <SpinnerIcon size={12} />
          {waitingFor(outgoing.waiting)}
        </p>
      ) : (
        waitsForWake && (
          <p className="chat-waiting" role="status" data-testid="chat-waiting-wake">
            <SpinnerIcon size={12} />
            {t('Waiting for your AI… Your message goes as soon as it is awake.')}
          </p>
        )
      )}
      {/* Only what matters now: a long text's length, and messages that wait for a run. */}
      {(text.length > TEXT_MAX - 1000 || queued > 0) && (
        <p className="chat-hint">
          <Facts
            of={[
              text.length > TEXT_MAX - 1000 && `${formatNumber(text.length)} / ${formatNumber(TEXT_MAX)}`,
              queued > 0 &&
                (mode === 'assistant'
                  ? t('{n} waiting in the assistant’s chats (the board’s and the tile chats)|{n} waiting in the assistant’s chats (the board’s and the tile chats)', { n: queued })
                  : t('{n} waiting|{n} waiting', { n: queued })),
            ]}
          />
        </p>
      )}
    </>
  );
}
