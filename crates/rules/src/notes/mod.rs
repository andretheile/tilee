//! What a person's assistants noted: sets of pages that link to one another, one set for each chat that has notes.
//!
//! A set is a folder of the workspace with Markdown files in it. Its owner looks through it on the board and corrects it
//! there: the hub asks the runner, the runner reads the set and answers with what stands here. Nothing here reads or writes
//! a file.
//!
//! ```
//! # use std::collections::HashSet;
//! # use tilee_rules::notes::{Answer, Change, Found, Gone, Notes, Refused, Step};
//! # fn carry_out(_: Step) {}
//! # fn read() -> Notes { Notes::read(Found::default()) }
//! # fn changed(change: &Change, gone: &mut Gone) -> Result<Answer, Refused> {
//! let before = read();
//! carry_out(before.change(change, "2026-12-24".parse().unwrap())?);
//! let after = read();
//! if let Some(step) = after.tidy(change, gone) {
//!     carry_out(step);
//! }
//! Ok(after.answer(change, &before, None))
//! # }
//! ```

mod marks;
mod messages;
mod page;
mod source;

use std::collections::{HashMap, HashSet};

use jiff::civil::Date;

use crate::hash::Sha256;
use marks::{Mark, Marked, Marks};
use page::{Author, Fact, Page, Part, one_line, with_line_feeds};

pub use messages::*;
pub use source::{EntryId, FactId, Far, PageId, Source, Stamp};

/// The most files of a set that are read.
pub const FILES_MAX: usize = 500;
/// The most bytes of one file.
pub const FILE_BYTES_MAX: usize = 64 * 1024;
/// The most bytes of all files of a set together.
pub const BYTES_MAX: usize = 2 * 1024 * 1024;
/// How many folders deep a page may lie below the set's own.
pub(crate) const DEPTH_MAX: usize = 2;
/// The most characters of a fact.
pub const FACT_MAX: usize = 1000;
/// The file beside the pages that holds what an assistant suggests about them. It is no note.
pub const MARKS_FILE: &str = ".check.json";

/// The most characters of a file's path in its set: three names of 255 bytes, with the two slashes between them.
const PATH_MAX: usize = 767;
const TITLE_MAX: usize = 80;
/// Of the words above the facts.
const ABOUT_MAX: usize = 300;
/// Of the words that say why a fact is linked.
const WHY_MAX: usize = 80;
/// Of the words that say why something is suggested.
const SAYS_MAX: usize = 200;

/// The most links of a page in the outline: more are on the page itself.
const OUTLINE_LINKS: usize = 60;
/// The most tiles in the outline that the facts of one page come from.
const OUTLINE_TILES: usize = 60;
/// The most links to a page that it shows.
const LINKS_FROM: usize = 500;
/// How many notes the person is asked about at once.
const CHECKS: usize = 200;

/// A set of notes as it lies in its folder.
#[derive(Clone, Debug, Default)]
pub struct Found {
    /// The folder is there. Only the start of a run makes one, with its rights.
    pub is_there: bool,
    /// Each file that can be shown, by its path in the folder, and its text.
    pub files: Vec<(String, String)>,
    pub left: Vec<Left>,
    /// How many more cannot be shown.
    pub more: u32,
    /// What is in [`MARKS_FILE`], or nothing.
    pub marks: String,
}

/// A set of notes, read.
#[derive(Debug)]
pub struct Notes {
    is_there: bool,
    files: Vec<File>,
    left: Vec<Left>,
    more: u32,
    marks: Marks,
    /// The file that a link leads to: by its name, by its page's id, and by the id of one of its facts.
    leads: HashMap<String, usize>,
}

#[derive(Debug)]
struct File {
    path: String,
    /// What links call it: its path without `.md`.
    name: String,
    title: String,
    text: String,
    page: Page,
}

/// What is to be done in the set's folder.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    /// This file gets this text, beside the old one first and then in its place.
    Write { path: String, text: String },
    /// This file, or folder with all that is in it, goes.
    Remove { path: String },
    /// Everything in the folder goes, whatever it is, and the folder stays.
    Clear,
}

/// The suggestions that went with their note, for the case that the note comes back. The runner keeps one for each set
/// while it runs.
#[derive(Clone, Debug, Default)]
pub struct Gone(Vec<GoneMark>);

#[derive(Clone, Debug)]
struct GoneMark {
    mark: Mark,
    /// Its place among the others.
    at: usize,
}

