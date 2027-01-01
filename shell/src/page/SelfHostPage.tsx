// A Tilee of one's own, at /selfhost: Tilee Server to download for each system, what to do then, and the same in
// a terminal. Anyone may read it, signed in or not; the front page leads here. The files are those of the newest
// release (.github/workflows/release.yml), under names that never change.

import { useEffect, useId, useState, type ReactNode } from 'react';
import { SOURCE_REPOSITORY_URL } from '../shared/index.ts';
import { linkTo } from '../parts/hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { StandardLookUnlessBoard } from '../look/index.ts';
import { BoardMark } from '../parts/icons.tsx';
import { PageFoot, useServerOptions } from '../parts/Foot.tsx';
import { Markdown } from '../parts/Markdown.tsx';

type System = 'mac' | 'windows' | 'linux';

const FILES_URL = `${SOURCE_REPOSITORY_URL}/releases/latest/download`;
const GUIDE_URL = `${SOURCE_REPOSITORY_URL}/blob/main/docker/README.md#the-ready-server`;
const DOCKER_URL = 'https://docs.docker.com/engine/install/';
const ARM_FILE = 'Tilee-Server-Linux-arm64.deb';
/** As docker/README.md has it, "The ready server". */
const COMMAND = 'docker run --rm -it -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/andretheile/tilee-server';

interface Download {
  /** The system's own name, the same in every language. */
  name: string;
  file: string;
  needs: () => string;
  /** What to press until it is open: none of the systems knows its maker yet. */
  open: () => ReactNode;
}

const DOWNLOADS: Record<System, Download> = {
  mac: {
    name: 'Mac', // i18n-ignore: a name
    file: 'Tilee-Server-Mac.dmg',
    needs: () => t('For one of the last three versions of macOS, with an Apple or an Intel processor and at least 8 GB of memory.'),
    open: () =>
      tx('Open the file, then “Tilee Server” in it. macOS refuses the first time, because Apple doesn’t know this app. Open the System Settings, go to {place}, scroll down to “Security” and press {button}.', {
        place: <strong>{t('Privacy & Security#macos')}</strong>,
        button: <strong>{t('Open Anyway#macos')}</strong>,
      }),
  },
  windows: {
    name: 'Windows', // i18n-ignore: a name
    file: 'Tilee-Server-Windows.exe',
    needs: () => t('For Windows 10 or 11 with 64 bits and at least 8 GB of memory.'),
    open: () =>
      tx('Open the file. Windows shows a blue window the first time, because Microsoft doesn’t know this app. Press {more}, then {button}.', {
        more: <strong>{t('More info#windows')}</strong>,
        button: <strong>{t('Run anyway#windows')}</strong>,
      }),
  },
  linux: {
    name: 'Linux', // i18n-ignore: a name
    file: 'Tilee-Server-Linux-amd64.deb',
    needs: () => t('For Debian, Ubuntu and systems based on them, with at least 4 GB of memory. For any other Linux, use the command below.'),
    open: () => t('Open the file, which installs it, then open “Tilee Server” among your apps.'),
  },
};
const SYSTEMS = Object.keys(DOWNLOADS) as System[];

/** What this browser runs on; null on a phone or a tablet, where none of the files is of use. */
function ownSystem(): System | null {
  const { userAgent, maxTouchPoints } = navigator;
  if (/Android|iPhone|iPad/.test(userAgent)) return null;
  // An iPad says that it is a Mac.
  if (/Macintosh/.test(userAgent)) return maxTouchPoints > 1 ? null : 'mac';
  if (/Windows/.test(userAgent)) return 'windows';
  return /Linux|X11/.test(userAgent) ? 'linux' : null;
}

/** The system in the address, so that a link shows the same. */
const PLACE = 'for';
function systemInAddress(): System | null {
  const named = new URLSearchParams(window.location.search).get(PLACE);
  return SYSTEMS.find((system) => system === named) ?? null;
}

