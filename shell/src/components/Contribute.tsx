// "Share with everyone": one's own entry of the library
// made into an idea of the product's gallery. The person types what the card says (in English, and in
// German when they like), the name of the idea's folder and the name they want to be credited by, or
// none; then agrees to the consent of its own, with its version. Only then does the hub make the
// folder, exactly as the library holds the entry, judge it as a gallery's idea is judged, and answer
// it. The page shows it file by file and gives it as one download; the person takes it to the
// gallery's repository themselves, with their own account there. Nothing is sent anywhere for it.
// On a hub with the gallery's App (`proposals`), the consent says more, and after the file-by-file
// view the person proposes it instead: the hub keeps it as shown, and an administrator sends it.
// A tile that runs a project of packages of the person's workspace goes with that project: when the
// gallery lacks it at that lock with those hosts, the folder projects/<name>/ made from the person's
// record goes with the tile's, shown file by file as well, and the consent names the package and the
// hosts. For such a folder the person says what the project is for, in English and in German, as its
// project.json says it: pre-filled with the gallery's purpose when the gallery has the project, else
// with the workspace's sentence. When the hub says before the folder that only the tile goes, these
// fields are not shown and no purpose is sent.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { GALLERY_CONSENT_VERSION, GALLERY_PROJECT_PURPOSE_MAX, GALLERY_PROPOSAL_CONSENT_VERSION, GALLERY_REPOSITORY_URL, type ContributionProject, type ContributionStanding, type ContributionResponse, type LibraryEntry, type LibraryFile, type LibraryProblem, type ProposalView } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { galleryConsentText, galleryProjectConsentText, galleryProposalConsentText, isPinFault, pinRequest, zipBytes } from '../gallery.ts';
import { navigate } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { AlertIcon, CheckIcon, CloseIcon, SpinnerIcon, WrenchIcon } from './icons.tsx';
import { OfferFile, problemPlace } from './Offer.tsx';

interface Props {
  entry: LibraryEntry;
  client: BoardClient;
  /** The hub proposes to the gallery through its App: the person proposes instead of downloading. */
  proposals: boolean;
  onClose: () => void;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TITLE_MAX = 80;
const DESCRIPTION_MAX = 500;
const CREDIT_MAX = 60;

/** Why it could not be made, in the page's words. */
function contributionError(error: unknown): string {
  if (error instanceof HubError) {
    if (error.code === 'invalid_credit') return t('A name to be credited by is a name as you write it, at most 60 characters: no handle, no mail address, no address of a site.');
    if (error.code === 'rate_limited') return t('That was many tries in a short time. Wait a while, then try again.');
    if (error.code === 'entry_removed') return t('An administrator removed this entry from the gallery here, so it cannot be shared with everyone.');
    if (error.code === 'changed') return t('You offered a new version of this tile meanwhile. Close this and open it again to share the version that is offered now.');
    if (error.code === 'proposal_open') return t('This tile has a proposal that has not ended yet. Take it back on its card, or wait until it ends.');
    if (error.code === 'too_many_proposals') return t('Five of your proposals wait for the administrator already. Take one back, or wait until they are answered.');
    if (error.code === 'proposals_full') return t('Many proposals wait on this server already. Try again later.');
    if (error.code === 'consent_outdated') return t('The consent text has changed. Close this and open it again to read the current one.');
  }
  return errorSentence(error);
}

export function ContributeDialog({ entry, client, proposals, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const consentId = useId();
  const [name, setName] = useState(entry.widget);
  const [credit, setCredit] = useState('');
  const [version, setVersion] = useState('1');
  const [enTitle, setEnTitle] = useState(entry.title);
  const [enDescription, setEnDescription] = useState(entry.description);
  const [deTitle, setDeTitle] = useState('');
  const [deDescription, setDeDescription] = useState('');
  // The project's purpose, for a tile whose project goes with it.
  const [standing, setStanding] = useState<ContributionStanding['project'] | 'loading' | 'unknown'>(entry.project ? 'loading' : null);
  const [purposeEn, setPurposeEn] = useState(entry.project?.purpose ?? '');
  const [purposeDe, setPurposeDe] = useState('');
  /** The hub asked for the purpose although the page thought only the tile goes (the gallery changed meanwhile). */
  const [purposeAsked, setPurposeAsked] = useState(false);
  const [purposeFault, setPurposeFault] = useState<{ field: 'en' | 'de'; text: string } | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What the hub could not take, with the folder as it would have been. */
  const [refused, setRefused] = useState<{ problems: LibraryProblem[]; files: LibraryFile[] } | null>(null);
  const [made, setMade] = useState<ContributionResponse | null>(null);
  const [proposed, setProposed] = useState<ProposalView | null>(null);
  const consentVersion = proposals ? GALLERY_PROPOSAL_CONSENT_VERSION : GALLERY_CONSENT_VERSION;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    if (!entry.project) return;
    let current = true;
    client.contributionStanding(entry.id).then(
      (answer) => {
        if (!current) return;
        setStanding(answer.project);
        // The gallery's purpose of its project, which this makes a new version of.
        if (answer.project?.gallery) {
          setPurposeEn(answer.project.gallery.en);
          setPurposeDe(answer.project.gallery.de ?? '');
        }
      },
      // Not known: the fields are shown, and the hub uses them only when the project goes along.
      () => current && setStanding('unknown'),
    );
    return () => {
      current = false;
    };
  }, [client, entry.id, entry.project]);

