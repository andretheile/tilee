// A tile's copy for others under a builder's answer. A run that made or changed a copy (`message.prepared`) has the copy's
// next step under its answer: the path of the tile's Share dialog (CopyPath, the one implementation of it), as it is now,
// so that an answer from long ago shows what was done since and never a button for something that is over. Only the latest
// answer with a copy of a tile has it; an older one says in one line that a later one has.
//
// A run that changed a tile which is in this server's gallery (`message.changedOffered`) has one quiet line in the row of
// next steps under its answer while the tile's copy is older than the answer: the tile is in the gallery as version N and
// has changed since, and "Make a new copy" sends the builder the message the dialog's button sends. Nothing is made
// without that press: a copy costs a run.
//
// A run that made one tile of the person's and its newer version (`message.merged`) has a line there too, as long as that
// tile waits for the person: they look at it and take it in the window of the update.

import { useState } from 'react';
import { ExpandIcon, SpinnerIcon, WrenchIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { useAnswer } from '../parts/use-answer.ts';
import { copyOutdated, copyStanding, useCopyAsk } from './copies.ts';
import { useCopyNews, useLibraryNews } from './news.ts';
import { prepareRequest } from './requests.ts';
import { CopyPath } from './ShareCopies.tsx';
import { Failed } from './Stage.tsx';
import { useSurroundings } from './surroundings.ts';
import { TileUpdateDialog } from './TileUpdate.tsx';

/** The copy of one tile under the answer of the run that made it. `latest`: no later answer has a copy of this tile. */
export function ChatCopy({ name, title, latest }: { name: string; title: string; latest: boolean }) {
  if (!latest) {
    return (
      <p className="chat-copy-later" data-widget={name}>
        {t('A later answer has the newer copy of “{title}”.', { title })}
      </p>
    );
  }
  return (
    <section className="chat-copy" data-widget={name} aria-label={t('Copy of “{title}” for others', { title })}>
      <p className="chat-copy-title">{t('Copy of “{title}” for others', { title })}</p>
      <CopyPath tile={name} title={title} place="chat" />
    </section>
  );
}

/** The hint under a builder's answer (of the time `at`) that changed a tile which is in this server's gallery. */
export function ChangedHint({ name, title, at }: { name: string; title: string; at: string }) {
  const ask = useCopyAsk(name);
  const { value: standing, error } = useAnswer(() => copyStanding(name), [name, useLibraryNews(), useCopyNews(name)]);
  const entry = standing?.entry;
  if (error || !entry || entry.removed || !copyOutdated(at, standing.preparedAt, entry.offeredAt)) return null;
  return (
    <div className="chat-next-hint" data-testid="changed-hint" data-widget={name}>
      <p className="chat-next-note">{t('“{title}” is in the gallery as version {version} and has changed since.', { title, version: entry.version })}</p>
      {ask.working ? (
        <p className="chat-next-note" role="status">
          <SpinnerIcon size={12} /> {t('The builder is making the copy.')}
        </p>
      ) : (
        <button type="button" className="chat-suggest" onClick={() => ask.ask(prepareRequest(name))}>
          <WrenchIcon size={13} /> {t('Make a new copy')}
        </button>
      )}
      <Failed>{ask.error}</Failed>
    </div>
  );
}

/** The hint under the latest answer that made one tile of the person's and its newer version. */
export function MergedHint({ name, title }: { name: string; title: string }) {
  const { board } = useSurroundings();
  const [open, setOpen] = useState(false);
  // On the board already, or nothing is newer any more.
  if (!open && !board.widgets[name]?.update) return null;
  return (
    <div className="chat-next-hint" data-testid="merged-hint" data-widget={name}>
      <p className="chat-next-note">{t('“{title}” has your changes and the new version in it now. It goes on your board when you say so.', { title })}</p>
      <button type="button" className="chat-suggest" onClick={() => setOpen(true)}>
        <ExpandIcon size={13} /> {t('Look at it')}
      </button>
      {open && <TileUpdateDialog widget={name} title={title} onClose={() => setOpen(false)} />}
    </div>
  );
}
