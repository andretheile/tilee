// An agent's answer or a notice, formatted: parsed
// Markdown as React elements (markdown-render.ts), never HTML. Code blocks scroll and have a copy
// button.

import { memo, useRef, useState } from 'react';
import { t, useLanguage } from '../i18n/index.ts';
import { renderMarkdown, type CodeBlockProps } from '../markdown-render.ts';
import { CheckIcon, CopyIcon } from './icons.tsx';

function CodeBlock({ lang, text }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // No clipboard here (plain http): select the code, so that the user can copy it.
      const pre = preRef.current;
      const selection = window.getSelection();
      if (pre && selection) {
        const range = document.createRange();
        range.selectNodeContents(pre);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="md-codeblock">
      <div className="md-codebar">
        <span className="md-lang">{lang}</span>
        <button type="button" className="md-copy" aria-label={copied ? t('Copied') : t('Copy code')} title={t('Copy')} onClick={() => void copy()}>
          {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
          <span>{copied ? t('Copied') : t('Copy')}</span>
        </button>
      </div>
      <pre ref={preRef} className="md-pre">
        <code>{text}</code>
      </pre>
    </div>
  );
}

const CARET = <span className="chat-caret" aria-hidden="true" />;

/**
 * Formats `text`; the same text gives the same elements, so a re-render changes nothing. `writing`:
 * the text is still being written, and a caret stands at its end. `topHeading`: the element of its
 * first-level headings, where the text stands right under a page's own heading (2).
 */
export const Markdown = memo(function Markdown({ text, writing = false, topHeading }: { text: string; writing?: boolean; topHeading?: number }) {
  // Kept from rendering again by memo, so it listens to the page's language itself.
  useLanguage();
  return <div className="md">{renderMarkdown(text, { CodeBlock, topHeading, end: writing ? CARET : null })}</div>;
});
