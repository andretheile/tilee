import { useState } from 'react';
import { AlertIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { ShownText } from '../parts/ShownText.tsx';
import type { LibraryFile, LibraryProblem } from '../server/index.ts';
import { PLAYBOOK_FILE } from '../shared/index.ts';
import { sizeText } from '../i18n/sizes.ts';

/** The lines of a file as the hub counts them, so that a problem's number finds its line. */
export function linesOf(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

/** One file of a tile, as text with its line numbers; the lines with a problem marked. */
export function OfferFile({ file: { path, content }, problems: all }: { file: LibraryFile; problems: readonly LibraryProblem[] }) {
  const problems = all.filter((problem) => problem.file === path);
  const [open, setOpen] = useState(problems.length > 0);
  const marked = new Set(problems.map((problem) => problem.line));
  const size = new TextEncoder().encode(content).length;
  return (
    <details className="code-file" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-file={path}>
      <summary className="code-file-name">
        <code>{path}</code>
        {path === PLAYBOOK_FILE && <span className="code-file-label">{t('Instructions for the assistant')}</span>}
        <span className="code-file-size">{sizeText(size)}</span>
        {problems.length > 0 && (
          <span className="code-file-problems">
            <AlertIcon size={12} /> {t('{n} problem|{n} problems', { n: problems.length })}
          </span>
        )}
      </summary>
      {open && (
        <pre className={path === PLAYBOOK_FILE ? 'code-file-text code-lines playbook-lines' : 'code-file-text code-lines'} tabIndex={0} aria-label={path}>
          {linesOf(content).map((line, index) => (
            <span key={index} className="code-line" data-line={index + 1} data-problem={marked.has(index + 1) ? '' : undefined}>
              <ShownText text={line} />
              {'\n'}
            </span>
          ))}
        </pre>
      )}
    </details>
  );
}
