//! What is stored of the galleries, as one question about all accounts sees it.
//!
//! `gallery_ideas`, `gallery_projects` and `gallery_looks` have what is listed, `gallery_refusals`, `gallery_project_refusals`
//! and `gallery_look_refusals` what was not taken, with what is wrong with it. Something can be in both: a version that is
//! listed, and a newer one that was not taken. What an administrator hid is in `gallery_marks`, `gallery_project_marks` and
//! `gallery_look_marks`, which no gallery changes.

use std::collections::HashMap;
use std::fmt;

use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{Connection, OptionalExtension as _, Params, Row, ToSql, params};
use serde_json::{Value, to_string};
use tilee_check::Problem;
use tilee_check::gallery::{About, Card, Files, Idea, Listed, Project, RULES};
use tilee_kit::{Answer, Everyone, Time};
use tilee_rules::json::{parse, stringify_indented};
use tilee_rules::projects::{Lock, Packages};
use tilee_rules::taken::{File, MANIFEST};
use tilee_rules::text;

use super::Followed;
use crate::ids::GalleryId;
use crate::{json, unreadable};

type Result<T> = rusqlite::Result<T>;

pub struct Kept<'a> {
    db: &'a Connection,
    pub(super) now: Time,
}

/// A gallery as it comes with the product, or as it is at its address.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub gallery: GalleryId,
    pub source: Source,
}

/// Of two that have the same version of something, the first is shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Source {
    Build,
    Fetch,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Idea,
    Project,
    /// It is in no index, and one file is all of it (`super::looks`).
    Look,
}

/// Something of a gallery that is as it should be.
pub enum Sound {
    Idea(Box<Idea>),
    Project(Box<Project>),
}

/// What there is of something already, when its gallery is read again.
#[derive(Default)]
pub struct Before {
    pub listed: Option<Version>,
    /// The digests that these rules judged: of the version that is listed, and of the one that was not taken.
    judged: Vec<String>,
}

pub struct Version {
    pub version: u32,
    pub digest: String,
    pub bytes: usize,
}

/// Something that was not taken.
pub struct Refused<'a> {
    pub name: &'a str,
    /// 0 when nobody can tell.
    pub version: u32,
    /// So that the same is not judged again; empty when it is.
    pub digest: &'a str,
    pub title: &'a str,
    pub problems: &'a [Problem],
}

/// Something that everybody is shown, without what it says of itself, which is the same for as long as `digest` is.
#[derive(Clone)]
pub struct Shown {
    pub gallery: GalleryId,
    pub name: String,
    pub digest: String,
    /// How often an idea was taken.
    pub taken: u32,
    source: Source,
}

/// How an idea stands for whoever took it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stands {
    /// Everybody is shown it.
    Listed,
    /// An administrator hid it, its project or its gallery.
    Hidden,
    /// Its gallery has it no more, or not as it should be, or is followed no more.
    Gone,
}

/// What an idea has.
pub struct StoredIdea {
    pub card: Card,
    pub files: Vec<File>,
    pub has_script: bool,
    /// Whom its script asks.
    pub contacts: Vec<String>,
    pub wants_secrets: Vec<String>,
    /// The project of its gallery that it runs.
    pub project: Option<String>,
    pub size: usize,
}

/// An idea that is listed.
pub struct ListedIdea {
    pub gallery: GalleryId,
    pub name: String,
    pub source: Source,
    pub version: u32,
    pub card: Card,
    pub has_script: bool,
    /// Whom its script asks.
    pub contacts: Vec<String>,
    pub project: Option<String>,
    pub taken: u32,
    /// An administrator hid it, or its gallery.
    pub hidden: bool,
    pub left_out: Option<LeftOut>,
}

/// Why nobody is shown an idea that names a project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeftOut {
    Hidden,
    Failed,
    Missing,
}

/// A project that is listed.
pub struct ListedProject {
    pub gallery: GalleryId,
    pub name: String,
    pub source: Source,
    pub version: u32,
    pub about: About,
    pub hidden: bool,
    /// The ideas that name it.
    pub ideas: Vec<String>,
}

