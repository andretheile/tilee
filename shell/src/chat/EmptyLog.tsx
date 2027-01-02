// A conversation in which nothing was said yet: whom one talks to, and first requests, which go into the input as they are.

import type { ReactNode } from 'react';
import { session } from '../entry/index.ts';
import { linkTo } from '../parts/hooks.ts';
import { noBuilderSentence } from '../i18n/errors.ts';
import { t } from '../i18n/index.ts';
import type { ChatMode } from '../shared/index.ts';
import { Suggests } from './Suggests.tsx';
import type { ChatStatus } from './use-standing.ts';

interface Props {
  mode: ChatMode;
  tileTitle: string | null;
  status: ChatStatus;
  onSuggest: (text: string) => void;
}

export function EmptyLog({ mode, tileTitle, status, onSuggest }: Props) {
  const { onHub, noBuilder } = session.use();
  const says = (title: string, more?: ReactNode) => (
    <>
      <p className="chat-empty-title">{title}</p>
      {more}
    </>
  );
  const suggests = (...words: string[]) => (status === 'ready' || status === 'getting-ready') && <Suggests words={words} onPick={onSuggest} />;
  const what = () => {
    if (tileTitle !== null) return says(t('Ask about {title}', { title: tileTitle }));
    if (mode === 'builder') {
      return onHub
        ? says(t('What the builder does'), <p>{t('It builds and changes your tiles and how your board looks.')}</p>)
        : says(t('Ask the builder for something'), suggests(t('A list of what’s in the freezer'), t('Whose turn it is to bring cake'), t('Make the colours warmer')));
    }
    if (onHub) return says(t('What the assistant does'), <p>{t('It answers questions about your tiles and your day, and fills things in for you.')}</p>);
    return says(t('Ask about your day'), noBuilder ? <p data-testid="no-builder">{noBuilderSentence()}</p> : suggests(t('What is on my list today?'), t('Show the weather in Today until this evening')));
  };
  return (
    <div className="chat-empty">
      {what()}
      {mode === 'builder' && (
        <p className="chat-empty-gallery">
          <a href="/gallery" onClick={linkTo('/gallery')}>
            {t('Open the gallery')}
          </a>
        </p>
      )}
    </div>
  );
}
