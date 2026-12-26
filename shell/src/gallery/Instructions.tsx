// The instructions for the assistant that come with a tile, before the person says yes to them: at a take, and what an
// update does to them.

import { useId } from 'react';
import { formatNumber, t } from '../i18n/index.ts';
import { AlertIcon } from '../parts/icons.tsx';
import { lineDiff } from '../rules/line-diff.ts';
import { ShownText } from '../parts/ShownText.tsx';
import type { TileUpdatePlaybook } from '../server/index.ts';

const reachSentence = () =>
  t('Your assistant follows them for this tile, within its own rules, with what it reaches: your connected services, the web as far as you allow it, messages to your phone, every tile’s data and its notes. They cannot widen any of that.');

interface Following {
  /** Whether the box is ticked that lets the assistant follow them: never by itself. */
  follow: boolean;
  onFollow: (follow: boolean) => void;
}

/** `without`: what a tile comes to without the tick. */
function FollowBox({ follow, onFollow, without }: Following & { without: string }) {
  return (
    <>
      <label className="offer-consent-choice" data-testid="playbook-follow">
        <input type="checkbox" checked={follow} onChange={(event) => onFollow(event.target.checked)} />
        <span>{t('Let my assistant follow these instructions.')}</span>
      </label>
      {!follow && <p className="field-hint">{without}</p>}
    </>
  );
}

function WholeText({ text, testId }: { text: string; testId: string }) {
  return (
    <pre className="code-file-text playbook-text" tabIndex={0} aria-label={t('Instructions for your assistant')} data-testid={testId}>
      <ShownText text={text} />
    </pre>
  );
}

/** Those of an idea at a take: where they come from, what they reach, their whole text as plain text, and the box. */
export function TakeInstructions({ text, version, ...following }: { text: string; version: number } & Following) {
  return (
    <section className="dialog-part take-instructions" aria-labelledby="take-instructions" data-testid="take-instructions">
      <h3 id="take-instructions" className="dialog-part-title">
        {t('Instructions for your assistant')}
      </h3>
      <p className="share-hint">{t('From the gallery shared with everyone, reviewed there, version {version}.', { version })}</p>
      <p className="share-hint">{reachSentence()}</p>
      <WholeText text={text} testId="take-instructions-text" />
      <FollowBox {...following} without={t('Without the tick the tile comes with them switched off; you can switch them on later in its menu.')} />
    </section>
  );
}

function changeSentence({ change, editedByBuilder }: TileUpdatePlaybook): string {
  switch (change) {
    case 'added':
      return t('This version brings instructions for your assistant, from the gallery shared with everyone, reviewed there.');
    case 'changed':
      return t('This version changes the instructions for your assistant, from the gallery shared with everyone, reviewed there. First what changes, then the whole new text.');
    case 'removed':
      return editedByBuilder
        ? t('This version has no instructions for your assistant any more. Your builder changed the ones you have, so they stay, as your own.')
        : t('This version has no instructions for your assistant any more: the update takes them out.');
    default:
      return t('Its project changes, and the instructions for your assistant act through it: say again whether your assistant follows them.');
  }
}

/** What the update changes in them, line by line from the text in force (or kept while off). */
function Diff({ before, after }: { before: string; after: string }) {
  return (
    <pre className="code-file-text playbook-text playbook-diff" tabIndex={0} aria-label={t('What changes in the instructions')} data-testid="update-playbook-diff">
      {lineDiff(before, after).map((line, index) => (
        <span key={index} className="playbook-diff-line" data-kind={line.kind}>
          <span className="playbook-diff-mark" aria-label={line.kind === 'added' ? t('new line') : line.kind === 'removed' ? t('line taken out') : undefined}>
            {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
          </span>
          <ShownText text={line.text} />
        </span>
      ))}
    </pre>
  );
}

/** What an update does to those of the tile: in words, what changes in them, the whole new text, and the box when the person's word is asked. */
export function UpdateInstructions({ playbook, version, ...following }: { playbook: TileUpdatePlaybook; version: number | null } & Following) {
  const headingId = useId();
  const { change, before, after, asked } = playbook;
  return (
    <section className="dialog-part" aria-labelledby={headingId} data-testid="update-playbook" data-change={change ?? 'reask'}>
      <h3 id={headingId} className="dialog-part-title">
        {t('Instructions for your assistant')}
      </h3>
      <p className="share-hint">{changeSentence(playbook)}</p>
      {playbook.editedByBuilder && change !== 'removed' && (
        <p className="panel-notice" data-tone="danger" role="note" data-testid="update-playbook-edited">
          <AlertIcon size={14} />
          <span>{t('Your builder changed the instructions you have, or wrote them: they are your own. The update replaces them with the gallery’s text; the tile’s history keeps them.')}</span>
        </p>
      )}
      {asked && <p className="share-hint">{reachSentence()}</p>}
      {before !== null && after !== null && before !== after && <Diff before={before} after={after} />}
      {after !== null && (
        <>
          <p className="share-hint">{version !== null ? t('The whole new text, version {version}:', { version: formatNumber(version) }) : t('The whole new text:')}</p>
          <WholeText text={after} testId="update-playbook-text" />
        </>
      )}
      {asked && <FollowBox {...following} without={t('Without the tick the tile is updated and the instructions come switched off; you can switch them on later in its menu.')} />}
    </section>
  );
}