  const purposeShown = entry.project !== undefined && standing !== 'loading' && (purposeAsked || standing === 'unknown' || (standing !== null && standing.kind !== 'there'));

  const versionNumber = Number(version);
  const german = deTitle.trim() !== '' || deDescription.trim() !== '';
  const ready =
    NAME.test(name) &&
    Number.isInteger(versionNumber) &&
    versionNumber >= 1 &&
    enTitle.trim() !== '' &&
    enDescription.trim() !== '' &&
    (!german || (deTitle.trim() !== '' && deDescription.trim() !== '')) &&
    standing !== 'loading' &&
    (!purposeShown || purposeEn.trim() !== '') &&
    agreed;

  const typed = () => ({
    consent: consentVersion,
    name,
    credit: credit.trim() || null,
    version: versionNumber,
    entryVersion: entry.version,
    en: { title: enTitle.trim(), description: enDescription.trim() },
    de: german ? { title: deTitle.trim(), description: deDescription.trim() } : null,
    tags: entry.tags,
    // The yes names the project the consent named.
    ...(entry.project ? { project: entry.project.digest } : {}),
    ...(purposeShown ? { purpose: { en: purposeEn.trim(), de: purposeDe.trim() || null } } : {}),
  });

  const make = async () => {
    setSending(true);
    setError(null);
    setRefused(null);
    setPurposeFault(null);
    try {
      const answer = await client.contribute(entry.id, typed());
      setMade(answer);
    } catch (failure) {
      // What the project is for, said at its field.
      if (failure instanceof HubError && (failure.code === 'purpose_required' || failure.code === 'invalid_purpose')) {
        setPurposeAsked(true);
        setPurposeFault(
          failure.code === 'purpose_required'
            ? { field: 'en', text: t('Say in English what the project is for.') }
            : { field: failure.details.field === 'de' ? 'de' : 'en', text: t('At most {n} characters, and none that do not show or that change the direction of text.', { n: GALLERY_PROJECT_PURPOSE_MAX }) },
        );
      } else if (failure instanceof HubError && failure.code === 'not_shareable' && Array.isArray(failure.details.problems)) {
        const project = failure.details.project as ContributionProject | null | undefined;
        const files = Array.isArray(failure.details.files) ? (failure.details.files as LibraryFile[]) : [];
        // The project's folder with the tile's, by its path in the gallery, as its problems name it.
        const projectFiles = project && Array.isArray(project.files) ? project.files.map((f) => ({ path: `projects/${project.name}/${f.path}`, content: f.content })) : [];
        setRefused({ problems: failure.details.problems as LibraryProblem[], files: [...files, ...projectFiles] });
      } else setError(contributionError(failure));
    } finally {
      setSending(false);
    }
  };

