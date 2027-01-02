import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { lite } from './parts/lite.ts';
import { App } from './page/App.tsx';
import { whenBuildServed } from './chunks.ts';
import { lookLessAtRest } from './parts/focus-guard.ts';
import { keepFocus } from './parts/focus-keep.ts';
import { languageReady } from './i18n/index.ts';
import { heardPageBuild } from './parts/page-build.ts';
import { bearTranslation } from './parts/translation.ts';
import { wall } from './parts/wall.ts';
import './fonts.css';
import './styles.css';
import './atelier.css';
import './looks/tilee.css';
import './looks/day.css';
import './looks/glaze.css';
import './looks/leaf.css';
import './looks/lines.css';
import './looks/terminal.css';
import './looks/parts.css';
import './lite.css';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

bearTranslation();
keepFocus();
// An old tablet, and a screen that shows the board all day, are left alone while nobody touches them.
if (lite || wall) lookLessAtRest({ wall });

// A part of the page that cannot be loaded because the hub has a newer build shows the notice for an outdated page (chunks.ts).
whenBuildServed(heardPageBuild);

// A page that starts in German draws nothing until the German catalog is there, so that no English
// text shows first. It never fails: without the catalog, the page starts in English (i18n/index.ts).
// Not awaited here: the parts of the page (chunks.ts) import this script, so they would wait with it.
// At home an invitation leads to the page for new devices first, and has what it opens behind the # (docker/own-authority/page.html).
// A browser that tries https by itself comes straight here with that.
const sentTo = /^#(\/(?!\/).*)$/.exec(window.location.hash)?.[1];
if (sentTo) window.location.replace(sentTo);
else void languageReady.then(() =>
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