export function SelfHostPage() {
  const app = useServerOptions()?.appName ?? '';
  const [own] = useState(ownSystem);
  const [system, setSystem] = useState<System>(() => systemInAddress() ?? own ?? 'mac');
  const { name, file, needs, open } = DOWNLOADS[system];
  const choose = (next: System) => {
    setSystem(next);
    window.history.replaceState(window.history.state, '', `?${PLACE}=${next}`);
  };
  const title = t('A Tilee of your own');
  useEffect(() => {
    document.title = [title, app].filter(Boolean).join(' · ');
  }, [title, app]);
  return (
    <div className="front-page">
      <StandardLookUnlessBoard />
      <header className="front-bar">
        <a className="auth-brand front-home" href="/" onClick={linkTo('/')}>
          <BoardMark size={26} />
          <span className="auth-brand-name">{app}</span>
        </a>
        <nav className="front-links" aria-label={t('More about {app}', { app })}>
          <a className="front-link" href={SOURCE_REPOSITORY_URL} target="_blank" rel="noopener noreferrer" aria-label={t('Source on GitHub')}>
            GitHub
          </a>
        </nav>
      </header>
      <main className="selfhost">
        <div>
          <h1 className="front-title">{title}</h1>
          <p className="front-text">{t('It runs on a computer at your home. Your family opens it in the browser, on the phone too, and everything they put there stays on that computer.')}</p>
        </div>

        <Part title={t('Download Tilee Server')}>
          {own === null && <p>{t('Open this page on the computer that Tilee should run on.')}</p>}
          {/* As parts/Segmented.tsx has it: shared with this page, it would be one more file to wait for on every board. */}
          <div className="segmented" role="radiogroup" aria-label={t('Your computer')}>
            {SYSTEMS.map((value) => (
              <label key={value}>
                <input type="radio" name="system" checked={value === system} onChange={() => choose(value)} />
                <span>{DOWNLOADS[value].name}</span>
              </label>
            ))}
          </div>
          <div className="selfhost-files">
            <a className="button button-primary" href={`${FILES_URL}/${file}`} data-testid="selfhost-download">
              {t('Download for {system}', { system: name })}
            </a>
            {system === 'linux' && (
              <a className="button" href={`${FILES_URL}/${ARM_FILE}`}>
                {t('For a Raspberry Pi and other ARM computers')}
              </a>
            )}
          </div>
          <p>{needs()}</p>
        </Part>

        <Part title={t('Then')}>
          <ol className="selfhost-steps">
            <li>{open()}</li>
            <li>
              {t('A page opens in your browser and asks a few questions, such as how your family gets to your Tilee. It installs everything else by itself. That includes Docker, a program that keeps Tilee apart from the rest of the computer and is free for private use.')}
            </li>
            <li>{t('At the end it shows a link. If your Tilee gets a new address on the internet, this takes up to 20 minutes, and the page shows how far it is. Open the link, choose a password, and invite the others.')}</li>
          </ol>
          <p>{t('Leave the computer on. Nobody can get in while it is off or asleep. Open “Tilee Server” again whenever you want to invite somebody, make a backup, update or remove it all.')}</p>
        </Part>

        <Part title={t('In a terminal')}>
          <p>{tx('For a rented server, or any computer with {docker} 26 or later. It asks the same questions there.', {
              docker: (
                <a href={DOCKER_URL} target="_blank" rel="noopener noreferrer">
                  {/* i18n-ignore: a name */}
                  Docker
                </a>
              ),
            })}</p>
          <Markdown text={`\`\`\`\n${COMMAND}\n\`\`\``} />
        </Part>

        <Part title={t('More about it')}>
          <p>{t('Tilee is open source, under the Apache License 2.0. The files here are built from the source on GitHub, where everybody can see how.')}</p>
          <p className="selfhost-links">
            <a href={GUIDE_URL} target="_blank" rel="noopener noreferrer">
              {t('The guide, with every way to reach it')}
            </a>
            <a href={SOURCE_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
              {t('Source on GitHub')}
            </a>
          </p>
        </Part>
      </main>
      <PageFoot language />
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="selfhost-part" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}
