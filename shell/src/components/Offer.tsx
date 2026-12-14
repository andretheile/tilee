// "Offer to the gallery", from a tile's menu: the owner's
// prepared copy of the widget (`offers/<widget>/`, which the builder makes), shown exactly as it would
// be offered: every file as text, the example, the widget itself live with that example, and what
// the hub refuses in it, each with its file and line. Offering takes the consent text, whose version
// goes with the offer, and the hash of what was shown: a copy that changed meanwhile is shown again.
// A tile that runs a project of packages shows what goes with it, from the owner's record now: the
// main package and its version, every package, the hosts and what it is for.
// Nothing prepared yet: the dialog says so and puts a request into the builder's input.

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { LIBRARY_CONSENT_VERSION, type LibraryProblem, type PreparedOffer, type ThemeTokens } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { consentText, fixRequest, linesOf, prepareRequest } from '../gallery.ts';
import { linkTo } from '../hooks.ts';
import { formatNumber, language, t, useLanguage } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { sizeText } from '../attachments.ts';
import { AlertIcon, CheckIcon, CloseIcon, KeyIcon, PlugIcon, SpinnerIcon, WrenchIcon } from './icons.tsx';
import { PreviewFrame } from './Preview.tsx';
import { Hosts, MainPackage, PackagesList } from './ProjectParts.tsx';
import { ShownText } from './Take.tsx';
import { joinAnd } from './Tile.tsx';

interface Props {
  /** The widget's name, the folder of its prepared copy. */
  name: string;
  /** Its title on the board, until the copy's own is known. */
  title: string;
  client: BoardClient;
  tokens: ThemeTokens;
  onClose: () => void;
}

type Loaded =
  | { kind: 'loading' }
  | { kind: 'none' }
  | { kind: 'error'; message: string }
  | { kind: 'prepared'; offer: PreparedOffer }
  | { kind: 'offered'; title: string; version: number };

export function problemPlace(problem: Pick<LibraryProblem, 'file' | 'line'>): string {
  return problem.line === null ? problem.file : `${problem.file}:${problem.line}`;
}

