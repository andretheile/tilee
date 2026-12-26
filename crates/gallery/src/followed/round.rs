//! How the hub gets what its galleries have.
//!
//! The product's own gallery comes with the product, in a folder, which is read when the hub starts. A gallery with an
//! address is asked a minute after that, every six hours, and when an administrator wants it. Both are read the same way:
//! the index first, and then the files of whatever is new in it. Something that is as it should be is listed, and it
//! stays when a newer version of it is not taken. What the index names no more goes. What could not be had this time stays
//! as it is. The looks of a gallery come at the end, all in one file, which a gallery without looks does not have.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use tilee_check::gallery::{Files, Idea, Index, Listed, Looks, NotListed, Project};
use tilee_check::{Problem, Reason};
use tilee_kit::{Answer, Kit};
use tilee_net::{Failure, File, Net, StatusCode, Url};
use tilee_rules::text;
use tokio::task::spawn_blocking;
use tokio::time::Instant;

use super::Followed;
use super::kept::{Before, Kept, Kind, Place, Refused, Shown, Sound, Source, Went};
use super::looks::{CameLooks, licence};

const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// When the first round comes after the start of the hub.
const AT_FIRST: Duration = Duration::from_secs(60);
/// How often it is looked whether an administrator wants a round, which another process writes down.
const LOOK_WHETHER_WANTED: Duration = Duration::from_secs(30);
/// How long one file may take, and one gallery.
const FILE: Duration = Duration::from_secs(10);
const GALLERY: Duration = Duration::from_secs(2 * 60);
/// The most bytes that are kept of a gallery.
const MOST: usize = 64 * 1024 * 1024;
/// Why the rest of a gallery comes another time.
const LATE: &str = "the round ran out of time; the rest keeps what the hub had";
/// How much is said of what was missing in an answer.
const PARTLY: (usize, usize) = (5, 600);

/// The ideas that everybody is shown are others than before.
#[derive(Clone)]
pub struct IdeasChanged;

/// The same of the looks.
#[derive(Clone)]
pub struct LooksChanged;

pub struct Rounds {
    kit: Arc<Kit>,
    net: Net,
    followed: Arc<[Followed]>,
}

/// Reads the product's own gallery in `product`, and asks the others from now on.
pub fn begin(kit: &Arc<Kit>, net: Net, followed: &Arc<[Followed]>, product: PathBuf) {
    let rounds = Arc::new(Rounds { kit: Arc::clone(kit), net, followed: Arc::clone(followed) });
    let of = Arc::clone(&rounds);
    let follows = kit.change_all(move |all| Kept::of(all).follow(&of.followed));
    let (of, own) = (Arc::clone(&rounds), followed.iter().find(|one| one.id.is_product()).cloned());
    kit.work.begin(async move {
        let read = async {
            follows.await?;
            let Some(own) = own else { return Ok(()) };
            of.read(&own, &From::Folder(product)).await.map(drop)
        };
        if let Err(error) = read.await {
            of.kit.log.warn("gallery.build-failed", &[("error", &format_args!("{error:#}"))]);
        }
    });
    let round = kit.work.every("galleries", EVERY, move || Arc::clone(&rounds).ask_all());
    if followed.iter().all(|one| one.address.is_none()) {
        return;
    }
    let (of, wanted) = (Arc::clone(kit), round.clone());
    kit.work.every("galleries-wanted", LOOK_WHETHER_WANTED, move || {
        let (of, wanted) = (Arc::clone(&of), wanted.clone());
        async move {
            if of.look_at_all(|all| Ok(Kept::of(all).is_wanted()?)).await? {
                wanted.soon();
            }
            Ok(())
        }
    });
    kit.work.stay(async move {
        tokio::time::sleep(AT_FIRST).await;
        round.soon();
    });
}

/// Where a gallery is read.
enum From {
    Folder(PathBuf),
    Address { net: Net, address: String, until: Instant },
}

impl From {
    fn source(&self) -> Source {
        match self {
            Self::Folder(_) => Source::Build,
            Self::Address { .. } => Source::Fetch,
        }
    }

    /// A file of `most` bytes at most, or nothing when there is none such: that is the fault of whoever made the gallery.
    /// The error is why it cannot be had now.
    async fn file(&self, name: &str, most: usize) -> Result<Option<Vec<u8>>, String> {
        match self {
            Self::Folder(folder) => in_folder(folder, name, most).await,
            Self::Address { net, address, until } => match at_address(net, address, *until, name, most).await? {
                Ok(bytes) => Ok(Some(bytes)),
                Err(Failure::TooLarge { .. }) => Ok(None),
                Err(failure) => Err(said(&failure)),
            },
        }
    }