impl Notes {
    pub fn read(found: Found) -> Self {
        let files: Vec<File> = found
            .files
            .into_iter()
            .map(|(path, text)| {
                let name = path.strip_suffix(".md");
                let page = Page::read(&text, name.is_some());
                let name = name.unwrap_or(&path).to_owned();
                File { title: page.title(&name), path, name, text, page }
            })
            .collect();
        let mut leads = HashMap::new();
        // Each name and id is the first page's that has it.
        let mut add = |name: &str, at| {
            leads.entry(name.to_owned()).or_insert(at);
        };
        for (at, file) in files.iter().enumerate() {
            if !file.name.starts_with('@') && EntryId::try_from(&*file.name).is_err() {
                add(&file.name, at);
            }
            file.page.id.iter().for_each(|id| add(id, at));
            file.page.facts().filter_map(|fact| fact.id.as_ref()).for_each(|id| add(id, at));
        }
        Self { is_there: found.is_there, files, left: found.left, more: found.more, marks: Marks::read(&found.marks), leads }
    }

    /// The outline of the set, without the other sets there are. What a tile said that others may change too, one of
    /// `shared`, counts as somebody else's among what the person is asked about.
    pub fn outline(&self, shared: &HashSet<String>) -> Outline {
        let listed = |file: &File| {
            let links = file.page.facts().flat_map(|fact| fact.links.iter().map(move |link| (fact, link)));
            let mut tiles: Vec<FromTile> = Vec::new();
            for tile in file.page.facts().filter_map(|fact| fact.source.as_ref()?.tile()) {
                if let Some(from) = tiles.iter_mut().find(|from| from.tile == tile) {
                    from.facts += 1;
                } else if tiles.len() < OUTLINE_TILES {
                    tiles.push(FromTile { tile: tile.to_owned(), facts: 1 });
                }
            }
            Listed {
                entry: file.entry(),
                facts: count(file.page.facts().count()),
                links: links
                    .take(OUTLINE_LINKS)
                    .map(|(fact, link)| LinkListed { fact: fact.id.clone(), link: link.clone(), page: self.led(link).map(|file| file.path.clone()) })
                    .collect(),
                tiles,
            }
        };
        Outline { entries: self.files.iter().map(listed).collect(), left: self.left.clone(), more: self.more, sets: None, check: self.checks(shared) }
    }

    /// The page, or older note, in the file `path`.
    pub fn page(&self, path: &str) -> Result<PageShown, Refused> {
        Ok(self.shown(self.file(path)?))
    }

    /// The page in the file `path` with all its facts, as somebody else could be shown it; none when it has no id.
    pub fn entries_of(&self, path: &str) -> Option<PageEntries> {
        self.entries_in(self.files.iter().find(|file| file.path == path)?, |_| true)
    }

    /// The pages that hold any of these entries, with those alone.
    pub fn entries(&self, wanted: &HashSet<EntryId>) -> Vec<PageEntries> {
        self.entries_but(wanted, |_, _| false)
    }

