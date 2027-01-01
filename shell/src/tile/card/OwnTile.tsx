// A tile of the person's own: its page with everything that they can do for it.

import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { t } from '../../i18n/index.ts';
import { useAsksForKey } from '../../parts/asking.ts';
import { useHeld } from '../../parts/held.ts';
import type { BoardResponse, EmbedInfo, SiteInfo } from '../../server/index.ts';
import { hasOwnPage, type ThemeTokens } from '../../shared/index.ts';
import { usePaint } from '../../parts/paint.ts';
import { wall } from '../../parts/wall.ts';
import { useTileActions } from '../actions.ts';
import { putData, waitingTiles } from '../data.ts';
import { EmbedBody, EmbedNote } from '../Embed.tsx';
import { EmbedConsentDialog } from '../EmbedConsent.tsx';
import { useFit } from '../fit.ts';
import type { FrameDoes } from '../frame-talk.ts';
import { useLooked } from '../looked.ts';
import { shownTitle } from '../names.ts';
import { tellsNews } from '../news.ts';
import { SiteBody, siteProblems } from '../Site.tsx';
import { tileSource } from '../source.ts';
import { tasks } from '../tasks.ts';
import { useTileFiles } from '../TileFiles.tsx';
import { noteTrouble, reportError } from '../trouble.ts';
import { WidgetFrame } from '../WidgetFrame.tsx';
import { useSelfCollapse } from './collapse.ts';
import { useGraph } from './graph.tsx';
import { useOwnMenu } from './OwnMenu.tsx';
import { usePageTrouble, type PageTrouble } from './page-trouble.ts';
import { PeopleStep, tileQuestions, useAdded, type Added } from './places.ts';
import { RefreshProblem, type TileInfo } from './refresh.tsx';
import type { Standing } from './standing.ts';
import { ChangesWait, TileCard, type BodyFit } from './TileCard.tsx';
import { FaultNotice, TileError } from './TileError.tsx';
import { useUpkeep, type Upkeep } from './upkeep.tsx';
import { problemsFor, tileWrong } from './wrong.ts';

interface OwnTileProps {
  name: string;
  board: BoardResponse;
  info: TileInfo;
  tokens: ThemeTokens;
  at: Standing;
  /** The key of the folder it is in, on that folder's page. */
  folder: string | null;
  /** Opens the settings at Secrets, for a widget whose script misses one. */
  onSecrets?: () => void;
  /** Opens the settings at Projects, for a tile whose project is not there or failed, or at its project's card. */
  onProjects?: (project?: string) => void;
}

/** What stands in the place of its page, or that its page is shown. */
type Shows = 'page' | 'embed' | 'site' | 'stopped' | 'card' | 'unknown' | 'people';

function whatShows({ manifest, embed, people }: TileInfo, stopped: string | null, instead: Added['instead']): Shows {
  if (embed) return 'embed';
  if (manifest.kind === 'site') return 'site';
  if (stopped !== null) return 'stopped';
  if (instead === 'unknown') return 'unknown';
  if (instead) return 'card';
  // The owner is asked like the others, before the tile learns anything of them.
  return people?.answer === null ? 'people' : 'page';
}

