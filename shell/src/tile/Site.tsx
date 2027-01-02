// A site of an account: its tile shows the site in a frame, from the widget
// origin, under the site's own policy and a sandbox on the frame: no origin, no board, no message
// from or to the page, and no download (the frame's sandbox has none, whatever the policy of its
// address allows). It is a page that the hub serves, nothing more. Like every frame of the page,
// it has the keyboard only after the person's own action in it or towards it. Where the site has a
// public address, the tile offers to open it as a page.

import { useLayoutEffect, useRef, useState } from 'react';
import type { Problem, SiteInfo } from '../server/index.ts';
import { guardFrame } from '../parts/focus-guard.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { ExternalIcon, FrameIcon } from '../parts/icons.tsx';
import { FrameStopped, useInUse } from './in-use.tsx';
import { SITE_FRAME_SANDBOX } from './site-sandbox.ts';

/** The site's frame. `foreign`: another account's, in use only after a press on its tile. */
function SiteFrame({ url, title, foreign = false }: { url: string; title: string; foreign?: boolean }) {
  const [stopped, setStopped] = useState(false);
  const [shown, setShown] = useState(0);
  if (stopped) return <FrameStopped onShowAgain={() => (setStopped(false), setShown((n) => n + 1))} />;
  // "Show it again" is no pass: the frame comes back and has the keyboard only after the person's own action.
  return <SiteDocument key={shown} url={url} title={title} foreign={foreign} onTookKeyboard={() => setStopped(true)} />;
}

function SiteDocument({ url, title, foreign, onTookKeyboard }: { url: string; title: string; foreign: boolean; onTookKeyboard: () => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [isForeign] = useState(foreign);
  // The address it was opened at: the site keeps what it shows in its own address (its fragment),
  // which a new address of the same state would lose.
  const [src] = useState(url);
  const use = useInUse(isForeign, title, box, ref);
  const decideRef = useRef(use.decide);
  const took = useRef(onTookKeyboard);
  took.current = onTookKeyboard;
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    return guardFrame(frame, { decide: decideRef.current(), onStopped: () => took.current() });
  }, []);
  const frameElement = (
    <iframe ref={ref} inert={use.inert} className="widget-frame site-frame" src={src} title={title} sandbox={SITE_FRAME_SANDBOX} referrerPolicy="no-referrer" allow="" data-site-frame="" />
  );
  if (!isForeign) return frameElement;
  return (
    <div ref={box} className="frame-box" data-in-use={use.open ? '' : undefined}>
      {use.cover}
      {frameElement}
    </div>
  );
}

/** Problems that belong to a site's folder. */
export function siteProblems(problems: readonly Problem[], name: string): Problem[] {
  const dir = `sites/${name}`;
  return problems.filter((p) => p.file === dir || p.file.startsWith(`${dir}/`));
}

/**
 * A site tile's body: the frame, or why there is none. `owner` with the problems of its folder and
 * its tile, so that the owner and the agent see what keeps it out.
 */
export function SiteBody({
  url,
  site,
  title,
  owner,
  problems = [],
  foreign = !owner,
}: {
  url: string;
  site: SiteInfo;
  title: string;
  owner: boolean;
  problems?: readonly Problem[];
  foreign?: boolean;
}) {
  if (url) return <SiteFrame url={url} title={title} foreign={foreign} />;
  return (
    <div className="tile-notice site-waiting" role="status">
      <span className="tile-notice-icon">
        <FrameIcon size={15} />
      </span>
      <p className="tile-notice-heading">{owner ? t('The site isn’t here yet') : t('Not shown')}</p>
      <p className="tile-notice-text">
        {owner ? t('This tile shows the site in sites/{name}/. It will appear when its files are here.', { name: site.name }) : t('This site can’t be shown here right now.')}
      </p>
      {owner && problems.length > 0 && (
        <ul className="tile-error-list">
          {problems.slice(0, 5).map((p, i) => (
            <li key={i}>
              <code>{p.file}</code> {saidText(p.message, p.messageSaid)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "Open as a page", in the bar of a site's tile on a published page, where the site has a public address; on the board it is in the tile's menu. */
export function SiteOpenLink({ site, title }: { site: SiteInfo; title: string }) {
  if (!site.public) return null;
  return (
    <a
      className="tile-action tile-site-open"
      href={site.public}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t('Open {title} as a page', { title })}
      title={t('Open as a page: {address}', { address: site.public.replace(/^https?:\/\//, '') })}
    >
      <ExternalIcon size={14} />
    </a>
  );
}