    /// What is to be done for a change that the person makes on `today`, the day where they are. When it was made from a
    /// page that is another one by now, nothing is done, and the page comes back as it is.
    pub fn change(&self, change: &Change, today: Date) -> Result<Step, Refused> {
        if !self.is_there && !matches!(change, Change::Clear {}) {
            return Err(Refusal::Gone.into());
        }
        let is_left = |path: &str| self.left.iter().any(|left| left.path == path);
        match change {
            Change::Clear {} => Ok(Step::Clear),
            Change::NoOffer {} => Ok(Marks { no_offer: true, ..self.marks.clone() }.written()),
            Change::Keep { id, kept } => {
                let mut marks = self.marks.clone();
                marks.all.iter_mut().find(|mark| mark.id == *id).ok_or(Refusal::Gone)?.kept = *kept;
                Ok(marks.written())
            }
            Change::Delete { path, sha } => {
                NotePath::try_from(&**path).map_err(|_| Refusal::Invalid)?;
                match self.file(path) {
                    Ok(file) => self.is_still(file, sha.as_ref())?,
                    Err(gone) => is_left(path).then_some(()).ok_or(gone)?,
                }
                Ok(Step::Remove { path: path.clone() })
            }
            Change::Text { path, sha, text } => {
                match (self.file(path), sha) {
                    (Ok(file), sha) => self.is_still(file, sha.as_ref())?,
                    (Err(gone), Some(_)) => return Err(gone),
                    (Err(_), None) if is_left(path) => return Err(Refusal::Changed.into()),
                    (Err(_), None) => {}
                }
                if ![".md", ".txt"].iter().any(|end| path.ends_with(end)) {
                    return Err(Refusal::Invalid.into());
                }
                self.written(path, with_line_feeds(text))
            }
            Change::Ids { path, sha } => {
                let (file, page) = self.repaired(path)?;
                self.is_still(file, Some(sha))?;
                self.written(path, page.text())
            }
            Change::Link { path, text, to, why } => {
                let (_, mut page) = self.repaired(path)?;
                let words = Some(one_line(text, FACT_MAX)).filter(|words| !words.is_empty()).ok_or(Refusal::Invalid)?;
                let why = one_line(&why.replace(['[', ']', '|'], " "), WHY_MAX);
                page.add(today, words, Link { to: to.clone().into(), why, needs: false });
                self.written(path, page.text())
            }
            Change::Drop { path, fact } => self.with_fact(path, fact, |page, at| {
                page.parts.remove(at);
                Ok(())
            }),
            Change::Confirm { path, fact } => self.with_fact(path, fact, |page, at| {
                page.change(at, |fact| {
                    fact.author = Author::Confirmed;
                    Ok(())
                })
            }),
            // Only what the tile held is another one: whose words they are, and that they were confirmed, stays.
            Change::Still { path, fact, stamp } => self.with_fact(path, fact, |page, at| {
                page.change(at, |fact| {
                    fact.source = Some(fact.source.as_ref().and_then(|source| source.stamped(stamp.as_ref())).ok_or(Refusal::Invalid)?);
                    Ok(())
                })
            }),
            Change::Change { path, fact, text } => self.with_fact(path, fact, |page, at| {
                let is_page = page.is_page;
                page.change(at, |fact| {
                    fact.text = Some(one_line(text, FACT_MAX)).filter(|words| !words.is_empty()).ok_or(Refusal::Invalid)?;
                    fact.date = fact.date.or(is_page.then_some(today)).and(Some(today));
                    fact.source = Some(Source::is("corrected"));
                    fact.run = None;
                    fact.author = Author::Own;
                    Ok(())
                })
            }),
        }
    }

    /// What is to be done for the suggestions once a change was made, in the set as it is now: those about what is another
    /// one now, or gone, leave their file, since their words may repeat the note's; and those whose note is there again
    /// come back.
    pub fn tidy(&self, change: &Change, gone: &mut Gone) -> Option<Step> {
        if matches!(change, Change::Clear {}) {
            gone.0.clear();
            return None;
        }
        let stands = |mark: &Mark| mark.of.iter().all(|note| self.marked(note).is_some());
        let mut now = Marks { all: Vec::new(), no_offer: self.marks.no_offer };
        let mut go = Vec::new();
        for (at, mark) in self.marks.all.iter().cloned().enumerate() {
            if stands(&mark) { now.all.push(mark) } else { go.push(GoneMark { mark, at }) }
        }
        let is_new = |mark: &Mark| !now.all.iter().any(|other| other.id == mark.id || other.says_the_same(mark));
        let mut back: Vec<GoneMark> = gone.0.iter().filter(|one| stands(&one.mark) && is_new(&one.mark)).cloned().collect();
        if go.is_empty() && back.is_empty() {
            return None;
        }
        gone.0.retain(|one| !stands(&one.mark));
        gone.0.append(&mut go);
        gone.0.drain(..gone.0.len().saturating_sub(marks::MARKS_MAX));
        back.sort_by_key(|one| one.at);
        for GoneMark { mark, at } in back {
            now.all.insert(at.min(now.all.len()), mark);
        }
        Some(now.written())
    }

    /// What the person gets for a change, from the set as it is now. `shown` is what somebody else sees of the set: it
    /// comes with the answer as it was `before` and as it is now.
    pub fn answer(&self, change: &Change, before: &Self, shown: Option<&HashSet<EntryId>>) -> Answer {
        let page = match change {
            Change::Clear {} | Change::Delete { .. } | Change::Keep { .. } | Change::NoOffer {} => None,
            Change::Change { path, .. }
            | Change::Drop { path, .. }
            | Change::Text { path, .. }
            | Change::Confirm { path, .. }
            | Change::Still { path, .. }
            | Change::Ids { path, .. }
            | Change::Link { path, .. } => match self.page(path) {
                Ok(page) => Some(page),
                Err(gone) => return gone.into(),
            },
        };
        // An id that stood at two facts says nothing of which of them somebody saw.
        let was = |shown| before.entries_but(shown, |file, id| file.page.facts().any(|fact| fact.repeats.as_ref() == Some(id)));
        Answer::Page { page, was: shown.map(was), now: shown.map(|shown| self.entries(shown)) }
    }

