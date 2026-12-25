// The short help, at /help: every part in a few lines, in groups, each with its address there (/help#agent) and the way
// to its own page (Documentation.tsx).

import type { ReactNode } from 'react';
import { BackIcon, BoardMark } from '../components/icons.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { linkTo } from '../hooks.ts';
import { HELP_GROUPS } from '../i18n/help/parts.ts';
import type { HelpFacts, HelpText } from '../i18n/help/writing.ts';
import { t } from '../i18n/index.ts';
import { OperatorTexts } from './OperatorTexts.tsx';

/** `text` is null until it is there; `waiting` stands in its place, and `search` over it. */
export function ShortHelp({ text, facts, base, brand, search, waiting }: { text: HelpText | null; facts: HelpFacts; base: string; brand: string; search: ReactNode; waiting: ReactNode }) {
  return (
    <main className="help-card" data-testid="help" data-loaded={text ? '' : undefined}>
      {/* The way back at the top, as the gallery has it: to the board, or to signing in. */}
      <a className="back-link help-back-link" href="/" onClick={linkTo('/')}>
        <BackIcon size={14} />
        <span>{t('Back')}</span>
      </a>
      <header className="help-head">
        <span className="auth-mark" aria-hidden="true">
          <BoardMark size={22} />
        </span>
        <p className="help-app">{brand}</p>
        <h1 className="auth-title">{t('Help')}</h1>
        {/* A space holds the line's height until the text is there, so that the card does not jump. */}
        <p className="auth-lead">{text?.lead ?? '\u00a0'}</p>
      </header>
      {waiting}
      {search}
      {text && <Overview text={text} facts={facts} base={base} />}
    </main>
  );
}

/** The short help: the parts in their groups, each in a few lines with the way to its page. */
function Overview({ text, facts, base }: { text: HelpText; facts: HelpFacts; base: string }) {
  const groups = HELP_GROUPS.map((group) => (
    <section key={group.id} className="help-group" aria-labelledby={`help-group-${group.id}`} data-group={group.id}>
      <h2 id={`help-group-${group.id}`} className="help-group-title" tabIndex={-1}>
        {text.groups[group.id]}
      </h2>
      <div className="help-parts">
        {group.parts.map((id) => {
          const { title, short } = text.parts[id];
          const page = `${base}/${id}`;
          return (
            <section key={id} className="help-part" aria-labelledby={id} data-part={id}>
              <h3 id={id} className="help-part-title" tabIndex={-1}>
                {title}
              </h3>
              <Markdown text={short} />
              {id === 'more-help' && <OperatorTexts imprint={facts.imprint === true} privacy={facts.privacy === true} />}
              <a className="auth-link help-more" href={page} onClick={linkTo(page)} aria-label={t('Read more: {topic}', { topic: title })} data-testid="help-more">
                {t('Read more')}
              </a>
            </section>
          );
        })}
      </div>
    </section>
  ));
  return (
    <>
      {/* On a narrow screen, where the parts stand below one another (styles.css): the way to each group. */}
      <nav className="help-jump" aria-label={t('Contents')} data-testid="help-jump">
        {HELP_GROUPS.map((group) => (
          <a key={group.id} href={`#help-group-${group.id}`}>
            {text.groups[group.id]}
          </a>
        ))}
      </nav>
      {groups}
    </>
  );
}
