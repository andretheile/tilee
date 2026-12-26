// Beside the picture in the opened tile: the page in its middle, with all it is linked with. It is a page of an assistant's,
// to be corrected here, a note of the person's own, or a page that somebody shows them.

import type { ReactNode } from 'react';
import { Facts } from '../components/Facts.tsx';
import type { PageKind } from '../server/index.ts';
import { DoneNotice, type Done } from './Done.tsx';
import { useNews } from './hub.ts';
import { Links } from './Links.tsx';
import { NotePage } from './NotePage.tsx';
import { noteFacts, OwnNoteShown } from './OwnNote.tsx';
import { PageOfOthers } from './PageOfOthers.tsx';
import { pageKey, type KnownPage, type SetKey } from './pages.ts';
import { useSurroundings } from './surroundings.ts';
import type { Go, Notebook, Shown } from './way.ts';
import { nameOfAssistant, pageKind } from './words.ts';

interface PageBesideProps {
  shown: Shown;
  centre: KnownPage;
  /** Several assistants have pages: each page says whose it is. */
  several: boolean;
  notebook: Notebook | undefined;
  /** What was done here last, until the person has read it (`onDoneRead`). */
  done: { set: SetKey; done: Done } | null;
  onDone: (done: Done) => void;
  onDoneRead: () => void;
  onGo: Go;
  /** The person deleted the page. */
  onGone: () => void;
  onTile: (tile: string) => void;
  /** Below the page. */
  children: ReactNode;
}

export function PageBeside({ shown: { pages, all }, centre, several, notebook, done, onDone, onDoneRead, onGo, onGone, onTile, children }: PageBesideProps) {
  const around = useSurroundings();
  const news = useNews();
  const links = <Links pages={all} page={centre} onGo={onGo} onTile={onTile} />;
  const whose = (page: Pick<KnownPage, 'set'>) => (several ? nameOfAssistant(around, page.set) : null);
  return (
    <div className="memory-page">
      {done && <DoneNotice done={done.done} set={done.set} onDone={onDoneRead} />}
      {centre.of ? (
        <PageOfOthers key={centre.key} owner={centre.of} page={centre.path} links={links} own={[...pages.values()].sort((a, b) => a.title.localeCompare(b.title))} linked={centre.links.map((link) => link.to)} whose={whose} />
      ) : centre.kind === 'note' ? (
        <div className="knows-page">
          <div className="knows-page-head">
            <h3 dir="auto" tabIndex={-1}>
              {centre.title}
            </h3>
            <Facts className="knows-entry-meta" of={[pageKind('note'), ...noteFacts(centre.note!)]} />
          </div>
          <OwnNoteShown note={centre.note!} titled={false} onOpen={notebook!.onOpen} />
          {links}
        </div>
      ) : (
        <NotePage
          key={centre.key}
          set={centre.set}
          path={centre.path}
          beside={{ title: centre.title, kind: centre.kind as PageKind, whose: whose(centre), news, links, own: centre.note && notebook && <OwnNoteShown note={centre.note} titled onOpen={notebook.onOpen} /> }}
          onOpen={(path) => (path === null ? onGone() : onGo(pageKey(centre.set, path)))}
          onDone={onDone}
          // The chat stands beside the opened tile.
          onChat={(run) => around.showAnswer(run.conversation, run.message!)}
          onTile={onTile}
        />
      )}
      {children}
    </div>
  );
}
