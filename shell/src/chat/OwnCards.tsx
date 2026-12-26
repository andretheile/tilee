// What stands under an answer besides the cards that other areas bring (cards.ts): the settings that a run asked for, looks
// that it made, and tiles of the gallery that it found, or made ready for others.

import { session } from '../entry/index.ts';
import { ChatLook, triedLook, tryLook } from '../look/index.ts';
import { useShownBoard } from './around.ts';
import { isLastWith, requestOf } from './answers.ts';
import { AskedPages, AskedSettings } from './AskedSettings.tsx';
import { FoundTiles, PreparedCopy, underAnswer, type OfAnswer } from './cards.ts';
import { isWholeScreen } from './use-opening.ts';

/** What the builder found in the gallery. The latest answer with cards alone has live previews. */
function Found({ message: { id, run, offers = [] }, messages }: OfAnswer) {
  if (session.use().noBuilder || offers.length === 0) return null;
  const isLatest = messages.findLast((message) => message.offers?.length)?.id === id;
  return <FoundTiles run={run ?? id} offers={offers} original={requestOf(messages, run)} live={isLatest} />;
}

/** A look of the person's own has its card under the latest answer that made or changed it. */
function Looks({ message, messages, onClose }: OfAnswer) {
  const board = useShownBoard();
  const trying = triedLook.use();
  const looks = board?.looks?.filter(({ name }) => message.looks?.includes(name) && isLastWith(messages, message, (of) => of.looks, name)) ?? [];
  if (!board || looks.length === 0) return null;
  // Where the chat is the whole screen it closes, so that the board shows in the look.
  const tryIt = (name: string | null) => {
    tryLook(name);
    if (name !== null && isWholeScreen()) onClose();
  };
  return (
    <div className="chat-proposals" data-run={message.run}>
      {looks.map((look) => (
        <ChatLook key={look.name} look={look} theme={board.theme} trying={trying === look.name} onTry={tryIt} />
      ))}
    </div>
  );
}

/** The copies of tiles for others that the run made. */
function Copies({ message, messages, titleOf }: OfAnswer) {
  if (session.use().noBuilder) return null;
  return message.prepared?.map((name) => <PreparedCopy key={name} name={name} title={titleOf(name)} latest={isLastWith(messages, message, (of) => of.prepared, name)} />);
}

underAnswer.add({ at: 'settings', OfAnswer: AskedSettings });
underAnswer.add({ at: 'pages', OfAnswer: AskedPages });
underAnswer.add({ at: 'found', OfAnswer: Found });
underAnswer.add({ at: 'looks', OfAnswer: Looks });
underAnswer.add({ at: 'copies', OfAnswer: Copies });