    fn file(&self, path: &str) -> Result<&File, Refused> {
        self.files.iter().find(|file| file.path == path).ok_or_else(|| Refusal::Gone.into())
    }

    /// The page of this set that a link leads to.
    fn led(&self, link: &Link) -> Option<&File> {
        self.leads.get(&link.to).map(|at| &self.files[*at])
    }

    /// Refuses with the page as it is.
    fn refused(&self, why: Refusal, file: &File) -> Refused {
        Refused { page: Some(Box::new(self.shown(file))), ..why.into() }
    }

    fn is_still(&self, file: &File, read: Option<&Sha256>) -> Result<(), Refused> {
        if read == Some(&Sha256::of(&file.text)) { Ok(()) } else { Err(self.refused(Refusal::Changed, file)) }
    }

    /// A page of the set with everything that a page has.
    fn repaired(&self, path: &str) -> Result<(&File, Page), Refused> {
        let file = self.file(path)?;
        if !path.ends_with(".md") {
            return Err(Refusal::Invalid.into());
        }
        let mut page = file.page.clone();
        page.repair(&file.name);
        Ok((file, page))
    }

    /// Writes a page with a change to one of its facts, which it gets the place of. A page is put right on the way; an
    /// older note keeps its form.
    fn with_fact(&self, path: &str, read: &FactRef, change: impl FnOnce(&mut Page, usize) -> Result<(), Refusal>) -> Result<Step, Refused> {
        let file = self.file(path)?;
        let at = file.page.find(read).map_err(|why| self.refused(why, file))?;
        let mut page = file.page.clone();
        if page.is_page {
            page.repair(&file.name);
        }
        change(&mut page, at)?;
        self.written(path, page.text())
    }

    /// Writes a file, if the set may hold it.
    fn written(&self, path: &str, text: String) -> Result<Step, Refused> {
        if text.contains('\0') {
            return Err(Refusal::Invalid.into());
        }
        let others = || self.files.iter().filter(|file| file.path != path);
        let bytes = text.len() + others().map(|file| file.text.len()).sum::<usize>();
        if text.len() > FILE_BYTES_MAX || others().count() >= FILES_MAX || bytes > BYTES_MAX {
            return Err(Refusal::Limit.into());
        }
        Ok(Step::Write { path: path.to_owned(), text })
    }

    fn shown(&self, file: &File) -> PageShown {
        let fact = |fact: &Fact| FactShown {
            id: fact.id.clone(),
            sha: fact.sha(),
            date: fact.date,
            text: fact.text.clone(),
            links: fact
                .links
                .iter()
                .map(|link| {
                    let to = self.led(link);
                    LinkShown { link: link.clone(), page: to.map(|file| file.path.clone()), title: to.map(|file| file.title.clone()) }
                })
                .collect(),
            source: fact.source.clone(),
            run: fact.run.clone(),
            other: fact.is_others(),
            confirmed: fact.author == Author::Confirmed,
        };
        let others = self.files.iter().filter(|other| other.path != file.path);
        let from = others
            .flat_map(|other| other.page.facts().flat_map(|fact| &fact.links).map(move |link| (other, link)))
            .filter(|(_, link)| self.led(link).is_some_and(|to| to.path == file.path));
        PageShown {
            entry: file.entry(),
            sha: Sha256::of(&file.text),
            text: file.text.clone(),
            parts: file
                .page
                .parts
                .iter()
                .map(|part| match part {
                    Part::Fact(one) => PartShown::Fact { fact: fact(one) },
                    Part::Text(text) => PartShown::Text { text: text.clone() },
                })
                .collect(),
            from: from.take(LINKS_FROM).map(|(other, link)| LinkFrom { page: other.path.clone(), title: other.title.clone(), why: link.why.clone(), needs: link.needs }).collect(),
        }
    }

    /// The pages that hold any of the wanted entries, with those of them that are not left out.
    fn entries_but(&self, wanted: &HashSet<EntryId>, is_out: impl Fn(&File, &FactId) -> bool) -> Vec<PageEntries> {
        let pages = self.files.iter().filter_map(|file| self.entries_in(file, |id| wanted.contains(&**id) && !is_out(file, id)));
        pages.filter(|page| !page.facts.is_empty() || wanted.contains(&*page.id)).collect()
    }

