// Texts to put into the message, as they are; nothing is sent by itself.

import { t } from '../i18n/index.ts';

export function Suggests({ words, onPick }: { words: readonly string[]; onPick: (words: string) => void }) {
  return (
    <div className="chat-suggests" role="group" aria-label={t('Suggestions: put one into your message')}>
      {words.map((one) => (
        <button key={one} type="button" className="chat-suggest" onClick={() => onPick(one)}>
          {one}
        </button>
      ))}
    </div>
  );
}