export function OfferDialog({ name, title, client, tokens, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const lang = useLanguage();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [reloads, setReloads] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Why the copy is shown again: it changed since it was shown, or the builder changed it. */
  const [changed, setChanged] = useState(false);
  /** The consent the hub asks for when its text changed after this page was made (409 consent_outdated). */
  const [consent, setConsent] = useState<{ version: string; text: string } | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  /** An administrator removed the owner's entry of this widget: it gets no next version (409 entry_removed). */
  const [removed, setRemoved] = useState(false);
  /** Where the preview puts "Try it": below it, but before the frame in the page. */
  const [trySlot, setTrySlot] = useState<HTMLElement | null>(null);
  const shownHash = useRef<string | null>(null);
  const consentId = useId();
  const offersStamp = state.offersStamp?.widget === name ? state.offersStamp.n : 0;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // The copy, and again whenever the runner uploads a new one of this widget (the `offers` event).
  useEffect(() => {
    let current = true;
    client.preparedOffer(name, lang).then(
      (offer) => {
        if (!current) return;
        setLoaded((before) => (before.kind === 'offered' ? before : { kind: 'prepared', offer }));
        if (shownHash.current !== null && shownHash.current !== offer.shown) {
          setChanged(true);
          setAgreed(false);
        }
        shownHash.current = offer.shown;
      },
      (failure: unknown) => {
        if (!current) return;
        if (failure instanceof HubError && failure.code === 'not_prepared') setLoaded((before) => (before.kind === 'offered' ? before : { kind: 'none' }));
        else setLoaded({ kind: 'error', message: judgedErrorText(failure) });
      },
    );
    return () => {
      current = false;
    };
  }, [client, name, lang, offersStamp, reloads]);

  const ask = (text: string) => {
    client.askBuilder(text);
    ref.current?.close();
  };

  const offer = async (prepared: PreparedOffer) => {
    setSending(true);
    setError(null);
    try {
      const entry = await client.offerWidget(name, prepared.shown, consent?.version ?? LIBRARY_CONSENT_VERSION);
      setLoaded({ kind: 'offered', title: entry.title, version: entry.version });
    } catch (failure) {
      const details = failure instanceof HubError ? failure.details : {};
      const code = failure instanceof HubError ? failure.code : '';
      if (code === 'changed' && details.prepared) {
        // The copy is another one by now; this is it.
        const next = details.prepared as PreparedOffer;
        shownHash.current = next.shown;
        setLoaded({ kind: 'prepared', offer: next });
        setChanged(true);
        setAgreed(false);
      } else if (code === 'not_offerable' && Array.isArray(details.problems)) {
        setLoaded({ kind: 'prepared', offer: { ...prepared, problems: details.problems as LibraryProblem[] } });
        setAgreed(false);
      } else if (code === 'consent_outdated' && details.consent && typeof details.consent === 'object') {
        const asked = details.consent as { version?: unknown; text?: unknown };
        if (typeof asked.version === 'string' && typeof asked.text === 'string') setConsent({ version: asked.version, text: asked.text });
        setAgreed(false);
      } else if (code === 'not_prepared') {
        setLoaded({ kind: 'none' });
      } else if (code === 'entry_removed' && prepared.entry) {
        setRemoved(true);
      } else {
        setError(offerErrorText(failure));
      }
    } finally {
      setSending(false);
    }
  };

  const withdrawRemoved = async (id: string) => {
    setWithdrawing(true);
    setError(null);
    try {
      await client.withdrawEntry(id);
      // The next offer makes a new entry.
      const offer = await client.preparedOffer(name, language());
      setLoaded({ kind: 'prepared', offer });
      setRemoved(false);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setWithdrawing(false);
    }
  };

  const shownTitle = loaded.kind === 'prepared' ? loaded.offer.title || title : loaded.kind === 'offered' ? loaded.title : title;
  const prepared = loaded.kind === 'prepared' ? loaded.offer : null;
  const problems = prepared?.problems ?? [];
  const warnings = prepared?.warnings ?? [];

  return (
    <dialog
      ref={ref}
      className="dialog offer-dialog"
      aria-labelledby="offer-title"
      data-widget={name}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id="offer-title">{t('Offer “{title}” to the gallery', { title: shownTitle })}</h2>
            <p className="dialog-lead">
              {t('Everyone with an account on this server can see what you offer in the gallery, and take a copy of it. This is exactly what they get.')}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>

        {loaded.kind === 'loading' && <p className="share-hint">{t('Loading…')}</p>}
        {loaded.kind === 'error' && (
          <div className="panel-notice" data-tone="danger" role="alert">
            <AlertIcon size={14} />
            <p>{loaded.message}</p>
            <button type="button" className="button button-small" onClick={() => (setLoaded({ kind: 'loading' }), setReloads((n) => n + 1))}>
              {t('Try again')}
            </button>
          </div>
        )}
        {loaded.kind === 'none' && (
          <section className="share-section offer-none" aria-label={t('Nothing prepared yet')}>
            <p className="offer-none-title">{t('Nothing is prepared for the gallery yet.')}</p>
            <p className="share-hint">
              {t('The builder makes a copy of the tile for it first: with made-up example data in place of yours, and without anything personal. You then see the copy here, and decide.')}
            </p>
            <button type="button" className="button button-primary" onClick={() => ask(prepareRequest(name))}>
              <WrenchIcon size={13} />
              {t('Ask the builder to prepare it')}
            </button>
          </section>
        )}
        {loaded.kind === 'offered' && (
          <section className="share-section" aria-label={t('Offered')}>
            <p className="panel-notice" data-tone="success" role="status">
              <CheckIcon size={14} />
              <span>
                {loaded.version > 1
                  ? t('Version {version} of “{title}” is in the gallery now. Everyone here can see it and take a copy.', { version: formatNumber(loaded.version), title: loaded.title })
                  : t('“{title}” is in the gallery now. Everyone here can see it and take a copy.', { title: loaded.title })}
              </span>
            </p>
            <a className="dialog-link" href="/gallery" onClick={(event) => (ref.current?.close(), linkTo('/gallery')(event))}>
              {t('Open the gallery')}
            </a>
          </section>
        )}

        {prepared && (
          <>
            {changed && (
              <p className="panel-notice" data-tone="muted" role="status">
                <AlertIcon size={14} />
                <span>{t('The copy changed since it was shown. This is the copy as it is now: look at it again before you offer it.')}</span>
              </p>
            )}
            {prepared.entry && !removed && (
              <p className="dialog-notice" role="note">
                {t('You offered this tile before. Offering it again makes a new version of your entry; copies others took keep the version they have.')}
              </p>
            )}
            {removed && prepared.entry && (
              <div className="panel-notice" data-tone="danger" role="alert">
                <AlertIcon size={14} />
                <p>{t('An administrator removed your entry of this tile from the gallery, so it gets no new version. Withdraw it first; your next offer is then a new entry.')}</p>
                <button type="button" className="button button-small" disabled={withdrawing} onClick={() => void withdrawRemoved(prepared.entry!)}>
                  {withdrawing && <SpinnerIcon size={12} />} {t('Withdraw it')}
                </button>
              </div>
            )}

            <section className="share-section" aria-labelledby="offer-preview">
              <h3 id="offer-preview" className="share-heading">
                {t('How it looks')}
              </h3>
              <div className="preview-try-slot offer-try" ref={setTrySlot} />
              <div className="tile offer-preview">
                <PreviewFrame
                  key={prepared.shown}
                  url={prepared.preview}
                  name={prepared.widget}
                  example={prepared.example}
                  title={prepared.title || title}
                  tokens={tokens}
                  tryIn={trySlot}
                />
              </div>
              <div className="offer-facts">
                <p className="gallery-card-title">{prepared.title || title}</p>
                {prepared.description && <p className="offer-description">{prepared.description}</p>}
                <ul className="gallery-facts">
                  {prepared.hasScript && prepared.contacts.length > 0 && (
                    <li>
                      <PlugIcon size={11} /> {t('Gets its data from {hosts}', { hosts: joinAnd(prepared.contacts) })}
                    </li>
                  )}
                  {prepared.wantsSecrets.map((secret) => (
                    <li key={secret}>
                      <KeyIcon size={11} /> {t('Needs {name}', { name: secret })}
                    </li>
                  ))}
                </ul>
                {prepared.project && (
                  <div className="offer-project" data-testid="offer-project">
                    <p className="field-hint">
                      {t('It goes with your project {name}, as your workspace has it now: whoever takes the tile is shown this, and on their yes it is set up in their workspace.', { name: prepared.project.name })}
                    </p>
                    <MainPackage p={prepared.project} />
                    <p className="field-hint">{t('Packages from PyPI, each checked against its hash: {n} in all', { n: String(prepared.project.packages.length) })}</p>
                    <PackagesList packages={prepared.project.packages} />
                    <Hosts hosts={prepared.project.hosts} />
                    {prepared.project.purpose && <p className="field-hint">{t('What it is for, as others will read it: {purpose}', { purpose: prepared.project.purpose })}</p>}
                  </div>
                )}
              </div>
            </section>

            {problems.length > 0 && (
              <section className="share-section offer-problems" aria-labelledby="offer-problems">
                <h3 id="offer-problems" className="share-heading">
                  {t('What has to change first')}
                </h3>
                <ul className="offer-problem-list">
                  {problems.map((problem, index) => (
                    <li key={`${problem.file}:${problem.line ?? ''}:${index}`} data-reason={problem.reason}>
                      <code>{problemPlace(problem)}</code>
                      {/* The hub's sentence in the page's language. */}
                      <span>{saidText(problem.message, problem.messageSaid)}</span>
                    </li>
                  ))}
                </ul>
                <p className="share-hint">{t('Nobody can wave these through: the builder changes the copy, and you look at it again.')}</p>
                <button type="button" className="button" onClick={() => ask(fixRequest(name))}>
                  <WrenchIcon size={13} />
                  {t('Ask the builder to change the copy')}
                </button>
              </section>
            )}

            {warnings.length > 0 && (
              <section className="share-section offer-warnings" aria-labelledby="offer-warnings">
                <h3 id="offer-warnings" className="share-heading">
                  {t('Worth a look')}
                </h3>
                <ul className="offer-problem-list">
                  {warnings.map((warning, index) => (
                    <li key={`${warning.file}:${warning.line ?? ''}:${index}`} data-reason={warning.reason}>
                      <code>{problemPlace(warning)}</code>
                      <span>{saidText(warning.message, warning.messageSaid)}</span>
                    </li>
                  ))}
                </ul>
                <p className="share-hint">{t('These stop nothing: you can offer it as it is.')}</p>
              </section>
            )}

            <section className="share-section" aria-labelledby="offer-files">
              <h3 id="offer-files" className="share-heading">
                {t('Every file of the copy')}
              </h3>
              {prepared.files.map((file) => (
                <OfferFile key={file.path} path={file.path} content={file.content} problems={problems.filter((p) => p.file === file.path)} />
              ))}
            </section>

            <section className="share-section offer-consent" aria-label={t('Consent')}>
              {consent && <p className="dialog-notice">{t('The text of the consent changed on the server. Read it again before you offer:')}</p>}
              <label className="offer-consent-choice">
                <input type="checkbox" checked={agreed} disabled={problems.length > 0} aria-describedby={consentId} onChange={(event) => setAgreed(event.target.checked)} />
                <span>{consent ? consent.text : consentText()}</span>
              </label>
              <p id={consentId} className="share-hint">
                {problems.length > 0
                  ? t('It can be offered once nothing has to change any more.')
                  : t('Consent text, version {version}. It is kept with your offer.', { version: consent?.version ?? LIBRARY_CONSENT_VERSION })}
              </p>
            </section>
          </>
        )}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          {prepared ? (
            <>
              <button type="button" className="button" onClick={() => ref.current?.close()}>
                {t('Cancel')}
              </button>
              <button
                type="button"
                className="button button-primary"
                disabled={!agreed || sending || problems.length > 0 || removed}
                onClick={() => void offer(prepared)}
              >
                {sending && <SpinnerIcon size={13} />}
                {t('Offer to the gallery')}
              </button>
            </>
          ) : (
            <>
              <span />
              <button type="button" className="button button-primary" onClick={() => ref.current?.close()}>
                {t('Done')}
              </button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

/** Why an offer was refused, where the dialog does not show the copy again. */
function offerErrorText(failure: unknown): string {
  if (failure instanceof HubError && failure.code === 'too_many_entries') return t('You have 50 entries in the gallery, the most an account may have. Withdraw one first.');
  if (failure instanceof HubError && failure.code === 'too_many_offers') return t('You made 10 offers in the last hour, the most there may be. Try again later.');
  return judgedErrorText(failure);
}

/** The hub judges copies of an account at most 20 times a minute; any other refusal in its words. */
function judgedErrorText(failure: unknown): string {
  if (failure instanceof HubError && failure.status === 429 && failure.code !== 'too_many_offers') {
    return t('Your copies were checked many times in the last minute. Wait a moment, then try again.');
  }
  return errorSentence(failure);
}

/** One file of the copy, as text with its line numbers; the lines with a problem marked. */
export function OfferFile({ path, content, problems }: { path: string; content: string; problems: LibraryProblem[] }) {
  const [open, setOpen] = useState(problems.length > 0);
  const marked = new Set(problems.map((p) => p.line).filter((line): line is number => line !== null));
  const size = new TextEncoder().encode(content).length;
  return (
    <details className="code-file" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-file={path}>
      <summary className="code-file-name">
        <code>{path}</code>
        <span className="code-file-size">{sizeText(size)}</span>
        {problems.length > 0 && (
          <span className="code-file-problems">
            <AlertIcon size={12} /> {t('{n} problem|{n} problems', { n: problems.length })}
          </span>
        )}
      </summary>
      {open && (
        <pre className="code-file-text code-lines" tabIndex={0} aria-label={path}>
          {linesOf(content).map((line, index) => (
            <span key={index} className="code-line" data-line={index + 1} data-problem={marked.has(index + 1) ? '' : undefined}>
              <ShownText text={line} />
              {'\n'}
            </span>
          ))}
        </pre>
      )}
    </details>
  );
}
