// A tile's page in its frame: one sandboxed document, which the page answers through frame-answers.ts.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { guardFrame, usedAt } from '../parts/focus-guard.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { lite } from '../parts/lite.ts';
import { PAGE_COMING, pageCame } from './coming.ts';
import { frameAddress } from './frame-address.ts';
import { frameAnswers } from './frame-answers.ts';
import type { FrameProps } from './frame-talk.ts';
import { keptSince, useRunsInView } from './frames-in-view.ts';
import { FrameStopped, useInUse } from './in-use.tsx';

/**
 * One sandboxed widget document, as below; and when it took the keyboard without the person's own
 * action, the line that says so in its place and "Show it
 * again", which brings it back with no pass: it gets the keyboard only as every frame does. On a slow
 * device and on a wall the document is there only while its tile is in or near view (frames-in-view.ts).
 */
export function WidgetFrame(props: FrameProps) {
  const [stopped, setStopped] = useState(false);
  const [shown, setShown] = useState(0);
  // The tile is told the page's language when it loads (frameAddress): a switch loads it again.
  const language = useLanguage();
  const place = useRef<HTMLDivElement>(null);
  const held = useRef<(() => boolean) | null>(null);
  const { source, dataKey, view } = props;
  const runs = useRunsInView(place, {
    always: view === 'open',
    held,
    heard: () => source.heardUnseen?.(dataKey) === true,
    changes: (changed) => source.subscribeData(dataKey, changed),
  });
  if (!runs) return <div ref={place} className="widget-frame" data-out-of-view={dataKey} />;
  if (stopped) return <FrameStopped onShowAgain={() => (setStopped(false), setShown((n) => n + 1))} />;
  return <WidgetDocument key={`${shown}:${language}`} {...props} held={held} onTookKeyboard={() => setStopped(true)} />;
}

/**
 * One sandboxed widget document. Remounted (with a fresh frame) whenever the widget's revision changes.
 */
function WidgetDocument({ held, onTookKeyboard, ...props }: FrameProps & { held: RefObject<(() => boolean) | null>; onTookKeyboard: () => void }) {
  const { name, dataKey, url, view, title, source, covered = false } = props;
  const ref = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [isForeign] = useState(props.foreign === true);
  const use = useInUse(isForeign, title, box, ref);
  const decideRef = useRef(use.decide);
  // The address is fixed for this frame's life. In server mode the board is fetched again for fresh
  // signed URLs; a new src would reload the widget (and count as navigating away).
  const [src] = useState(() => frameAddress(url, view, lite));
  const now = { ...props, inUse: use.open };
  // What it may is fixed for the frame's life, like the address.
  const [answers] = useState(() =>
    frameAnswers(
      {
        readOnly: props.write === null,
        needsGesture: props.writesNeedGesture,
        knowsPeople: props.people === true,
        hasGraph: props.onGraph !== undefined,
        foreign: isForeign,
        cover: view === 'cover',
        fits: props.fit === true,
      },
      () => ref.current,
      now,
    ),
  );
  const loads = useRef(0);

  // Out of view it stays while it may hold what the person began, or waits to hear of a change it sent.
  useLayoutEffect(() => {
    held.current = () => answers.waits() || (ref.current !== null && keptSince(usedAt(ref.current)));
    return () => {
      held.current = null;
    };
  }, [held, answers]);

  // The keyboard only after the person's own action in or towards this frame.
  const tookKeyboard = useRef(onTookKeyboard);
  tookKeyboard.current = onTookKeyboard;
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    return guardFrame(frame, { decide: decideRef.current(), onStopped: () => tookKeyboard.current() });
  }, []);

  useLayoutEffect(() => answers.connect({ name, dataKey, source }), [answers, name, dataKey, source]);
  useEffect(() => answers.drawn(now));

  const frameElement = (
    <iframe
      ref={ref}
      className="widget-frame"
      src={src}
      title={title}
      // allow-forms only lets submit handlers run; the widget CSP (form-action 'none') blocks sending.
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      // Another account's: out of the person's pointer and Tab until they press it into use.
      inert={use.inert || covered}
      data-covered={covered ? '' : undefined}
      // Until its page has drawn (frame-answers.ts).
      data-coming={PAGE_COMING}
      data-widget-frame={dataKey}
      onLoad={() => {
        pageCame(ref.current);
        // A widget document loads exactly once. A second load means it navigated away.
        loads.current += 1;
        if (loads.current > 1) props.onFault(t('It tried to open another page, so the board stopped it.'));
      }}
    />
  );
  if (!isForeign) return frameElement;
  return (
    <div ref={box} className="frame-box" data-in-use={use.open ? '' : undefined}>
      {use.cover}
      {frameElement}
    </div>
  );
}
