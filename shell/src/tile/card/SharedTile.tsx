// A tile of somebody else's, on the person's board or on Shared with me.

import { useMemo, useRef, type ReactNode } from 'react';
import { t } from '../../i18n/index.ts';
import { useHeld } from '../../parts/held.ts';
import type { TilePhone, TileSwitch } from '../../parts/TileMenuPopover.tsx';
import { UnprovenMark } from '../../parts/UnprovenMark.tsx';
import type { AccountUser, EmbedInfo, ShareAccess, SiteInfo, TilePeople, TileServer } from '../../server/index.ts';
import { tokensForAnotherAccount, type ThemeTokens } from '../../shared/index.ts';
import { usePaint } from '../../parts/paint.ts';
import { useAround } from '../around.ts';
import { putData, waitingTiles } from '../data.ts';
import { EmbedBody, EmbedNote } from '../Embed.tsx';
import { useFit } from '../fit.ts';
import { useLooked } from '../looked.ts';
import { tellsNews } from '../news.ts';
import { SiteBody } from '../Site.tsx';
import { tileSource } from '../source.ts';
import { WidgetFrame } from '../WidgetFrame.tsx';
import { useSelfCollapse } from './collapse.ts';
import { usePageTrouble } from './page-trouble.ts';
import { PeopleStep, tileQuestions } from './places.ts';
import type { Standing } from './standing.ts';
import { ownerSentence } from './TileBar.tsx';
import { ChangesWait, TileCard, type BodyFit } from './TileCard.tsx';
import { FaultNotice } from './TileError.tsx';
import { TileMenu } from './TileMenu.tsx';

/** A tile that somebody shares with the person. */
export interface TileOfAnother {
  /** `@owner/name`: how the board and its data name it. */
  ref: string;
  name: string;
  title: string;
  owner: AccountUser;
  /** The server it comes from, for a tile of somebody on another one. */
  server?: TileServer;
  revision: string;
  url: string;
  /** An embed: its address, which its owner allowed. */
  embed?: EmbedInfo;
  /** A site of its owner's, at its public address. */
  site?: SiteInfo;
  /** What the person may do with its data. */
  access: ShareAccess;
  /** The tile knows its people and the person is one of them; until they answered, the step that asks them. */
  people?: TilePeople;
}

interface SharedTileProps {
  tile: TileOfAnother;
  tokens: ThemeTokens;
  at: Standing;
  /** "Put on my board" or "On your board", in the title bar. */
  place?: ReactNode;
  /** The person's switch that sends its lines in Today to their phone too. */
  phone?: TilePhone;
  /** The person's switch for the line that says what others changed. */
  news?: TileSwitch;
}

/** What its bar and its frame are called: always with its owner. */
const called = ({ title, owner }: TileOfAnother) => t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.handle });

/**
 * Someone else's widget, always with the owner's name in the title bar, which the shell draws
 * outside the widget's frame, so the widget can neither hide nor imitate it.
 * Read-only, unless its owner lets the user edit its data: the title bar then says so,
 * and the frame gets `readOnly: false`. A change of access gives the widget a fresh frame, so an
 * open frame never keeps a right that has ended (the hub refuses its writes anyway).
 */