    fn entries_in(&self, file: &File, is_wanted: impl Fn(&FactId) -> bool) -> Option<PageEntries> {
        let id = file.page.id.as_ref().filter(|_| file.page.is_page)?;
        // A link to anything but another page of the set is left out.
        let link = |link: &Link| {
            let to = self.led(link).filter(|to| to.path != file.path && to.page.is_page)?.page.id.clone()?;
            Some(EntryLink { to, why: link.why.clone(), needs: link.needs })
        };
        let fact = |fact: &Fact| {
            Some(EntryFact {
                id: fact.id.clone().filter(&is_wanted)?,
                page: id.clone(),
                date: fact.date,
                text: fact.text.clone(),
                links: fact.links.iter().filter_map(link).collect(),
                links_sha: Sha256::of(serde_json::to_string(&fact.links).unwrap_or_default()),
            })
        };
        let head = Head { title: file.title.clone(), kind: file.page.kind, about: file.page.about() };
        Some(PageEntries { path: file.path.clone(), sha: Sha256::of(&file.text), id: id.clone(), head, facts: file.page.facts().filter_map(fact).collect() })
    }

    /// All that the person has to decide about the set: what an assistant suggests, then what somebody else wrote, from
    /// the newest on.
    fn checks(&self, shared: &HashSet<String>) -> Checks {
        let mut items = Vec::new();
        let mut asked = HashSet::new();
        for why in Reason::ALL {
            for mark in self.marks.all.iter().filter(|mark| mark.why == why && !mark.kept) {
                // Only while each note is what it was.
                let Some(notes) = mark.of.iter().map(|note| self.marked(note)).collect::<Option<Vec<_>>>() else { continue };
                asked.extend(notes.iter().filter(|note| note.fact.is_some()).map(|note| (note.path.clone(), note.sha.clone())));
                items.push(Check { why, id: Some(mark.id.clone()), notes, says: mark.says.clone() });
            }
        }
        let is_open = |fact: &Fact| fact.author != Author::Confirmed && (fact.is_others() || fact.source.as_ref().and_then(Source::tile).is_some_and(|tile| shared.contains(tile)));
        let pages = self.files.iter().filter(|file| file.page.is_page);
        let mut others: Vec<CheckedNote> = pages.flat_map(|file| file.page.facts().filter(|fact| is_open(fact)).map(|fact| file.checked(Some(fact)))).collect();
        // One question about a fact is enough.
        others.retain(|note| !asked.contains(&(note.path.clone(), note.sha.clone())));
        others.sort_by_key(|note| std::cmp::Reverse(note.fact.as_ref().and_then(|fact| fact.date)));
        items.extend(others.into_iter().map(|note| Check { why: Reason::Other, id: None, notes: vec![note], says: String::new() }));
        let more = count(items.len().saturating_sub(CHECKS));
        items.truncate(CHECKS);
        Checks { items, more, no_offer: self.marks.no_offer }
    }

    /// The note that a suggestion names, while it is what it was.
    fn marked(&self, note: &Marked) -> Option<CheckedNote> {
        match note {
            Marked::Page { page, sha } => {
                let file = self.files.iter().find(|file| file.name == *page && file.page.is_page)?;
                Some(file.checked(None)).filter(|note| sha.as_ref().is_none_or(|sha| *sha == note.sha))
            }
            Marked::Fact { fact: id, sha } => {
                let mut facts = self.files.iter().flat_map(|file| file.page.facts().map(move |fact| (file, fact)));
                facts.find(|(_, fact)| fact.id.as_ref() == Some(id) && fact.sha() == *sha).map(|(file, fact)| file.checked(Some(fact)))
            }
        }
    }
}

impl File {
    fn entry(&self) -> Entry {
        Entry {
            path: self.path.clone(),
            page: self.page.is_page,
            id: self.page.id.clone(),
            title: self.title.clone(),
            kind: self.page.kind,
            about: self.page.about(),
            others: count(self.page.facts().filter(|fact| fact.is_others()).count()),
            newest: self.page.facts().filter_map(|fact| fact.date).max(),
        }
    }

    /// One of its facts, or the page as a whole, as the person is asked about it.
    fn checked(&self, fact: Option<&Fact>) -> CheckedNote {
        CheckedNote {
            path: self.path.clone(),
            title: self.title.clone(),
            kind: self.page.kind,
            sha: fact.map_or_else(|| Sha256::of(&self.text), Fact::sha),
            fact: fact.map(|fact| CheckedFact { id: fact.id.clone(), text: fact.text.clone(), date: fact.date, source: fact.source.clone() }),
        }
    }
}

impl Marks {
    fn written(&self) -> Step {
        Step::Write { path: MARKS_FILE.to_owned(), text: self.text() }
    }
}

fn count(many: usize) -> u32 {
    many.try_into().unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests;
