// A clip on a page of the documentation: a short film of the page (shell/src/clips/), with the player's
// own buttons and what it shows written under it. It starts when it is pressed and is loaded only then;
// until then its first picture stands there, in the clip's size, so that nothing on the page moves.

import { useId } from 'react';
import fileClip from '../clips/file.mp4';
import filePicture from '../clips/file.jpg';
import startClip from '../clips/start.mp4';
import startPicture from '../clips/start.jpg';
import type { HelpClip as Clip, HelpClipName } from '../i18n/help/writing.ts';

const CLIPS: Record<HelpClipName, { film: string; picture: string }> = {
  file: { film: fileClip, picture: filePicture },
  start: { film: startClip, picture: startPicture },
};

export function HelpClip({ clip: { name, about } }: { clip: Clip }) {
  const aboutId = useId();
  return (
    <figure className="help-clip" data-clip={name}>
      <video controls playsInline preload="none" width={1280} height={720} src={CLIPS[name].film} poster={CLIPS[name].picture} aria-labelledby={aboutId} />
      <figcaption id={aboutId}>{about}</figcaption>
    </figure>
  );
}
