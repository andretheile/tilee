// One question "To check" (ToCheck.tsx), as the person sees it.

import { useId } from 'react';
import { ChatIcon, CheckIcon, TrashIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import type { CheckedNote, NoteCheckReason } from '../server/index.ts';
import type { Question } from './checks.ts';
import { useSurroundings } from './surroundings.ts';
import { dayText, sourceText } from './words.ts';

const QUESTIONS: Record<NoteCheckReason, (page: boolean) => string> = {
  clash: () => t('Two notes disagree. Which one is right?'),
  over: (page) => (page ? t('This page seems to be over. Delete it?') : t('This seems to be over. Delete it?')),
  same: () => t('Two pages seem to be about the same thing.'),
  other: () => t('Somebody else wrote this. Is it right?'),
};

interface AskOneProps {
  question: Question;
  whose: string | null;
  busy: boolean;
  error: string | null;
  onOpen: (path: string) => void;
  onRemove: (note: CheckedNote) => void;
  onConfirm: (note: CheckedNote) => void;
  onKeep: () => void;
  onJoin: () => void;
}

/** One question, with what it is about and its answers. */
export function AskOne({ question, whose, busy, error, onOpen, onRemove, onConfirm, onKeep, onJoin }: AskOneProps) {
  const heading = useId();
  const { why, notes, says } = question;
  const [first] = notes as [CheckedNote];
  const pages = notes.filter((note, index) => notes.findIndex(({ path }) => path === note.path) === index);
  return (
    <div className="to-check-ask" role="group" aria-labelledby={heading}>
      <p className="to-check-question" id={heading}>
        {QUESTIONS[why](first.fact === null)}
      </p>
      {why === 'clash' ? (
        <>
          <div className="to-check-both">
            {notes.map((note, index) => (
              <button key={note.sha} type="button" className="to-check-choice" disabled={busy} onClick={() => onRemove(notes[1 - index]!)}>
                <CheckedText note={note} />
              </button>
            ))}
          </div>
          <p className="field-hint">{t('Press the one that is right. The other one is deleted.')}</p>
        </>
      ) : (
        first.fact && <CheckedText note={first} />
      )}
      {says && (
        <p className="field-hint" dir="auto">
          {t('Your assistant: “{says}”', { says })}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="to-check-foot">
        <span className="knows-links">
          {pages.map((page) => (
            <button key={page.path} type="button" className="knows-link" title={t('Show this page')} onClick={() => onOpen(page.path)}>
              <bdi>{page.title}</bdi>
            </button>
          ))}
          {whose !== null && <span className="knows-entry-meta">{whose}</span>}
        </span>
        <Answers question={question} busy={busy} onRemove={onRemove} onConfirm={onConfirm} onKeep={onKeep} onJoin={onJoin} />
      </div>
    </div>
  );
}

/** What the person can answer, in the question's foot; which of two notes is right is said by pressing it above. */
function Answers({ question: { why, notes }, busy, onRemove, onConfirm, onKeep, onJoin }: Pick<AskOneProps, 'question' | 'busy' | 'onRemove' | 'onConfirm' | 'onKeep' | 'onJoin'>) {
  const [first] = notes as [CheckedNote];
  return (
    <span className="to-check-answers">
      {why === 'other' && (
        <button type="button" className="button button-small" disabled={busy} onClick={() => onConfirm(first)}>
          <CheckIcon size={12} /> {t('That is right')}
        </button>
      )}
      {why === 'same' && (
        <button type="button" className="button button-small" disabled={busy} onClick={onJoin}>
          <ChatIcon size={12} /> {t('Put them together')}
        </button>
      )}
      {(why === 'over' || why === 'other') && (
        <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => onRemove(first)}>
          <TrashIcon size={12} /> {t('Delete')}
        </button>
      )}
      {why !== 'other' && (
        <button type="button" className="button button-small" disabled={busy} onClick={onKeep}>
          {why === 'clash' ? t('Both are right') : why === 'same' ? t('They are different') : t('Keep it')}
        </button>
      )}
    </span>
  );
}

/** The words of a note, and below them where it comes from and its day. */
function CheckedText({ note: { fact, title } }: { note: CheckedNote }) {
  const around = useSurroundings();
  const meta = fact && [sourceText(fact, undefined, around), fact.date ? dayText(fact.date) : null].filter(Boolean).join(', ');
  return (
    <>
      <span className="knows-text" dir="auto">
        {fact?.text ?? title}
      </span>
      {meta && <span className="knows-entry-meta">{meta}</span>}
    </>
  );
}
