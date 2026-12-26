import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { lite } from './lite.ts';
import { App } from './App.tsx';
import { whenBuildServed } from './chunks.ts';
import { lookLessAtRest } from './focus-guard.ts';
import { keepFocus } from './focus-keep.ts';
import { languageReady } from './i18n/index.ts';
import { heardPageBuild } from './page-build.ts';
import { wall } from './wall.ts';
import './fonts.css';
import './styles.css';
import './gallery/looks-shelf.css';
import './atelier.css';
import './looks/day.css';
import './looks/glaze.css';
import './looks/leaf.css';
import './looks/lines.css';
import './looks/terminal.css';
import './lite.css';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

keepFocus();
// An old tablet, and a screen that shows the board all day, are left alone while nobody touches them.
if (lite || wall) lookLessAtRest({ wall });

// A part of the page that cannot be loaded because the hub has a newer build shows the notice for an outdated page (chunks.ts).
whenBuildServed(heardPageBuild);

// A page that starts in German draws nothing until the German catalog is there, so that no English
// text shows first. It never fails: without the catalog, the page starts in English (i18n/index.ts).
// Not awaited here: the parts of the page (chunks.ts) import this script, so they would wait with it.
void languageReady.then(() =>
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