export function OwnTile({ name, board, info, tokens: boardTokens, at, folder, onSecrets, onProjects }: OwnTileProps) {
  const { zone, folderCover, collapse, line } = at;
  const handle = board.user ?? '';
  const title = shownTitle(info.manifest);
  const collapsed = collapse?.collapsed === true;
  const article = useRef<HTMLElement>(null);
  const added = useAdded({ name, title, board, info, onProjects });
  const upkeep = useUpkeep(name, board, info);
  const questions = tileQuestions.useQuestions(name, title);
  const trouble = usePageTrouble(info.revision);
  useNoted(name, trouble);
  // A file for the assistant to read into the tile, chosen in its menu or dropped on it: on the owner's own
  // draft board, for a tile with contents of its own. A folder's cover is the folder's.
  const files = useTileFiles(board, name, folder, board.mode === 'server' && !wall && (board.view ?? 'draft') === 'draft' && hasOwnPage(info.manifest) && !folderCover);
  const shows = whatShows(info, trouble.stopped, added.instead);
  const framed = shows === 'page';
  const does = useDoes({ name, board, info, article, upkeep, added });
  const graph = useGraph(name, board, { opened: zone === 'full', framed, article });
  // A tile with a strip under its bar has something to tell the person: never collapsed by itself.
  const changesWait = useHeld(waitingTiles).includes(name);
  const telling = changesWait || upkeep.strip !== null || added.strips.length > 0 || Boolean(upkeep.alert);
  const { quiet, onEmpty } = useSelfCollapse(handle, name, collapse, framed && !telling && !questions.waits);
  const fit = fitOf(shows, info, board);
  const { paint, tokens } = usePaint(boardTokens, at.paintAs ?? name);
  const { ref: bodyRef, report } = useFit(handle, name, zone !== 'pinned' || fit !== 'frame' ? null : line === undefined ? 'band' : 'line');
  // A key it misses is asked for by its strip alone.
  const asksForKey = upkeep.strip?.kind === 'secrets' && !collapsed && line === undefined;
  useAsksForKey(name, asksForKey);
  useLooked(name, article, { shown: framed && !collapsed && line === undefined && tellsNews(board, name), opened: zone === 'full' });
  const wrong = tileWrong(board, name, useHeld(tasks), trouble.stopped !== null || trouble.threw !== null, asksForKey) || folderCover?.wrong === true;
  const notes = added.seenBy ? [...upkeep.notes, added.seenBy.note] : upkeep.notes;
  const barTitle = folderCover?.name ?? title;
  const { menu, windows } = useOwnMenu({ name, title, shownTitle: barTitle, board, info, at, notes, onRefresh: upkeep.command, onFile: files?.choose, onAsk: questions.onAsk && (() => questions.onAsk?.()), added });
  return (
    <TileCard
      name={name}
      at={at}
      title={title}
      paint={paint}
      state={trouble.stopped === null ? 'ok' : 'error'}
      data={{ 'data-refresh': upkeep.state, 'data-shared': added.seenBy ? '' : undefined }}
      articleRef={article}
      drag={files?.drag}
      field={files?.field}
      hint={notes.join('\n')}
      mark={wrong}
      quiet={quiet}
      menu={menu}
      marks={
        <>
          {info.embed && <EmbedNote embed={info.embed} />}
          {added.seenBy?.mark}
          {upkeep.status}
        </>
      }
      strips={<Strips title={title} upkeep={upkeep} of={added.strips} question={questions.strip} waits={changesWait} onSecrets={onSecrets} />}
      hasNews
      alert={upkeep.alert}
      fit={fit}
      bodyRef={bodyRef}
      windows={windows}
    >
      {framed ? (
        <WidgetFrame
          // A frame belongs to one tile: its widget is part of its identity, so another widget,
          // even with the same document, never gets this frame's address, data or first message.
          // Whether it knows its people is part of its identity too.
          key={`${name}:${board.view ?? 'draft'}:${info.revision}:${trouble.attempt}:${info.people ? 'people' : ''}`}
          name={name}
          dataKey={name}
          url={info.url}
          view={zone === 'full' ? 'open' : 'cover'}
          title={title}
          tokens={tokens}
          source={tileSource}
          write={(data, base, how) => putData(name, data, base, how)}
          viewer={board.mode === 'server' ? board.user : null}
          people={info.people !== undefined}
          asks={questions.forPage}
          onAsk={questions.onAsk && ((request, offered) => questions.onAsk?.({ request, offered }))}
          onGraph={graph.onGraph}
          does={does}
          openNote={graph.openNote}
          covered={graph.covers}
          // The owner's own widget: its writes need no gesture.
          writesNeedGesture={false}
          onOpen={at.onOpen}
          onEmpty={onEmpty}
          onExtent={zone === 'pinned' ? report : undefined}
          onFileDrag={files?.over}
          onFault={trouble.onStopped}
          onRuntimeError={(message, stack) => {
            reportError(name, message, stack);
            trouble.onThrew(message);
          }}
        />
      ) : (
        <InPlaceOfPage name={name} title={title} board={board} info={info} shows={shows} trouble={trouble} card={added.instead} />
      )}
      {graph.drawn}
    </TileCard>
  );
}

/** The strips under its bar: its refresh, what other areas have to say (`of`), changes that wait, and a question of its page. */
function Strips({ title, upkeep, of, question, waits, onSecrets }: { title: string; upkeep: Upkeep; of: Added['strips']; question: ReactNode; waits: boolean; onSecrets: OwnTileProps['onSecrets'] }) {
  return (
    <>
      {upkeep.strip && <RefreshProblem title={title} strip={upkeep.strip} onSecrets={onSecrets} />}
      {of.map((strips, i) => (
        <Fragment key={i}>{strips}</Fragment>
      ))}
      {waits && <ChangesWait />}
      {question}
    </>
  );
}