export function SharedTile({ tile, tokens, at, place, phone, news }: SharedTileProps) {
  const { ref: key, title, owner, revision, embed, site, access, people } = tile;
  const { zone, folderCover, collapse, line } = at;
  const board = useAround((page) => page.board());
  // The person looking, so that the tile can be told whether a change was theirs.
  const viewer = board?.user ?? null;
  const editable = access === 'edit' && !embed && !site;
  const collapsed = collapse?.collapsed === true;
  const article = useRef<HTMLElement>(null);
  const trouble = usePageTrouble(revision);
  const questions = tileQuestions.useQuestions(key, title, { access, owner: owner.name });
  const { onAsk } = questions;
  // Its owner has a tile of another server's there, and no wish goes that way.
  const onWish = tile.server ? undefined : questions.onWish;
  const changesWait = useHeld(waitingTiles).includes(key);
  // Asked once, before the tile learns anything of the user.
  const asksName = people?.answer === null;
  // Its page is shown, with no step in its place that asks the person.
  const framed = !embed && !site && trouble.stopped === null && !asksName;
  const { quiet, onEmpty } = useSelfCollapse(viewer ?? '', key, collapse, framed && !changesWait && !questions.waits);
  const fit: BodyFit = embed || site ? 'full' : framed ? 'frame' : 'card';
  const { ref: bodyRef, report } = useFit(viewer ?? '', key, zone !== 'pinned' || fit !== 'frame' ? null : line === undefined ? 'band' : 'line');
  useLooked(key, article, { shown: framed && !collapsed && line === undefined && zone !== 'shared' && tellsNews(board, key), opened: zone === 'full' });
  const paintAs = at.paintAs ?? key;
  const { paint } = usePaint(tokens, paintAs);
  // Of the person's theme only what the hub put into its document (themeForAnotherAccount), also
  // when the look changes: the rest would tell its owner who looks.
  const frameTokens = useMemo(() => tokensForAnotherAccount(tokens, paintAs), [tokens, paintAs]);

  const body = () => {
    if (embed) return <EmbedBody key={`${key}:${revision}`} embed={embed} title={called(tile)} owner={false} />;
    if (site) return <SiteBody key={`${key}:${revision}`} url={tile.url} site={site} title={called(tile)} owner={false} />;
    if (trouble.stopped !== null) return <FaultNotice message={trouble.stopped} onReload={trouble.again} />;
    if (asksName) return <PeopleStep tile={key} title={title} owner={owner} info={people} />;
    return (
      <WidgetFrame
        // Its widget (owner and name) is part of the frame's identity, as for one's own,
        // and whether it knows its people.
        key={`${key}:${revision}:${trouble.attempt}:${editable ? 'edit' : 'view'}:${people ? 'people' : ''}`}
        name={tile.name}
        dataKey={key}
        url={tile.url}
        view={zone === 'full' ? 'open' : 'cover'}
        title={called(tile)}
        tokens={frameTokens}
        source={tileSource}
        // Another account's widget: in use only after a press on its tile.
        foreign
        write={editable ? (data, base, how) => putData(key, data, base, how) : null}
        viewer={viewer}
        people={people !== undefined}
        asks={questions.forPage}
        onAsk={onAsk && ((request, offered) => onAsk({ request, offered }))}
        // Someone else's widget that the person may edit.
        writesNeedGesture
        onOpen={at.onOpen}
        onEmpty={onEmpty}
        onExtent={zone === 'pinned' ? report : undefined}
        onFault={trouble.onStopped}
        onRuntimeError={trouble.onThrew}
      />
    );
  };

  return (
    <TileCard
      name={key}
      at={at}
      title={title}
      label={editable ? t('{title}, shared by {name} (@{handle}). You can tick and add', { title, name: owner.name, handle: owner.handle }) : called(tile)}
      className="tile-shared"
      paint={paint}
      state={trouble.stopped === null ? 'ok' : 'error'}
      data={{ 'data-owner': owner.handle, 'data-access': editable ? 'edit' : 'view' }}
      articleRef={article}
      hint={ownerSentence(owner, editable)}
      error={trouble.threw}
      mark={folderCover?.wrong === true}
      owner={owner}
      editable={editable}
      viewOnly={!editable && !embed && !site}
      quiet={quiet}
      menu={<TileMenu title={title} site={site?.public ?? undefined} onAsk={onAsk && (() => onAsk())} onWish={onWish} phone={phone} news={news} places={at.places} />}
      marks={
        <>
          {tile.server && <UnprovenMark server={tile.server} />}
          {embed && <EmbedNote embed={embed} />}
          {place}
        </>
      }
      strips={
        <>
          {changesWait && <ChangesWait />}
          {questions.strip}
        </>
      }
      hasNews
      fit={fit}
      bodyRef={bodyRef}
    >
      {body()}
    </TileCard>
  );
}