    /// The same of a file that a gallery may do without: nothing when it does.
    async fn file_if_any(&self, name: &str, most: usize) -> Result<Option<Vec<u8>>, String> {
        match self {
            Self::Folder(folder) => in_folder(folder, name, most).await,
            Self::Address { net, address, until } => match at_address(net, address, *until, name, most).await? {
                Ok(bytes) => Ok(Some(bytes)),
                Err(Failure::Status { status: StatusCode::NOT_FOUND | StatusCode::GONE, .. }) => Ok(None),
                Err(failure) => Err(said(&failure)),
            },
        }
    }

    fn is_late(&self) -> bool {
        matches!(self, Self::Address { until, .. } if *until <= Instant::now())
    }
}

async fn in_folder(folder: &Path, name: &str, most: usize) -> Result<Option<Vec<u8>>, String> {
    let file = folder.join(name);
    spawn_blocking(move || read(&file, most)).await.map_err(|error| error.to_string())
}

async fn at_address(net: &Net, address: &str, until: Instant, name: &str, most: usize) -> Result<Result<Vec<u8>, Failure>, String> {
    let url = Url::parse(&format!("{address}/{name}")).map_err(|error| error.to_string())?;
    let within = FILE.min(until.saturating_duration_since(Instant::now()));
    let file = File { client: "Tilee-gallery/1", accept: "application/json, text/plain;q=0.9, */*;q=0.1", stays: "a gallery's files are", within, most };
    Ok(net.file(&url, &file).await.map(Into::into))
}

fn said(failure: &Failure) -> String {
    format!("{}: {failure}", failure.code())
}

fn read(file: &Path, most: usize) -> Option<Vec<u8>> {
    let about = file.symlink_metadata().ok()?;
    (about.is_file() && about.len() <= most as u64).then(|| std::fs::read(file).ok()).flatten()
}

/// What came of one reading.
#[derive(Default)]
struct Came {
    listed: usize,
    failed: usize,
    /// What anybody is shown may be another now.
    changed: bool,
    /// What could not be had this time.
    partly: Vec<String>,
}

/// What became of one thing.
enum Became {
    Listed,
    /// It was not taken. `unlisted` says whether it was listed until now.
    Refused {
        unlisted: bool,
    },
    /// This is why nobody can tell yet.
    Later(String),
}

impl Rounds {
    async fn ask_all(self: Arc<Self>) -> Answer<()> {
        for one in &*self.followed {
            let Some(address) = &one.address else { continue };
            let id = one.id.clone();
            self.kit.change_all(move |all| Ok(Kept::of(all).asks(&id)?)).await?;
            let until = Instant::now() + self.kit.tuning.wait("gallery", GALLERY);
            let went = self.read(one, &From::Address { net: self.net.clone(), address: address.clone(), until }).await?;
            let id = one.id.clone();
            self.kit.change_all(move |all| Ok(Kept::of(all).went(&id, &went)?)).await?;
        }
        Ok(())
    }

    /// Reads a gallery.
    async fn read(&self, one: &Followed, from: &From) -> Answer<Went> {
        let (log, source) = (&self.kit.log, from.source());
        let index = match index(from).await {
            Ok(index) => index,
            Err(why) => {
                log.warn("gallery.failed", &[("gallery", &one.id), ("from", &source), ("why", &why)]);
                return Ok(Went::Not(text::first_units(&why, 300).to_owned()));
            }
        };
        let place = Arc::new(Place { gallery: one.id.clone(), source });
        let Came { mut listed, mut failed, changed, mut partly } = self.take(&place, from, index).await?;
        if changed {
            self.kit.tell(&IdeasChanged);
        }
        let looks = self.take_looks(&place, from).await?;
        if looks.changed {
            self.kit.tell(&LooksChanged);
        }
        listed += looks.listed;
        failed += looks.failed;
        partly.extend(looks.partly);
        partly.dedup();
        let partly = partly.iter().take(PARTLY.0).map(String::as_str).collect::<Vec<_>>().join("; ");
        let partly = text::first_units(&partly, PARTLY.1);
        log.info("gallery.round", &[("gallery", &one.id), ("from", &source), ("listed", &listed), ("failed", &failed), ("partly", &partly)]);
        Ok(if partly.is_empty() { Went::Well } else { Went::Partly(partly.to_owned()) })
    }