/** What the page of the tile may do outside of it, and start: where its scripts run, on the owner's own draft board. */
function useDoes({ name, board, info, article, upkeep, added }: { name: string; board: BoardResponse; info: TileInfo; article: RefObject<HTMLElement | null>; upkeep: Upkeep; added: Added }): FrameDoes | undefined {
  const actions = useTileActions(name, board);
  if (board.mode !== 'server' || (board.view ?? 'draft') !== 'draft') return undefined;
  const { command } = upkeep;
  const refreshes = info.manifest.refresh !== undefined && !info.routine && command !== undefined;
  const { onJobs, onActions } = added;
  return {
    actions,
    onAllow: onActions,
    starts: [...(refreshes ? ['refresh'] : []), ...(onJobs ? Object.keys(info.manifest.jobs ?? {}).map((job) => `job:${job}`) : [])],
    onStart: (what) => {
      if (what !== 'refresh') {
        const button = article.current?.querySelector<HTMLElement>('.tile-menu-button');
        if (button) onJobs?.(button);
        return button ? null : NO_MENU;
      }
      if (command?.disabled) return command.title ?? GOES_ALREADY;
      command?.run();
      return null;
    },
  };
}

// For the tile's developer.
// i18n-ignore
const GOES_ALREADY = 'The refresh goes on already.';
// i18n-ignore
const NO_MENU = 'The jobs of this tile cannot be shown here.';

/** What went wrong in its frame, for the notices, which list it among the problems while it lasts. */
function useNoted(name: string, { stopped, threw }: PageTrouble): void {
  useEffect(() => {
    noteTrouble(name, stopped !== null ? { stopped: true, message: stopped } : threw !== null ? { stopped: false, message: threw } : null);
  }, [name, stopped, threw]);
  useEffect(() => () => noteTrouble(name, null), [name]);
}

/**
 * How high its body is in a phone's column. A tile without a page of its own is as high as on a wide screen. Every other
 * is as high as what its frame draws, or as the card in its place; while it is not known yet which of the two, the frame
 * is about to show, with its band from last time.
 */
function fitOf(shows: Shows, { manifest }: TileInfo, { mode }: BoardResponse): BodyFit {
  if (!hasOwnPage(manifest)) return mode === 'server' ? 'full' : 'card';
  return shows === 'page' || shows === 'unknown' ? 'frame' : 'card';
}

interface InPlaceProps {
  name: string;
  title: string;
  board: BoardResponse;
  info: TileInfo;
  shows: Exclude<Shows, 'page'>;
  trouble: PageTrouble;
  card: Added['instead'];
}

function InPlaceOfPage({ name, title, board, info, shows, trouble, card }: InPlaceProps): ReactNode {
  switch (shows) {
    case 'embed':
      return <OwnEmbed key={`${name}:${info.revision}`} embed={info.embed!} title={title} server={board.mode === 'server'} />;
    case 'site': {
      // A site of the account: no document and no data of its own.
      const site: SiteInfo = info.site ?? { name: info.manifest.site ?? '', public: null };
      if (board.mode !== 'server') return <TileError heading={t('This server doesn’t show sites')} details={[{ text: t('This tile would show the site in sites/{name}/.', { name: site.name }) }]} />;
      return <SiteBody key={`${name}:${board.view ?? 'draft'}:${info.revision}`} url={info.url} site={site} title={title} owner problems={[...problemsFor(board.problems, name), ...siteProblems(board.problems, site.name)]} />;
    }
    case 'stopped':
      return <FaultNotice message={trouble.stopped!} onReload={trouble.again} />;
    case 'card':
      return (card as { card: ReactNode }).card;
    case 'people':
      return <PeopleStep tile={name} title={title} owner={null} info={info.people!} />;
    case 'unknown':
      return null;
  }
}

/** A page of another site, which the person allows first. */
function OwnEmbed({ embed, title, server }: { embed: EmbedInfo; title: string; server: boolean }) {
  const [asks, setAsks] = useState(false);
  if (!server) return <TileError heading={t('This server doesn’t show other websites in tiles')} details={[{ text: t('This tile would show {url}.', { url: embed.url }) }]} />;
  return (
    <>
      <EmbedBody embed={embed} title={title} owner onAllow={() => setAsks(true)} />
      {asks && <EmbedConsentDialog embed={embed} onClose={() => setAsks(false)} />}
    </>
  );
}