/// Something that was not taken, for an administrator.
pub struct NotTaken {
    pub kind: Kind,
    pub gallery: GalleryId,
    pub name: String,
    pub source: Source,
    pub version: u32,
    pub title: String,
    pub faults: Vec<Fault>,
    pub at: String,
    pub hidden: bool,
    /// Another version of it stays listed.
    pub beside_listed: bool,
}

/// What an administrator is told of a problem.
#[derive(serde::Deserialize)]
pub struct Fault {
    pub file: String,
    pub line: Option<u32>,
    pub message: String,
}

/// How it goes with a gallery that is followed.
pub struct State {
    pub hidden: bool,
    pub listed: u32,
    pub failed: u32,
    /// The same of its looks.
    pub looks: (u32, u32),
    /// None when it has no address.
    pub asked: Option<Asked>,
}

/// How it went when a gallery was asked for what it has.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Went {
    Well,
    /// This was missing.
    Partly(String),
    /// This is why it gave nothing.
    Not(String),
}

/// The same, as it is told.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asked {
    pub at: Option<String>,
    pub answered: Option<String>,
    pub failed: Option<String>,
    /// Why it failed, or what was missing in its answer.
    pub why: Option<String>,
    /// When an administrator wanted it asked.
    pub wanted: Option<String>,
}

impl Source {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::Build => "build",
            Self::Fetch => "fetch",
        }
    }
}

impl Kind {
    /// The id of something of a gallery, as [`crate::Id`] reads it.
    pub fn id(self, gallery: &GalleryId, name: &str) -> String {
        match self {
            Self::Idea => format!("gi_{gallery}_{name}"),
            Self::Project => format!("gj_{gallery}_{name}"),
            Self::Look => format!("gl_{gallery}_{name}"),
        }
    }

    const fn listed(self) -> &'static str {
        match self {
            Self::Idea => "gallery_ideas",
            Self::Project => "gallery_projects",
            Self::Look => "gallery_looks",
        }
    }

    const fn refused(self) -> &'static str {
        match self {
            Self::Idea => "gallery_refusals",
            Self::Project => "gallery_project_refusals",
            Self::Look => "gallery_look_refusals",
        }
    }

    /// Where an administrator's marks are.
    const fn marks(self) -> &'static str {
        match self {
            Self::Idea => "gallery_marks",
            Self::Project => "gallery_project_marks",
            Self::Look => "gallery_look_marks",
        }
    }
}

impl NotTaken {
    pub fn id(&self) -> String {
        self.kind.id(&self.gallery, &self.name)
    }
}

impl Sound {
    fn kind(&self) -> Kind {
        match self {
            Self::Idea(_) => Kind::Idea,
            Self::Project(_) => Kind::Project,
        }
    }
}

impl Shown {
    pub fn place(&self) -> Place {
        Place { gallery: self.gallery.clone(), source: self.source }
    }
}

impl StoredIdea {
    /// Its files as a tile gets them: its manifest has the words of the card in each language of it, so that the title
    /// follows whoever looks, as that of a starter does.
    pub(crate) fn files_to_take(&self) -> Vec<File> {
        let with_words = |file: &File| if file.path == MANIFEST { self.with_words(&file.content) } else { None };
        self.files.iter().map(|file| with_words(file).map_or_else(|| file.clone(), |content| File { path: file.path.clone(), content })).collect()
    }

    fn with_words(&self, manifest: &str) -> Option<String> {
        let mut manifest = parse(manifest).ok()?;
        let fields = manifest.as_object_mut()?;
        for (language, words) in [("en", Some(&self.card.words.en)), ("de", self.card.words.de.as_ref())] {
            let Some(words) = words else { continue };
            let mut own = fields.get(language).and_then(Value::as_object).cloned().unwrap_or_default();
            own.insert("title".into(), words.title.clone().into());
            if !text::trim(&words.description).is_empty() {
                own.insert("description".into(), words.description.clone().into());
            }
            fields.insert(language.into(), own.into());
        }
        Some(format!("{}\n", stringify_indented(&manifest)))
    }
}

impl Before {
    /// Whether these rules judged this very state of it.
    pub(crate) fn is_judged(&self, digest: &str) -> bool {
        self.judged.iter().any(|judged| judged == digest)
    }

    pub fn bytes(&self) -> usize {
        self.listed.as_ref().map_or(0, |listed| listed.bytes)
    }
}