  /** Proposes exactly the files shown, by their hash. */
  const propose = async () => {
    if (made?.kind !== 'propose') return;
    setSending(true);
    setError(null);
    try {
      setProposed(await client.propose(entry.id, { ...typed(), hash: made.hash }));
    } catch (failure) {
      setError(contributionError(failure));
    } finally {
      setSending(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dialog offer-dialog contribute-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id={titleId}>{t('Share “{title}” with everyone', { title: entry.title })}</h2>
            <p className="dialog-lead">
              {proposals
                ? t('This makes an idea for the gallery that every hub of this product follows, from your offer exactly as the gallery here holds it. This server proposes it there for you, once its administrator has looked at it.')
                : t('This makes an idea for the gallery that every hub of this product follows, from your offer exactly as the gallery here holds it. You take it there yourself, as a proposed change with your own account: nothing is sent from here.')}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>

        {made?.kind === 'zip' ? (
          <Made made={made} />
        ) : made?.kind === 'propose' ? (
          <ToPropose made={made} proposed={proposed} />
        ) : (
          <>
            <section className="share-section contribute-fields" aria-label={t('The idea')}>
              <label className="field">
                <span className="field-label">{t('Name of the idea')}</span>
                <input className="input" value={name} maxLength={40} spellCheck={false} onChange={(event) => setName(event.target.value)} aria-invalid={!NAME.test(name)} />
                <small className="field-hint">{t('Its folder in the gallery: lowercase letters, digits and hyphens.')}</small>
              </label>
              <label className="field">
                <span className="field-label">{t('Credit me as (optional)')}</span>
                <input className="input" value={credit} maxLength={CREDIT_MAX} placeholder={t('Your name, or leave it empty')} onChange={(event) => setCredit(event.target.value)} />
                <small className="field-hint">{t('Exactly as you type it, or no name at all. Nothing else of you goes with the idea: not your handle, your address or this server’s.')}</small>
              </label>
              <label className="field">
                <span className="field-label">{t('Version')}</span>
                <input className="input" type="number" min={1} value={version} onChange={(event) => setVersion(event.target.value)} />
                <small className="field-hint">{t('1 for a new idea; higher for a new version of an idea the gallery has.')}</small>
              </label>
              <fieldset className="contribute-texts">
                <legend>{t('The card in English')}</legend>
                <label className="field">
                  <span className="field-label">{t('Title')}</span>
                  <input className="input" value={enTitle} maxLength={TITLE_MAX} onChange={(event) => setEnTitle(event.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">{t('Description')}</span>
                  <textarea className="input" value={enDescription} maxLength={DESCRIPTION_MAX} rows={3} onChange={(event) => setEnDescription(event.target.value)} />
                </label>
                <small className="field-hint" data-testid="contribute-english-hint">{t('In English: everyone who looks at the gallery reads this card. It starts with your tile’s own title and description, which may be in another language.')}</small>
              </fieldset>
              <fieldset className="contribute-texts">
                <legend>{t('The card in German (optional, wanted)')}</legend>
                <label className="field">
                  <span className="field-label">{t('Title')}</span>
                  <input className="input" value={deTitle} maxLength={TITLE_MAX} onChange={(event) => setDeTitle(event.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">{t('Description')}</span>
                  <textarea className="input" value={deDescription} maxLength={DESCRIPTION_MAX} rows={3} onChange={(event) => setDeDescription(event.target.value)} />
                </label>
              </fieldset>
              {purposeShown && entry.project && (
                <>
                  <fieldset className="contribute-texts" data-testid="contribute-purpose">
                    <legend>{t('What the project {name} is for, in English', { name: entry.project.name })}</legend>
                    <label className="field">
                      <span className="field-label">{t('Purpose')}</span>
                      <textarea
                        className="input"
                        value={purposeEn}
                        maxLength={GALLERY_PROJECT_PURPOSE_MAX}
                        rows={2}
                        aria-invalid={purposeEn.trim() === '' || purposeFault?.field === 'en'}
                        onChange={(event) => setPurposeEn(event.target.value)}
                      />
                      <small className="field-hint">{t('In English: everyone who takes this tile reads it before they say yes to the project. Your workspace’s sentence may be in another language.')}</small>
                      {purposeFault?.field === 'en' && (
                        <small className="form-error" role="alert">
                          {purposeFault.text}
                        </small>
                      )}
                    </label>
                  </fieldset>
                  <fieldset className="contribute-texts">
                    <legend>{t('What the project {name} is for, in German (optional, wanted)', { name: entry.project.name })}</legend>
                    <label className="field">
                      <span className="field-label">{t('Purpose')}</span>
                      <textarea className="input" value={purposeDe} maxLength={GALLERY_PROJECT_PURPOSE_MAX} rows={2} aria-invalid={purposeFault?.field === 'de'} onChange={(event) => setPurposeDe(event.target.value)} />
                      {purposeFault?.field === 'de' && (
                        <small className="form-error" role="alert">
                          {purposeFault.text}
                        </small>
                      )}
                    </label>
                  </fieldset>
                </>
              )}
            </section>

            {refused && (
              <section className="share-section offer-problems" aria-labelledby="contribute-problems">
                <h3 id="contribute-problems" className="share-heading">
                  {t('The gallery would not take it as it is')}
                </h3>
                <ul className="offer-problem-list">
                  {refused.problems.map((problem, index) => (
                    <li key={`${problem.file}:${problem.line ?? ''}:${index}`} data-reason={problem.reason}>
                      <code>{problemPlace(problem)}</code>
                      <span>{saidText(problem.message, problem.messageSaid)}</span>
                    </li>
                  ))}
                </ul>
                <p className="share-hint">{t('Change the card’s texts, or have the builder change the copy and offer it again; then try once more.')}</p>
                {refused.problems.some(isPinFault) && (
                  <>
                    <p className="share-hint" data-testid="pin-hint">
                      {t('A tile shared with everyone loads scripts from elsewhere only at an exact version and with their hash, so that what was checked is what runs. Your builder can add both.')}
                    </p>
                    <button
                      type="button"
                      className="button"
                      onClick={() => {
                        client.askBuilder(pinRequest(entry.widget));
                        ref.current?.close();
                        navigate('/');
                      }}
                    >
                      <WrenchIcon size={13} />
                      {t('Ask the builder to change the copy')}
                    </button>
                  </>
                )}
                {refused.files.map((file) => (
                  <OfferFile key={file.path} path={file.path} content={file.content} problems={refused.problems.filter((p) => p.file === file.path)} />
                ))}
              </section>
            )}

            <section className="share-section offer-consent" aria-label={t('Consent')}>
              <label className="offer-consent-choice">
                <input type="checkbox" checked={agreed} aria-describedby={consentId} onChange={(event) => setAgreed(event.target.checked)} />
                <span>
                  {proposals ? galleryProposalConsentText() : galleryConsentText()}
                  {entry.project && <span data-testid="consent-project"> {galleryProjectConsentText(entry.project)}</span>}
                </span>
              </label>
              <p id={consentId} className="share-hint">
                {t('Consent text, version {version}. It is kept with the idea’s folder here.', { version: consentVersion })}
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
          {made?.kind === 'propose' && !proposed ? (
            <>
              <button type="button" className="button" onClick={() => ref.current?.close()}>
                {t('Cancel')}
              </button>
              <button type="button" className="button button-primary" disabled={sending} onClick={() => void propose()}>
                {sending && <SpinnerIcon size={13} />}
                {t('Propose it')}
              </button>
            </>
          ) : made ? (
            <button type="button" className="button" onClick={() => ref.current?.close()}>
              {t('Close')}
            </button>
          ) : (
            <>
              <button type="button" className="button" onClick={() => ref.current?.close()}>
                {t('Cancel')}
              </button>
              <button type="button" className="button button-primary" disabled={!ready || sending} onClick={() => void make()}>
                {sending && <SpinnerIcon size={13} />}
                {t('Make the idea’s folder')}
              </button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

/**
 * The project the tile runs, as the folder goes with it: none, the gallery's as it is, or the folder
 * projects/<name>/ made from the person's record (new, or a new version of the gallery's), file by file.
 */
function ProjectFolder({ project }: { project: ContributionProject | null }) {
  if (!project) return null;
  if (project.kind === 'there') {
    return (
      <p className="panel-notice" data-tone="muted" data-testid="contribute-project-there">
        <CheckIcon size={14} />
        <span>{t('The gallery has the project {name} with this lock and these hosts already, at version {version}: only the tile goes, and it uses that.', { name: project.name, version: project.to })}</span>
      </p>
    );
  }
  return (
    <section className="share-section" aria-labelledby="contribute-project" data-testid="contribute-project">
      <h3 id="contribute-project" className="share-heading">
        {t('Every file of projects/{name}/', { name: project.name })}
      </h3>
      <p className="share-hint">
        {project.kind === 'new'
          ? t('The gallery does not have the project {name} yet. It goes with the tile, made from your workspace’s project as it is now: version {version}.', { name: project.name, version: project.to })
          : t('The gallery has the project {name} at another lock or with other hosts, at version {from}. This makes version {version} of it from your workspace’s project; every tile of the gallery that names it gets that version.', { name: project.name, from: project.from ?? 0, version: project.to })}
      </p>
      {project.files.map((file) => (
        <OfferFile key={file.path} path={`projects/${project.name}/${file.path}`} content={file.content} problems={[]} />
      ))}
    </section>
  );
}

/** The folder as it was made, to be proposed: every file, and what happens after. */
function ToPropose({ made, proposed }: { made: Extract<ContributionResponse, { kind: 'propose' }>; proposed: ProposalView | null }) {
  return (
    <>
      {proposed ? (
        <p className="panel-notice" data-tone="success" role="status" data-testid="proposed">
          <CheckIcon size={14} />
          <span>{t('Proposed. This server’s administrator looks at it first; its card says where it stands, and you can take it back while it waits.')}</span>
        </p>
      ) : (
        <p className="panel-notice" data-tone="success" role="status">
          <CheckIcon size={14} />
          <span>{t('The folder {name}/ is ready. Look at every file, then propose it.', { name: made.name })}</span>
        </p>
      )}
      <section className="share-section" aria-labelledby="contribute-files">
        <h3 id="contribute-files" className="share-heading">
          {t('Every file of {name}/', { name: made.name })}
        </h3>
        {made.files.map((file) => (
          <OfferFile key={file.path} path={file.path} content={file.content} problems={[]} />
        ))}
      </section>
      <ProjectFolder project={made.project} />
      <section className="share-section" aria-labelledby="contribute-where">
        <h3 id="contribute-where" className="share-heading">
          {t('Where it goes')}
        </h3>
        <p>{t('This server’s administrator looks at it and sends it to the gallery’s repository as a proposed change of tiles/{name}/, named as proposed by your handle on this server. A maintainer there decides whether it is taken.', { name: made.name })}</p>
        <p className="panel-notice" data-tone="muted">
          <AlertIcon size={14} />
          <span>{t('Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.')}</span>
        </p>
      </section>
    </>
  );
}

/** The folder as it was made: every file, one download, and where it goes. */
function Made({ made }: { made: Extract<ContributionResponse, { kind: 'zip' }> }) {
  const href = useMemo(() => URL.createObjectURL(new Blob([zipBytes(made.zip) as BlobPart], { type: 'application/zip' })), [made.zip]);
  useEffect(() => () => URL.revokeObjectURL(href), [href]);
  return (
    <>
      <p className="panel-notice" data-tone="success" role="status">
        <CheckIcon size={14} />
        <span>{t('The folder {name}/ is ready. Look at every file, then download it.', { name: made.name })}</span>
      </p>
      <section className="share-section" aria-labelledby="contribute-files">
        <h3 id="contribute-files" className="share-heading">
          {t('Every file of {name}/', { name: made.name })}
        </h3>
        {made.files.map((file) => (
          <OfferFile key={file.path} path={file.path} content={file.content} problems={[]} />
        ))}
      </section>
      <ProjectFolder project={made.project} />
      <section className="share-section">
        <a className="button button-primary contribute-download" href={href} download={`${made.name}.zip`}>
          {t('Download {name}.zip', { name: made.name })}
        </a>
      </section>
      <section className="share-section" aria-labelledby="contribute-where">
        <h3 id="contribute-where" className="share-heading">
          {t('Where it goes')}
        </h3>
        <p>
          {made.project && made.project.files.length > 0
            ? t('Unpack it at the top of a checkout of the gallery’s repository, where it adds tiles/{name}/ and projects/{project}/, and propose that as one change with your own account there: one tile and its project per proposal, nothing outside their folders. Its check runs on it, and a maintainer reads it before it is taken.', { name: made.name, project: made.project.name })
            : t('Unpack it at the top of a checkout of the gallery’s repository, where it adds tiles/{name}/, and propose that as a change with your own account there: one tile per proposal, nothing outside its folder. Its check runs on it, and a maintainer reads it before it is taken.', { name: made.name })}
        </p>
        {made.repository || GALLERY_REPOSITORY_URL ? (
          <p className="contribute-repository" data-testid="repository">
            <a href={made.repository || GALLERY_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
              {/* i18n-ignore: an address */}
              {made.repository || GALLERY_REPOSITORY_URL}
            </a>
          </p>
        ) : (
          <p className="share-hint" data-testid="no-repository">
            {t('The gallery’s repository has no public address yet. Keep the download until it has one.')}
          </p>
        )}
        <p className="panel-notice" data-tone="muted">
          <AlertIcon size={14} />
          <span>{t('Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.')}</span>
        </p>
      </section>
    </>
  );
}