    /// Takes what is new in the index of a gallery, and forgets what is not in it any more.
    async fn take(&self, place: &Arc<Place>, from: &From, index: Index) -> Answer<Came> {
        let (mut came, mut names, mut unnamed) = (Came::default(), Vec::new(), 0);
        // The projects come first: an idea may name one.
        let all = [(Kind::Project, index.projects), (Kind::Idea, index.ideas)];
        for (kind, things) in &all {
            let named = |thing: &Result<Listed, NotListed>| thing.as_ref().map_or_else(|not| not.name.clone(), |listed| Some(listed.name.clone()));
            let its: Vec<_> = things.iter().filter_map(named).collect();
            unnamed += things.len() - its.len();
            names.push((*kind, its));
        }
        let at = Arc::clone(place);
        let begun = self.kit.change_all(move |all| {
            let kept = Kept::of(all);
            let mut gone = false;
            for (kind, names) in names {
                gone |= kept.keep_only(kind, &at, &names)?;
            }
            Ok((gone, kept.bytes(&at)?))
        });
        let (gone, mut held) = begun.await?;
        came.changed = gone;
        'all: for (kind, things) in all {
            let at = Arc::clone(place);
            let mut before = self.kit.look_at_all(move |all| Ok(Kept::of(all).before(kind, &at)?)).await?;
            for thing in things {
                let (name, bytes, had, became) = match thing {
                    Err(NotListed { name: None, .. }) => continue,
                    Err(NotListed { name: Some(name), problems }) => (name.clone(), 0, 0, self.refuse_unlisted(kind, place, name, problems).await?),
                    Ok(listed) => {
                        let before = before.remove(&listed.name).unwrap_or_default();
                        if before.is_judged(&listed.digest()) {
                            continue;
                        }
                        if from.is_late() {
                            came.partly.push(LATE.into());
                            break 'all;
                        }
                        let had = before.bytes();
                        (listed.name.clone(), listed.size(), had, self.judge(kind, place, from, listed, before, MOST + had - held).await?)
                    }
                };
                match became {
                    Became::Listed => {
                        held = held + bytes - had;
                        came.listed += 1;
                        came.changed = true;
                    }
                    Became::Refused { unlisted } => {
                        held -= if unlisted { had } else { 0 };
                        came.failed += 1;
                        came.changed |= unlisted;
                    }
                    Became::Later(why) => came.partly.push(format!("{}{name}: {why}", if kind == Kind::Project { "projects/" } else { "" })),
                }
            }
        }
        match unnamed {
            0 => {}
            1 => came.partly.push("1 idea of the index had no idea's name and was left out".into()),
            more => came.partly.push(format!("{more} ideas of the index had no idea's name and were left out")),
        }
        Ok(came)
    }

    /// Takes the looks of a gallery. When its list cannot be had, or is none, all stays as it was.
    async fn take_looks(&self, place: &Arc<Place>, from: &From) -> Answer<Came> {
        let (mut came, licence) = (Came::default(), licence(&place.gallery));
        if from.is_late() {
            came.partly.push(LATE.into());
            return Ok(came);
        }
        let looks = match from.file_if_any(Looks::FILE, Looks::MAX_BYTES).await {
            Ok(None) => Ok(Looks(Vec::new())),
            Ok(Some(bytes)) => spawn_blocking(move || Looks::read(&bytes, licence)).await.map_err(std::io::Error::from)?,
            Err(why) => Err(format!("{}: {why}", Looks::FILE)),
        };
        let looks = match looks {
            Ok(looks) => looks,
            Err(why) => {
                came.partly.push(why);
                return Ok(came);
            }
        };
        let at = Arc::clone(place);
        let CameLooks { listed, refused, unnamed, changed } = self.kit.change_all(move |all| Kept::of(all).take_looks(&at, &looks)).await?;
        for (name, problems) in &refused {
            say_refused(&self.kit, Kind::Look, place, name, problems);
        }
        match unnamed {
            0 => {}
            1 => came.partly.push(format!("1 look of {} had no look's name and was left out", Looks::FILE)),
            more => came.partly.push(format!("{more} looks of {} had no look's name and were left out", Looks::FILE)),
        }
        Ok(Came { listed, failed: refused.len(), changed, ..came })
    }

    /// Gets the files of something in an index and judges them. There is `room` for so many bytes.
    async fn judge(&self, kind: Kind, place: &Arc<Place>, from: &From, listed: Listed, before: Before, room: usize) -> Answer<Became> {
        let judged = if let Some(problem) = before.listed.as_ref().and_then(|before| listed.older_than(before.version)) {
            Err(vec![problem])
        } else if listed.size() > room {
            return Ok(Became::Later(format!("the gallery holds more than {} MB of files, the most the hub keeps of one", MOST / 1024 / 1024)));
        } else {
            let mut files = Files::new();
            for file in &listed.files {
                match from.file(&listed.address(&file.path), file.size).await {
                    Ok(Some(bytes)) => _ = files.insert(file.path.clone(), bytes),
                    // What it is judged by.
                    Ok(None) => {}
                    Err(why) => return Ok(Became::Later(why)),
                }
            }
            judged(kind, place, listed.clone(), files).await?
        };
        let at = Arc::clone(place);
        let keep = self.kit.change_all(move |all| {
            let kept = Kept::of(all);
            let digest = listed.digest().to_string();
            // The rules say something else now about the very version that is listed.
            let unlisted = before.listed.is_some_and(|before| before.digest == digest);
            let (problems, digest) = match judged {
                Err(problems) => (problems, digest),
                Ok(sound) => match kept.lacks_project(&at, &digest, &sound)? {
                    None => {
                        kept.list(&at, &listed, &sound)?;
                        return Ok(None);
                    }
                    Some((problem, digest)) => (vec![problem], digest),
                },
            };
            if unlisted {
                kept.unlist(kind, &at, &listed.name)?;
            }
            let title = listed.words.as_ref().map_or("", |words| &words.en.title);
            kept.refuse(kind, &at, &Refused { name: &listed.name, version: listed.version, digest: &digest, title, problems: &problems })?;
            Ok(Some((listed.name, problems, unlisted)))
        });
        Ok(match keep.await? {
            None => Became::Listed,
            Some((name, problems, unlisted)) => {
                say_refused(&self.kit, kind, place, &name, &problems);
                Became::Refused { unlisted }
            }
        })
    }

    /// Keeps that the index does not describe something as it should.
    async fn refuse_unlisted(&self, kind: Kind, place: &Arc<Place>, name: String, problems: Vec<Problem>) -> Answer<Became> {
        say_refused(&self.kit, kind, place, &name, &problems);
        let at = Arc::clone(place);
        self.kit.change_all(move |all| Kept::of(all).refuse(kind, &at, &Refused { name: &name, version: 0, digest: "", title: &name, problems: &problems })).await?;
        Ok(Became::Refused { unlisted: false })
    }
}