impl<'a> Kept<'a> {
    pub fn of(everyone: &'a Everyone<'_>) -> Self {
        Self { db: everyone.db(), now: everyone.now() }
    }

    // What a gallery has

    /// How many bytes it has here.
    pub fn bytes(&self, place: &Place) -> Result<usize> {
        let all = "SELECT gallery, source, bytes FROM gallery_ideas UNION ALL SELECT gallery, source, bytes FROM gallery_projects";
        let sql = format!("SELECT COALESCE(SUM(bytes), 0) FROM ({all}) WHERE gallery = ? AND source = ?");
        self.db.prepare_cached(&sql)?.query_row(params![place.gallery.as_str(), place.source.as_str()], |row| Ok(row.get::<_, i64>(0)? as usize))
    }

    /// What there is of a gallery already, by name.
    pub fn before(&self, kind: Kind, place: &Place) -> Result<HashMap<String, Before>> {
        let sql = format!(
            "SELECT name, digest, judged_by = ?3, version, bytes FROM {} WHERE gallery = ?1 AND source = ?2
             UNION ALL SELECT name, digest, judged_by = ?3, NULL, NULL FROM {} WHERE gallery = ?1 AND source = ?2",
            kind.listed(),
            kind.refused()
        );
        let mut all = HashMap::<String, Before>::new();
        let rows = self.all(&sql, params![place.gallery.as_str(), place.source.as_str(), RULES], |row| {
            let listed = row.get::<_, Option<u32>>(3)?.map(|version| Ok::<_, rusqlite::Error>((version, row.get::<_, u32>(4)?))).transpose()?;
            Ok((row.get(0)?, row.get::<_, String>(1)?, row.get(2)?, listed))
        })?;
        for (name, digest, is_judged, listed) in rows {
            let before = all.entry(name).or_default();
            if is_judged && let Some(judged) = self.still_judged(place, &digest)? {
                before.judged.push(judged.to_owned());
            }
            if let Some((version, bytes)) = listed {
                before.listed = Some(Version { version, digest, bytes: bytes as usize });
            }
        }
        Ok(all)
    }

