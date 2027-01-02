// What Tilee is and what speaks for it, at /about: a few sentences with a film of a minute, and under them one tile for
// each strength. Anyone may read it, signed in or not; the bar of the front page leads here. Every sentence holds for the
// version it comes with: README.md says more on each, with what was tried and what was not. What this server does not
// offer is left out.

import { useEffect, useId, type ReactNode } from 'react';
import { AGENT_SERVICES, SOURCE_REPOSITORY_URL } from '../shared/index.ts';
import minuteClip from '../clips/minute.mp4';
import minutePicture from '../clips/minute.jpg';
import { formatNumber, t } from '../i18n/index.ts';
import { StandardLookUnlessBoard } from '../look/index.ts';
import { PageFoot, useServerOptions } from '../parts/Foot.tsx';
import { FrontBar } from '../parts/FrontBar.tsx';
import { linkTo } from '../parts/hooks.ts';
import { useAppName } from '../server/index.ts';
import lake from './lake.jpg';

/** The AIs that somebody may pay for already. OpenCode needs a key of its own instead. */
const SERVICES = (['claude', 'codex', 'copilot', 'antigravity', 'grok'] as const).map((agent) => AGENT_SERVICES[agent]);

export function AboutPage() {
  const options = useServerOptions();
  const app = useAppName();
  const title = t('What is {app}?', { app });
  useEffect(() => {
    document.title = title;
  }, [title]);
  const canJoin = options?.registration === 'open' && options.codes && options.accountsLeft !== 0;
  return (
    <div className="front-page">
      <StandardLookUnlessBoard />
      <FrontBar here="about" />
      <main className="front-main">
        <div className="front-hero">
          <div>
            <h1 className="front-title">{title}</h1>
            <p className="front-text">{t('A board of personal apps, called tiles. You describe what you need, and an AI builds it. {app} runs it, keeps its data and shares it with the people you choose.', { app })}</p>
          </div>
          <Film app={app} />
        </div>

        <div className="about-tiles">
          <div className="about-row about-row-ai">
            <Strength name="home" title={t('On your own PC, with its own AI')} picture={<Home app={app} />}>
              <p>{t('With a good graphics card, an open model builds your tiles and chats with the whole family. You need no subscription, and no AI company reads along.')}</p>
              <p>{t('Tilee Server installs everything on Windows, Mac or Linux, without a terminal. If you choose “Only in your home network”, it also works without internet.')}</p>
              <a className="button" href="/selfhost" onClick={linkTo('/selfhost')}>
                {t('Get Tilee Server')}
              </a>
            </Strength>
            <Strength
              name="plan"
              title={t('Or with the AI you already have')}
              list={
                <ul className="about-picture about-services">
                  {SERVICES.map((service) => (
                    <li key={service}>{service}</li>
                  ))}
                </ul>
              }
            >
              <p>{t('You can switch at any time, and your tiles stay as they are.')}</p>
            </Strength>
          </div>

          <div className="about-row">
            <Strength name="share" title={t('Share single tiles')} picture={<Shared />}>
              <p>{t('Choose one person, a list, everyone on the server or a public link. They need no AI, and they see nothing else of your board.')}</p>
            </Strength>
            {(!options || options.pages) && (
              <Strength name="page" title={t('A page of your own')} picture={<OwnPage />}>
                <p>{t('Show everyone the tiles you choose, such as a running streak or a photo album. They’re always up to date.')}</p>
              </Strength>
            )}
            {(!options || options.telegram) && (
              <Strength name="telegram" title={t('In Telegram too')} picture={<Written />}>
                <p>{t('Write to your assistant from anywhere. It answers there and changes your tiles.')}</p>
              </Strength>
            )}
          </div>

          <div className="about-row about-row-small">
            <Strength name="undo" title={t('Changes can be undone')}>
              <p>{t('You can bring back what was in a tile for up to 30 days. Earlier versions of the tile itself are kept too.')}</p>
            </Strength>
            <Strength name="apart" title={t('Tiles are kept apart')}>
              <p>{t('A tile’s page can’t read your other tiles or your sign-in. If somebody else’s tile brings a script, you see it before you add the tile.')}</p>
            </Strength>
            <Strength name="data" title={t('Download your data')}>
              <p>{t('You get your tiles and their data in one file at any time. {app} is still in beta, so keep a copy of what matters to you.', { app })}</p>
            </Strength>
            <Strength name="source" title={t('Free and open source')}>
              <p>{t('Tilee itself costs nothing. Everyone may read its code, change it and run it.')}</p>
              <a href={SOURCE_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
                {t('Source on GitHub')}
              </a>
            </Strength>
          </div>
        </div>

        {canJoin && (
          <div className="front-steps">
            <a className="button button-primary" href="/signup" onClick={linkTo('/signup')}>
              {t('Create a board')}
            </a>
            <a className="button" href="/gallery" onClick={linkTo('/gallery')}>
              {t('Try the tiles')}
            </a>
          </div>
        )}
      </main>
      <PageFoot language />
    </div>
  );
}

/** The film of a minute (e2e/films/films.record.ts), loaded only once somebody starts it. */
function Film({ app }: { app: string }) {
  const note = useId();
  return (
    <figure className="about-film">
      <video
        controls
        playsInline
        preload="none"
        width={1280}
        height={720}
        src={minuteClip}
        poster={minutePicture}
        aria-label={t('A film about {app}: Kim sets it up on a PC with its own AI, which builds a tile and goes on without internet. Then Kim writes to it in Telegram, shares the shopping list and shows a running streak on a page for everyone.', { app })}
        aria-describedby={note}
      />
      <figcaption id={note}>{t('One minute, without sound. The people are made up, and prepared answers stand in for the AI.')}</figcaption>
    </figure>
  );
}

/** One strength: a tile with its name and a few words, and for some a list, or a picture that says nothing the words do not. */
function Strength({ name, title, list, picture, children }: { name: string; title: string; list?: ReactNode; picture?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="about-tile" data-strength={name} aria-labelledby={id}>
      <div className="about-words">
        <h2 id={id}>{title}</h2>
        {children}
      </div>
      {list}
      {picture && (
        <div className="about-picture" aria-hidden="true">
          {picture}
        </div>
      )}
    </section>
  );
}

/** What stands at home, and the line to the internet that it does without. */
function Home({ app }: { app: string }) {
  return (
    <div className="about-net">
      <span className="about-net-out">{t('Internet')}</span>
      <div className="about-net-pc">
        {t('PC at home')}
        <span>{app}</span>
        <span>{t('Its own AI')}</span>
      </div>
      <i />
      <div className="about-net-family">
        <span>{t('Laptop')}</span>
        <span>{t('Phone')}</span>
      </div>
    </div>
  );
}

/** Two tiles of one board, each with other people. */
function Shared() {
  return (
    <ul className="about-shared">
      <li>
        <strong>{t('Daycare')}</strong>
        <span>{t('Grandma')}</span>
        <span>{t('Can look')}</span>
      </li>
      <li>
        <strong>{t('Shopping list')}</strong>
        <span>{t('The family')}</span>
        <span>{t('Can tick and add')}</span>
      </li>
    </ul>
  );
}

/** Kilometres in twelve weeks, as parts of the largest. */
const WEEKS = [42, 26, 24, 40, 32, 46, 84, 74, 72, 90, 76, 100];

function OwnPage() {
  return (
    <div className="about-page">
      <div className="about-run">
        <strong>{formatNumber(42)}</strong>
        <span>{t('days in a row')}</span>
        <div className="about-weeks">
          {WEEKS.map((height, week) => (
            <i key={week} style={{ height: `${height}%` }} />
          ))}
        </div>
      </div>
      <img src={lake} alt="" width={480} height={300} loading="lazy" />
    </div>
  );
}

function Written() {
  return (
    <div className="about-chat">
      <p>{t('We need milk and eggs.')}</p>
      <p>{t('Both are on the shopping list.')}</p>
    </div>
  );
}
