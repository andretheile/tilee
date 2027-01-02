// One conversation: what was said, with what stands under it, and where the person writes. A run shows its answer as it is
// written; with no workspace, no AI or no sign-in the chat says why and what to do.

import { Fragment, useState, type DragEvent } from 'react';
import { PaperclipIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import type { ChatDockOptions } from '../parts/to-chat.ts';
import { errorSentence, type ChatMessage, type Conversation } from '../server/index.ts';
import { conversationMode } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';
import { lastOfRuns, newestAnswer, passedRequest, passedText, waitingIn } from './answers.ts';
import { useShownBoard } from './around.ts';
import type { Attachments } from './attachments.ts';
import { ChatTopics } from './ChatTopics.tsx';
import { Composer } from './Composer.tsx';
import { beginAnew, conversations, stop, type ChatView } from './conversations.ts';
import { EmptyLog } from './EmptyLog.tsx';
import { LiveRun } from './LiveRun.tsx';
import { Message } from './Message.tsx';
import { Notice, type NoticeOffers } from './Notice.tsx';
import './OwnCards.tsx';
import { sendErrorText } from './send-words.ts';
import { outbox, send } from './sending.ts';
import { choose, isInView, shown } from './shown.ts';
import { StandingLine } from './StandingLine.tsx';
import { Cards, NextSteps } from './UnderAnswer.tsx';
import { useAsking, type Asking } from './use-asking.ts';
import { useAttaching } from './use-attaching.ts';
import { useComposing } from './use-composing.ts';
import { useField, type Field } from './use-field.ts';
import { useFollow, type Follow } from '../parts/use-follow.ts';
import { useNoticeOffers } from './use-notice-offers.ts';
import { useResume } from './use-resume.ts';
import { useStanding, type Standing } from './use-standing.ts';

const NO_MESSAGES: readonly ChatMessage[] = [];

export interface ConversationProps extends Pick<ChatDockOptions, 'onAgents' | 'onInternet' | 'onFirstSteps'> {
  conversation: Conversation;
  /** The tile's title when this is the chat of a tile. */
  tileTitle: string | null;
  attachments: Attachments;
  /** The chat was open already when this part of it came: what had the focus as it opened. Else null. */
  lateSince: Element | null;
  onClose: () => void;
}

/** What a tile is called in the page's language; its name where the board has none of it. */
function useTitles(): (tile: string) => string {
  const board = useShownBoard();
  return (tile) => shownTitle(board?.widgets[tile]?.manifest) ?? tile;
}

/** Files dropped anywhere on the conversation are attached to the message. */
function useDrop(blocked: boolean, attach: (files: readonly File[]) => void) {
  const [isOver, setOver] = useState(false);
  const takes = (event: DragEvent) => !blocked && event.dataTransfer.types.includes('Files');
  return {
    isOver,
    takes: {
      onDragOver: (event: DragEvent) => {
        if (!takes(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setOver(true);
      },
      onDragLeave: (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event: DragEvent) => {
        if (!takes(event)) return;
        event.preventDefault();
        setOver(false);
        attach([...event.dataTransfer.files]);
      },
    },
  };
}

interface SaidProps {
  conversation: Conversation;
  view: ChatView;
  standing: Standing;
  asking: Asking;
  follow: Follow;
  field: Field;
  offersOf: (message: ChatMessage) => NoticeOffers;
  /** Puts a text into the input, as it is. */
  onSuggest: (text: string) => void;
  onClose: () => void;
}

/** Everything that was said, the oldest first, and what stands under it. */
function Said({ conversation, view, standing: { blocked }, asking, follow, field, offersOf, onSuggest, onClose }: SaidProps) {
  const { noBuilder } = session.use();
  const titleOf = useTitles();
  const { builder } = useHeld(conversations).views;
  const isOnItsWay = useHeld(outbox)[conversation] !== undefined;
  const { messages, run } = view;
  const waiting = waitingIn(view);
  const lastOfRun = lastOfRuns(messages);
  const newest = run || isOnItsWay ? null : newestAnswer(messages);
  const passedOn = new Set(builder?.messages.flatMap(({ role, text }) => (role === 'user' ? (passedRequest(text) ?? []) : [])));
  const passOn = (request: string) =>
    asking.attempt(async () => {
      await send(passedText(request), 'builder');
      choose('builder');
    });
  const sendNext = async (text: string) => {
    if (await asking.attempt(() => send(text, conversation))) follow.atEnd.current = true;
  };
  const anew = async () => {
    if (await asking.attempt(() => beginAnew(conversation), errorSentence)) field.focus();
  };
  return messages.map((message) => {
    const { id, role, suggestion } = message;
    const of = { message, messages, titleOf };
    const canPassOn = suggestion && conversationMode(conversation) === 'assistant' && !noBuilder;
    return (
      <Fragment key={id}>
        {role === 'notice' ? (
          <Notice message={message} offers={offersOf(message)} onSuggest={onSuggest} />
        ) : (
          <Message
            message={message}
            waits={waiting.has(id)}
            isPassedOn={suggestion ? passedOn.has(suggestion.request) : false}
            onPassOn={canPassOn ? () => void passOn(suggestion.request) : null}
          />
        )}
        <Cards {...of} isLastOfRun={message.run !== null && lastOfRun.get(message.run) === id} onClose={onClose} />
        {role === 'agent' && (
          <NextSteps {...of} isNewest={newest?.message.id === id} isLong={newest?.isLong === true} blocked={blocked} onSend={(text) => void sendNext(text)} onBeginAnew={() => void anew()} />
        )}
      </Fragment>
    );
  });
}

export function ConversationView({ conversation, tileTitle, attachments, lateSince, onAgents, onInternet, onFirstSteps, onClose }: ConversationProps) {
  const mode = conversationMode(conversation);
  const { views, error: notLoaded } = useHeld(conversations);
  const view = views[conversation] ?? null;
  const messages = view?.messages ?? NO_MESSAGES;
  const run = view?.run ?? null;
  const standing = useStanding(view);
  const { status, blocked, named, label } = standing;

  const follow = useFollow([view?.messages.length, run?.text, run?.activity.length, run?.id]);
  const field = useField(conversation, standing, lateSince);
  const attaching = useAttaching(conversation, attachments, standing);
  const asking = useAsking(conversation, named);
  const composing = useComposing({ conversation, view, standing, attaching, asking, field, follow });
  const resume = useResume(standing.active, asking);
  const offersOf = useNoticeOffers({ conversation, messages, standing, asking, composing, field, follow, onAgents, onInternet, onResume: resume.run });
  const { isOver, takes } = useDrop(blocked, attaching.attach);
  const { message: toShow } = useHeld(shown);
  const titleOf = useTitles();

  const suggest = (text: string) => {
    composing.change(text);
    field.focus();
  };
  const said = () => {
    if (!view) return notLoaded !== null ? <p className="chat-empty">{errorSentence(notLoaded)}</p> : <LoadingRows />;
    if (messages.length === 0 && !run) return <EmptyLog mode={mode} tileTitle={tileTitle} status={status} onSuggest={suggest} />;
    return <Said {...{ conversation, view, standing, asking, follow, field, offersOf, onClose }} onSuggest={suggest} />;
  };
  return (
    <div className="chat-view" id={`chat-view-${mode}`} role="tabpanel" aria-labelledby={`chat-tab-${mode}`} data-dropping={isOver ? '' : undefined} {...takes}>
      {isOver && (
        <div className="chat-drop" aria-hidden="true">
          <PaperclipIcon size={18} />
          <span>{t('Drop files here to attach them')}</span>
        </div>
      )}
      <ChatTopics follow={follow} messages={messages} onNewest={field.focus} show={toShow?.conversation === conversation ? toShow.id : null} onShown={isInView}>
        <div
          className="chat-log"
          ref={follow.log}
          role="log"
          aria-live="polite"
          aria-label={tileTitle !== null ? t('Chat of the tile {title}', { title: tileTitle }) : mode === 'assistant' ? t('Conversation with the assistant') : t('Conversation with the builder')}
          onScroll={follow.onScroll}
        >
          {said()}
          {run && (
            <LiveRun
              run={run}
              isStopping={view?.stopping === run.id}
              onStop={() => void asking.attempt(() => stop(run), (failure) => sendErrorText(failure, label))}
              titleOf={titleOf}
            />
          )}
        </div>
      </ChatTopics>
      <footer className="chat-foot">
        <StandingLine standing={standing} resume={resume} onAgents={onAgents} onFirstSteps={onFirstSteps} />
        <Composer conversation={conversation} tileTitle={tileTitle} standing={standing} composing={composing} attaching={attaching} field={field} error={asking.error} />
      </footer>
    </div>
  );
}