/// Judges something once more, by the files that are kept of it and by the rules of now, because somebody takes it: what is
/// wrong with it. Nobody is shown it any more then.
pub async fn judge_again(kit: &Kit, kind: Kind, shown: &Shown) -> Answer<Vec<Problem>> {
    let (place, of) = (shown.place(), shown.clone());
    let Some((listed, files)) = kit.look_at_all(move |all| Ok(Kept::of(all).judged(kind, &of)?)).await? else { return Ok(Vec::new()) };
    let Err(problems) = judged(kind, &place, listed.clone(), files).await? else { return Ok(Vec::new()) };
    say_refused(kit, kind, &place, &listed.name, &problems);
    let problems = kit.change_all(move |all| {
        let title = listed.words.as_ref().map_or("", |words| &words.en.title);
        Kept::of(all).unlist(kind, &place, &listed.name)?;
        Kept::of(all).refuse(kind, &place, &Refused { name: &listed.name, version: listed.version, digest: "", title, problems: &problems })?;
        Ok(problems)
    });
    let problems = problems.await?;
    kit.tell(&IdeasChanged);
    Ok(problems)
}

async fn judged(kind: Kind, place: &Place, listed: Listed, files: Files) -> Answer<Result<Sound, Vec<Problem>>> {
    let licence = licence(&place.gallery);
    let judge = move || match kind {
        Kind::Idea => Idea::judge(&listed, files, licence).map(|idea| Sound::Idea(idea.into())),
        Kind::Project => Project::judge(&listed, files).map(|project| Sound::Project(project.into())),
        Kind::Look => unreachable!("no index names a look"),
    };
    Ok(spawn_blocking(judge).await.map_err(std::io::Error::from)?)
}

fn say_refused(kit: &Kit, kind: Kind, place: &Place, name: &str, problems: &[Problem]) {
    let event = match kind {
        Kind::Idea => "gallery.idea-failed",
        Kind::Project => "gallery.project-failed",
        Kind::Look => "gallery.look-failed",
    };
    let reasons: BTreeSet<_> = problems.iter().map(|problem| problem.reason).collect();
    let reasons = reasons.iter().map(Reason::to_string).collect::<Vec<_>>().join(",");
    kit.log.info(event, &[("gallery", &place.gallery), ("from", &place.source), ("name", &name), ("reasons", &reasons)]);
}

/// What a gallery says it has. The error is why that is not known.
async fn index(from: &From) -> Result<Index, String> {
    match (from.file(Index::FILE, Index::MAX_BYTES).await?, from) {
        (Some(bytes), _) => spawn_blocking(move || Index::read(&bytes)).await.map_err(|error| error.to_string())?,
        // This build brings none.
        (None, From::Folder(_)) => Ok(Index { ideas: Vec::new(), projects: Vec::new() }),
        (None, From::Address { .. }) => Err("index.json is larger than 1 MB".into()),
    }
}