    /// Lists something in the place of what was listed of it.
    pub fn list(&self, place: &Place, listed: &Listed, sound: &Sound) -> Answer<()> {
        let (digest, at) = (listed.digest().to_string(), self.now.to_string());
        let Place { gallery, source } = place;
        match sound {
            Sound::Idea(idea) => {
                let copy = &idea.copy;
                let files: Vec<_> = std::iter::once(File { path: Card::FILE.into(), content: idea.card_text.clone() }).chain(copy.files.iter().cloned()).collect();
                let values = params![
                    gallery.as_str(),
                    listed.name,
                    source.as_str(),
                    listed.version,
                    digest,
                    RULES,
                    to_string(listed)?,
                    to_string(&idea.card)?,
                    to_string(&files)?,
                    copy.has_script(),
                    to_string(&copy.contacts)?,
                    to_string(&copy.wants_secrets)?,
                    idea.project(),
                    copy.size() as i64,
                    listed.size() as i64,
                    at
                ];
                self.change(
                    "INSERT OR REPLACE INTO gallery_ideas
                       (gallery, name, source, version, digest, judged_by, entry, card, files, has_script, contacts, wants_secrets, project, size, bytes, judged_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    values,
                )?;
            }
            Sound::Project(project) => {
                let (main, lock) = (project.packages.main(), project.packages.lock());
                let values = params![
                    gallery.as_str(),
                    listed.name,
                    source.as_str(),
                    listed.version,
                    digest,
                    RULES,
                    to_string(listed)?,
                    to_string(&project.about)?,
                    &*main.name,
                    &**lock,
                    lock.sha256().to_string(),
                    project.about_text,
                    listed.size() as i64,
                    at
                ];
                self.change(
                    "INSERT OR REPLACE INTO gallery_projects
                       (gallery, name, source, version, digest, judged_by, entry, card, package, lock, lock_sha256, project_json, bytes, judged_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    values,
                )?;
            }
        }
        Ok(self.allow(sound.kind(), place, &listed.name)?)
    }

    /// Forgets that something was not taken.
    pub(super) fn allow(&self, kind: Kind, place: &Place, name: &str) -> Result<()> {
        let sql = format!("DELETE FROM {} WHERE gallery = ? AND name = ? AND source = ?", kind.refused());
        self.change(&sql, params![place.gallery.as_str(), name, place.source.as_str()]).map(drop)
    }

    /// Keeps what was wrong with something that was not taken.
    pub fn refuse(&self, kind: Kind, place: &Place, refused: &Refused<'_>) -> Answer<()> {
        let title = match kind {
            Kind::Idea | Kind::Look => Some(text::first_units(refused.title, 200)),
            Kind::Project => None,
        };
        let sql = format!(
            "INSERT OR REPLACE INTO {} (gallery, name, source, version, digest, judged_by, problems, judged_at{}) VALUES (?, ?, ?, ?, ?, ?, ?, ?{})",
            kind.refused(),
            if title.is_some() { ", title" } else { "" },
            if title.is_some() { ", ?" } else { "" }
        );
        let Refused { name, version, digest, problems, .. } = refused;
        let (gallery, source, problems, at) = (place.gallery.as_str(), place.source.as_str(), to_string(problems)?, self.now.to_string());
        let mut values: Vec<&dyn ToSql> = vec![&gallery, name, &source, version, digest, &RULES, &problems, &at];
        values.extend(title.as_ref().map(|title| title as &dyn ToSql));
        self.change(&sql, &values[..])?;
        Ok(())
    }

    /// Takes something off the list.
    pub(crate) fn unlist(&self, kind: Kind, place: &Place, name: &str) -> Result<()> {
        let sql = format!("DELETE FROM {} WHERE gallery = ? AND name = ? AND source = ?", kind.listed());
        self.change(&sql, params![place.gallery.as_str(), name, place.source.as_str()]).map(drop)
    }

    /// Forgets all that a gallery has no more, which is all but `names`. Whether any of it was listed.
    pub fn keep_only(&self, kind: Kind, place: &Place, names: &[String]) -> Answer<bool> {
        let names = to_string(names)?;
        let mut gone = [kind.refused(), kind.listed()].into_iter().map(|table| {
            let sql = format!("DELETE FROM {table} WHERE gallery = ? AND source = ? AND name NOT IN (SELECT value FROM json_each(?))");
            self.change(&sql, params![place.gallery.as_str(), place.source.as_str(), names])
        });
        let (_, listed) = (gone.next().transpose()?, gone.next().transpose()?);
        Ok(listed > Some(0))
    }

    /// What is wrong with an idea that is as it should be but for the project that it names, and the digest under which it is
    /// refused then: with the project and how that stands, so that it is judged again only once that is another.
    pub(crate) fn lacks_project(&self, place: &Place, digest: &str, sound: &Sound) -> Result<Option<(Problem, String)>> {
        let Sound::Idea(idea) = sound else { return Ok(None) };
        let Some(project) = idea.project() else { return Ok(None) };
        let is_listed = self.has_project(place, project)?;
        let refused = |problem| (problem, format!("{digest}|{project}|{}", standing(is_listed)));
        Ok(idea.without_project(|_| is_listed).map(refused))
    }

    /// Whether the gallery's project is listed. None when the gallery has none of that name.
    fn has_project(&self, place: &Place, project: &str) -> Result<Option<bool>> {
        let sql = "SELECT MAX(listed) FROM (SELECT 1 AS listed FROM gallery_projects WHERE gallery = ?1 AND name = ?2
                   UNION ALL SELECT 0 FROM gallery_project_refusals WHERE gallery = ?1 AND name = ?2)";
        self.db.prepare_cached(sql)?.query_row(params![place.gallery.as_str(), project], |row| row.get(0))
    }

    /// The digest of what was judged, unless that was refused for a project that stands otherwise now.
    fn still_judged<'d>(&self, place: &Place, judged: &'d str) -> Result<Option<&'d str>> {
        let mut parts = judged.split('|');
        Ok(match (parts.next(), parts.next(), parts.next()) {
            (digest, Some(project), Some(stood)) if standing(self.has_project(place, project)?) == stood => digest,
            (_, Some(_), _) => None,
            (digest, None, _) => digest,
        })
    }

    // What everybody is shown

    /// All that nobody hid, each in its highest version, in the order of the galleries and then by name; or only what has
    /// this name in this gallery.
    ///
    /// An idea is here also when its project is not. Nobody may be shown it then.
    pub fn shown(&self, kind: Kind, followed: &[Followed], only: Option<(&GalleryId, &str)>) -> Answer<Vec<Shown>> {
        let taken = match kind {
            Kind::Idea | Kind::Look => "COALESCE(mark.taken, 0)",
            Kind::Project => "0",
        };
        let sql = format!(
            "SELECT gallery, name, digest, taken, source FROM (
               SELECT l.gallery, l.name, l.digest, {taken} AS taken, l.source, followed.key AS place,
                 ROW_NUMBER() OVER (PARTITION BY l.gallery, l.name ORDER BY l.version DESC, l.source) AS choice
               FROM json_each(?1) followed JOIN {} l ON l.gallery = followed.value AND (?2 IS NULL OR (l.gallery = ?2 AND l.name = ?3))
               LEFT JOIN {} mark ON mark.gallery = l.gallery AND mark.name = l.name
               LEFT JOIN gallery_marks of_all ON of_all.gallery = l.gallery AND of_all.name = ''
               WHERE mark.hidden_at IS NULL AND of_all.hidden_at IS NULL
             ) WHERE choice = 1 ORDER BY place, name",
            kind.listed(),
            kind.marks()
        );
        let (gallery, name) = only.map(|(gallery, name)| (gallery.as_str(), name)).unzip();
        let shown = self.all(&sql, params![ids(followed)?, gallery, name], |row| {
            Ok(Shown { gallery: row.get(0)?, name: row.get(1)?, digest: row.get(2)?, taken: row.get(3)?, source: row.get(4)? })
        })?;
        Ok(shown)
    }

    /// None when it is another one meanwhile.
    pub fn idea(&self, shown: &Shown) -> Result<Option<StoredIdea>> {
        let sql = "SELECT card, files, has_script, contacts, wants_secrets, project, size FROM gallery_ideas WHERE gallery = ? AND name = ? AND source = ? AND digest = ?";
        self.one(sql, shown, |row| {
            Ok(StoredIdea {
                card: json(row, 0)?,
                files: json(row, 1)?,
                has_script: row.get(2)?,
                contacts: json(row, 3)?,
                wants_secrets: json(row, 4)?,
                project: row.get(5)?,
                size: row.get::<_, u32>(6)? as usize,
            })
        })
    }

    /// None when it is another one meanwhile.
    pub fn project(&self, shown: &Shown) -> Result<Option<Project>> {
        self.one("SELECT card, project_json, lock FROM gallery_projects WHERE gallery = ? AND name = ? AND source = ? AND digest = ?", shown, project)
    }

    /// The project of this name that the product's own gallery has, also when nobody is shown it.
    pub(crate) fn project_of_product(&self, name: &str) -> Result<Option<Project>> {
        let sql = "SELECT card, project_json, lock FROM gallery_projects WHERE gallery = ? AND name = ? ORDER BY version DESC, source LIMIT 1";
        self.db.prepare_cached(sql)?.query_row([GalleryId::PRODUCT, name], project).optional()
    }

    /// What it was judged by: how the index describes it, and its files. None when it is another one meanwhile.
    pub fn judged(&self, kind: Kind, shown: &Shown) -> Result<Option<(Listed, Files)>> {
        let files = match kind {
            Kind::Idea => "files, NULL",
            Kind::Project => "project_json, lock",
            // It is judged again whenever it is read.
            Kind::Look => return Ok(None),
        };
        let sql = format!("SELECT entry, {files} FROM {} WHERE gallery = ? AND name = ? AND source = ? AND digest = ?", kind.listed());
        self.one(&sql, shown, |row| {
            let files = match row.get::<_, Option<String>>(2)? {
                None => json::<Vec<File>>(row, 1)?.into_iter().map(|file| (file.path, file.content.into_bytes())).collect(),
                Some(lock) => [(Project::FILE.to_owned(), row.get::<_, String>(1)?.into_bytes()), (Project::LOCK.to_owned(), lock.into_bytes())].into(),
            };
            Ok((json(row, 0)?, files))
        })
    }

    pub fn stands(&self, followed: &[Followed], gallery: &GalleryId, name: &str) -> Answer<Stands> {
        let is_hidden = "SELECT EXISTS (SELECT 1 FROM gallery_marks WHERE gallery = ?1 AND name IN (?2, '') AND hidden_at IS NOT NULL)
                           OR EXISTS (SELECT 1 FROM gallery_ideas i JOIN gallery_project_marks p ON p.gallery = i.gallery AND p.name = i.project WHERE i.gallery = ?1 AND i.name = ?2)";
        if self.db.prepare_cached(is_hidden)?.query_one([gallery.as_str(), name], |row| row.get(0))? {
            return Ok(Stands::Hidden);
        }
        let Some(shown) = self.shown(Kind::Idea, followed, Some((gallery, name)))?.pop() else { return Ok(Stands::Gone) };
        let project = self.idea(&shown)?.and_then(|idea| idea.project);
        let is_whole = project.map_or(Ok(true), |project| self.shown(Kind::Project, followed, Some((gallery, &project))).map(|there| !there.is_empty()));
        Ok(if is_whole? { Stands::Listed } else { Stands::Gone })
    }

    /// Somebody took an idea.
    pub fn was_taken(&self, gallery: &GalleryId, name: &str) -> Result<()> {
        let sql = "INSERT INTO gallery_marks (gallery, name, hidden_at, taken) VALUES (?, ?, NULL, 1) ON CONFLICT (gallery, name) DO UPDATE SET taken = taken + 1";
        self.change(sql, [gallery.as_str(), name]).map(drop)
    }

    fn one<T>(&self, sql: &str, shown: &Shown, read: impl FnOnce(&Row<'_>) -> Result<T>) -> Result<Option<T>> {
        let Shown { gallery, name, source, digest, .. } = shown;
        self.db.prepare_cached(sql)?.query_row(params![gallery.as_str(), name, source.as_str(), digest], read).optional()
    }

    // The galleries

    /// Forgets the galleries that are not followed any more, and what came from an address that a gallery has no more.
    pub fn follow(&self, followed: &[Followed]) -> Answer<()> {
        let ids = ids(followed)?;
        let addresses: Vec<_> = followed.iter().filter_map(|one| Some([one.id.as_str(), one.address.as_deref()?])).collect();
        let addresses = to_string(&addresses)?;
        self.change("DELETE FROM gallery_sources WHERE (gallery, url) NOT IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))", [&addresses])?;
        for table in [Kind::Idea, Kind::Project, Kind::Look].iter().flat_map(|kind| [kind.listed(), kind.refused()]) {
            let sql =
                format!("DELETE FROM {table} WHERE gallery NOT IN (SELECT value FROM json_each(?)) OR (source = 'fetch' AND gallery NOT IN (SELECT gallery FROM gallery_sources))");
            self.change(&sql, [&ids])?;
        }
        self.change("INSERT OR IGNORE INTO gallery_sources (gallery, url) SELECT value ->> 0, value ->> 1 FROM json_each(?)", [&addresses])?;
        Ok(())
    }

    /// A gallery is asked for what it has.
    pub fn asks(&self, gallery: &GalleryId) -> Result<()> {
        self.change("UPDATE gallery_sources SET asked_at = ? WHERE gallery = ?", [&self.now.to_string(), gallery.as_str()]).map(drop)
    }

    /// How that went.
    pub fn went(&self, gallery: &GalleryId, went: &Went) -> Result<()> {
        let why = match went {
            Went::Well => None,
            Went::Partly(why) | Went::Not(why) => Some(why),
        };
        let sql =
            "UPDATE gallery_sources SET answered_at = CASE WHEN ?4 THEN ?2 ELSE answered_at END, failed_at = CASE WHEN ?3 IS NOT NULL THEN ?2 END, failure = ?3 WHERE gallery = ?1";
        self.change(sql, params![gallery.as_str(), self.now.to_string(), why, !matches!(went, Went::Not(_))]).map(drop)
    }

    /// An administrator wants all of them asked. How many have an address.
    pub fn want(&self) -> Result<usize> {
        self.change("UPDATE gallery_sources SET requested_at = ?", [self.now.to_string()])
    }

    /// Whether an administrator wants them asked and they were not since.
    pub fn is_wanted(&self) -> Result<bool> {
        self.db.prepare_cached("SELECT 1 FROM gallery_sources WHERE requested_at > COALESCE(asked_at, '')")?.exists([])
    }

    // For an administrator

    /// Whether the hub has something at all, listed or not.
    pub fn has(&self, kind: Kind, gallery: &GalleryId, name: &str) -> Result<bool> {
        let sql = format!("SELECT 1 FROM {} WHERE gallery = ?1 AND name = ?2 UNION ALL SELECT 1 FROM {} WHERE gallery = ?1 AND name = ?2", kind.listed(), kind.refused());
        self.db.prepare_cached(&sql)?.exists([gallery.as_str(), name])
    }

    pub fn state(&self, gallery: &GalleryId) -> Result<State> {
        let sql = "SELECT EXISTS (SELECT 1 FROM gallery_marks WHERE gallery = ?1 AND name = '' AND hidden_at IS NOT NULL),
                     (SELECT COUNT(DISTINCT name) FROM gallery_ideas WHERE gallery = ?1), (SELECT COUNT(*) FROM gallery_refusals WHERE gallery = ?1),
                     (SELECT COUNT(DISTINCT name) FROM gallery_looks WHERE gallery = ?1), (SELECT COUNT(*) FROM gallery_look_refusals WHERE gallery = ?1)";
        let counted = |row: &Row<'_>| Ok((row.get(0)?, row.get(1)?, row.get(2)?, (row.get(3)?, row.get(4)?)));
        let (hidden, listed, failed, looks) = self.db.prepare_cached(sql)?.query_row([gallery.as_str()], counted)?;
        let sql = "SELECT asked_at, answered_at, failed_at, failure, requested_at FROM gallery_sources WHERE gallery = ?";
        let asked = self
            .db
            .prepare_cached(sql)?
            .query_row([gallery.as_str()], |row| Ok(Asked { at: row.get(0)?, answered: row.get(1)?, failed: row.get(2)?, why: row.get(3)?, wanted: row.get(4)? }));
        Ok(State { hidden, listed, failed, looks, asked: asked.optional()? })
    }

    /// All ideas that are listed, from both places, those that nobody is shown as well.
    pub fn ideas(&self, followed: &[Followed]) -> Answer<Vec<ListedIdea>> {
        let sql = "SELECT i.gallery, i.name, i.source, i.version, i.card, i.has_script, i.contacts, i.project, COALESCE(mark.taken, 0),
                     mark.hidden_at IS NOT NULL OR of_all.hidden_at IS NOT NULL,
                     CASE WHEN i.project IS NULL THEN NULL
                       WHEN EXISTS (SELECT 1 FROM gallery_project_marks p WHERE p.gallery = i.gallery AND p.name = i.project) THEN 'hidden'
                       WHEN EXISTS (SELECT 1 FROM gallery_projects p WHERE p.gallery = i.gallery AND p.name = i.project) THEN NULL
                       WHEN EXISTS (SELECT 1 FROM gallery_project_refusals p WHERE p.gallery = i.gallery AND p.name = i.project) THEN 'failed'
                       ELSE 'missing' END
                   FROM json_each(?) followed JOIN gallery_ideas i ON i.gallery = followed.value
                   LEFT JOIN gallery_marks mark ON mark.gallery = i.gallery AND mark.name = i.name
                   LEFT JOIN gallery_marks of_all ON of_all.gallery = i.gallery AND of_all.name = ''
                   ORDER BY followed.key, i.name, i.source";
        let ideas = self.all(sql, [ids(followed)?], |row| {
            Ok(ListedIdea {
                gallery: row.get(0)?,
                name: row.get(1)?,
                source: row.get(2)?,
                version: row.get(3)?,
                card: json(row, 4)?,
                has_script: row.get(5)?,
                contacts: json(row, 6)?,
                project: row.get(7)?,
                taken: row.get(8)?,
                hidden: row.get(9)?,
                left_out: row.get(10)?,
            })
        })?;
        Ok(ideas)
    }

    /// All projects that are listed, from both places.
    pub fn projects(&self, followed: &[Followed]) -> Answer<Vec<ListedProject>> {
        let sql = "SELECT p.gallery, p.name, p.source, p.version, p.card,
                     EXISTS (SELECT 1 FROM gallery_project_marks m WHERE m.gallery = p.gallery AND m.name = p.name)
                       OR EXISTS (SELECT 1 FROM gallery_marks m WHERE m.gallery = p.gallery AND m.name = '' AND m.hidden_at IS NOT NULL),
                     (SELECT json_group_array(name) FROM (SELECT DISTINCT name FROM gallery_ideas i WHERE i.gallery = p.gallery AND i.project = p.name ORDER BY name))
                   FROM json_each(?) followed JOIN gallery_projects p ON p.gallery = followed.value ORDER BY followed.key, p.name, p.source";
        let projects = self.all(sql, [ids(followed)?], |row| {
            Ok(ListedProject {
                gallery: row.get(0)?,
                name: row.get(1)?,
                source: row.get(2)?,
                version: row.get(3)?,
                about: json(row, 4)?,
                hidden: row.get(5)?,
                ideas: json(row, 6)?,
            })
        })?;
        Ok(projects)
    }

    /// All that was not taken.
    pub fn not_taken(&self, kind: Kind, followed: &[Followed]) -> Answer<Vec<NotTaken>> {
        let title = match kind {
            Kind::Idea | Kind::Look => "title",
            Kind::Project => "name",
        };
        let marks = kind.marks();
        let sql = format!(
            "SELECT r.gallery, r.name, r.source, r.version, r.{title}, r.problems, r.judged_at,
               EXISTS (SELECT 1 FROM {marks} m WHERE m.gallery = r.gallery AND m.name = r.name AND m.hidden_at IS NOT NULL)
                 OR EXISTS (SELECT 1 FROM gallery_marks m WHERE m.gallery = r.gallery AND m.name = '' AND m.hidden_at IS NOT NULL),
               EXISTS (SELECT 1 FROM {} l WHERE l.gallery = r.gallery AND l.name = r.name AND l.source = r.source)
             FROM json_each(?) followed JOIN {} r ON r.gallery = followed.value ORDER BY followed.key, r.name, r.source",
            kind.listed(),
            kind.refused()
        );
        let refused = self.all(&sql, [ids(followed)?], |row| {
            Ok(NotTaken {
                kind,
                gallery: row.get(0)?,
                name: row.get(1)?,
                source: row.get(2)?,
                version: row.get(3)?,
                title: row.get(4)?,
                faults: json(row, 5)?,
                at: row.get(6)?,
                hidden: row.get(7)?,
                beside_listed: row.get(8)?,
            })
        })?;
        Ok(refused)
    }

    pub(super) fn all<T>(&self, sql: &str, values: impl Params, read: impl FnMut(&Row<'_>) -> Result<T>) -> Result<Vec<T>> {
        self.db.prepare_cached(sql)?.query_map(values, read)?.collect()
    }

    pub(super) fn change(&self, sql: &str, values: impl Params) -> Result<usize> {
        self.db.prepare_cached(sql)?.execute(values)
    }
}

/// Their ids, in their order.
pub(super) fn ids(followed: &[Followed]) -> serde_json::Result<String> {
    to_string(&followed.iter().map(|one| one.id.as_str()).collect::<Vec<_>>())
}

fn project(row: &Row<'_>) -> Result<Project> {
    let about: About = json(row, 0)?;
    let lock = Lock::try_from(row.get::<_, String>(2)?).map_err(|error| unreadable(2, error))?;
    let packages = Packages::new(about.package.clone(), lock).map_err(|error| unreadable(2, error))?;
    Ok(Project { about, about_text: row.get(1)?, packages })
}

impl FromSql for Source {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "build" => Ok(Self::Build),
            "fetch" => Ok(Self::Fetch),
            _ => Err(FromSqlError::InvalidType),
        }
    }
}

impl fmt::Display for Source {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// How a project stood when an idea was refused for it, as that is stored.
const fn standing(is_listed: Option<bool>) -> &'static str {
    match is_listed {
        Some(true) => "ok",
        Some(false) => "failed",
        None => "missing",
    }
}

impl FromSql for LeftOut {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "hidden" => Ok(Self::Hidden),
            "failed" => Ok(Self::Failed),
            "missing" => Ok(Self::Missing),
            _ => Err(FromSqlError::InvalidType),
        }
    }
}
