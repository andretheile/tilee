//! What one person sees of another's notes, and what becomes of that.
//!
//! - Nobody sees an entry without a right to it. A fact that is new on a page of which somebody sees others is not theirs.
//! - A right opens what it names and nothing else: not the page that a link leads to, nor another fact. A link to a page
//!   that the reader does not see is left out, and nothing says that there was one.
//! - A right is to words. What an assistant makes of a note waits for the owner's yes; what the owner changes themself is
//!   passed on, and nothing that waits beside it.

use std::collections::{BTreeMap, HashMap, HashSet};

use jiff::civil::Date;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_rules::notes::{EntryId, EntryLink, FactId, Head, PageEntries, PageId, PageKind};

use super::entry::{Entry, Fact, Set, Words};

/// How many facts one person can be shown by one owner.
pub(super) const FACTS: usize = 200;

/// Entries in the order in which they were given. It has no page without a fact of it, and no fact without its page.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Sight(Vec<Entry>);

/// Which facts of a page somebody is to see.
pub(super) struct Choice {
    pub facts: HashSet<FactId>,
    /// They come to what the person sees of the page already, which stays in the words they see.
    pub beside: Option<Beside>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "NotesBeside")]
pub(super) struct Beside {
    /// The page's title, kind and first words are given in their new words too.
    pub head: bool,
}

/// Why somebody cannot be shown what their owner chose.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum CannotShow {
    /// The page has not all of it, or has one id at two texts.
    Changed,
    TooLong,
    TooMany,
}

/// A page as its reader gets it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ShownNotePage")]
pub(super) struct PageSeen {
    id: EntryId,
    #[serde(flatten)]
    head: Head,
    /// From the oldest to the newest.
    facts: Vec<FactSeen>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ShownNoteFact")]
struct FactSeen {
    id: EntryId,
    #[schemars(with = "Option<String>")]
    date: Option<Date>,
    text: String,
    /// Those that lead to a page that the reader sees.
    links: Vec<EntryLink>,
}

/// A page as its owner gets it, who looks what somebody is shown.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NotePageOfReader")]
pub(super) struct PageGiven {
    id: EntryId,
    set: Set,
    title: String,
    kind: PageKind,
    facts: usize,
}

/// How a page stands for somebody who sees something of it, beside how it is now.
#[derive(Debug, PartialEq, Serialize, JsonSchema)]
pub(super) struct Standing {
    /// The head that they still see, when it has other words now.
    head: Option<Head>,
    /// Each fact that they see, with the older words that they still see, if any.
    facts: BTreeMap<FactId, Option<String>>,
}

impl Standing {
    /// They see some older words.
    pub(crate) fn is_older(&self) -> bool {
        self.head.is_some() || self.facts.values().any(Option::is_some)
    }
}

/// What the owner changed in a set of notes themself: what others see of it, right before that and right after.
pub(super) struct Edit {
    was: HashMap<EntryId, Entry>,
    now: HashMap<EntryId, Entry>,
}

impl Edit {
    pub fn new(set: &Set, was: &[PageEntries], now: &[PageEntries]) -> Self {
        Self { was: named(set, was), now: named(set, now) }
    }

    /// Whether the entry was there before. One that came with the change is a new one, whatever its id says.
    pub fn had(&self, id: &EntryId) -> bool {
        self.was.contains_key(id)
    }
}

/// The entries of these pages by their ids, without an id that stands at more than one of them: it names neither.
fn named(set: &Set, pages: &[PageEntries]) -> HashMap<EntryId, Entry> {
    let mut found = HashMap::<_, Option<Entry>>::new();
    for entry in pages.iter().flat_map(|page| Entry::all_of(set, page)) {
        found.entry(entry.id.clone()).and_modify(|other| *other = None).or_insert(Some(entry));
    }
    found.into_iter().filter_map(|(id, entry)| Some((id, entry?))).collect()
}

impl Sight {
    pub fn of(entries: Vec<Entry>) -> Self {
        let mut sight = Self(entries);
        sight.make_whole();
        sight
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn entries(&self) -> &[Entry] {
        &self.0
    }

    pub fn get(&self, id: &str) -> Option<&Entry> {
        self.0.iter().find(|entry| *entry.id == *id)
    }

    fn heads(&self) -> impl Iterator<Item = (&Entry, &Head)> {
        self.0.iter().filter_map(|entry| if let Words::Head(head) = &entry.words { Some((entry, head)) } else { None })
    }

    fn facts_of(&self, page: &PageId) -> impl Iterator<Item = (&Entry, &Fact)> {
        self.0.iter().filter(move |entry| entry.page == *page).filter_map(|entry| if let Words::Fact(fact) = &entry.words { Some((entry, fact)) } else { None })
    }

    pub(crate) fn page_count(&self) -> usize {
        self.heads().count()
    }

    /// The links of a fact that lead to a page they see.
    fn links<'a>(&self, fact: &'a Fact) -> Vec<&'a EntryLink> {
        fact.links.iter().filter(|link| self.get(&link.to).is_some()).collect()
    }

    pub fn pages(&self) -> Vec<PageSeen> {
        let fact = |(entry, fact): (&Entry, &Fact)| {
            let links = self.links(fact).into_iter().cloned().collect();
            FactSeen { id: entry.id.clone(), date: fact.date, text: fact.text.clone(), links }
        };
        let page = |(entry, head): (&Entry, &Head)| {
            let mut facts: Vec<_> = self.facts_of(&entry.page).map(fact).collect();
            facts.sort_by_key(|fact| fact.date);
            PageSeen { id: entry.id.clone(), head: head.clone(), facts }
        };
        self.heads().map(page).collect()
    }

    pub fn overview(&self) -> Vec<PageGiven> {
        let page = |(entry, head): (&Entry, &Head)| {
            let (id, set, facts) = (entry.id.clone(), entry.set.clone(), self.facts_of(&entry.page).count());
            PageGiven { id, set, title: head.title.clone(), kind: head.kind, facts }
        };
        self.heads().map(page).collect()
    }

    /// What they see of a page that is so now; `None` for nothing.
    pub fn standing(&self, set: &Set, page: &PageEntries) -> Option<Standing> {
        let mut now = Entry::all_of(set, page).into_iter();
        let is_here = |entry: &&Entry| entry.set == *set && entry.page == page.id;
        let Words::Head(seen) = &self.get(&page.id).filter(is_here)?.words else { return None };
        let head = now.next().is_none_or(|head| head.words != Words::Head(seen.clone())).then(|| seen.clone());
        let facts = now.zip(&page.facts).filter_map(|(now, fact)| {
            let (Words::Fact(seen), Words::Fact(now)) = (&self.get(&fact.id).filter(is_here)?.words, &now.words) else { return None };
            Some((fact.id.clone(), (!self.is_same(seen, now)).then(|| seen.text.clone())))
        });
        Some(Standing { head, facts: facts.collect() })
    }

    /// Whether two versions of a fact are the same to them: a link that leads to nothing they see is none to them.
    fn is_same(&self, seen: &Fact, now: &Fact) -> bool {
        seen == now || (seen.date, &seen.text, self.links(seen)) == (now.date, &now.text, self.links(now))
    }

    /// Shows them what was chosen of a page, in the words that it has here. Without [`Choice::beside`], whatever else they
    /// saw of the page ends.
    pub fn show(&mut self, set: &Set, page: &PageEntries, choice: &Choice) -> Result<(), CannotShow> {
        let sees_page = self.get(&page.id).is_some();
        let mut chosen = Entry::all_of(set, page);
        chosen.retain(|entry| entry.is_head() || choice.facts.contains(&*entry.id));
        let ids: HashSet<_> = chosen.iter().map(|entry| entry.id.clone()).collect();
        if chosen.len() != choice.facts.len() + 1 || ids.len() != chosen.len() || (choice.facts.is_empty() && !sees_page) {
            return Err(CannotShow::Changed);
        }
        if chosen.iter().any(|entry| matches!(&entry.words, Words::Fact(fact) if fact.is_too_long())) {
            return Err(CannotShow::TooLong);
        }
        match &choice.beside {
            None => self.0.retain(|entry| entry.page != page.id || ids.contains(&entry.id)),
            Some(Beside { head }) => chosen.retain(|entry| !entry.is_head() || *head || !sees_page),
        }
        for entry in chosen {
            match self.0.iter_mut().find(|other| other.id == entry.id) {
                Some(older) => *older = entry,
                None => self.0.push(entry),
            }
        }
        self.make_whole();
        if self.0.len() - self.page_count() > FACTS { Err(CannotShow::TooMany) } else { Ok(()) }
    }

    /// Ends what is gone, and the page of which nothing is left.
    pub fn end(&mut self, is_gone: impl Fn(&Entry) -> bool) {
        self.0.retain(|entry| !is_gone(entry));
        self.make_whole();
    }

    /// Passes on what the owner changed in what they see: `is_asked` says of which entries `edit` can tell.
    pub fn follow(&mut self, edit: &Edit, is_asked: impl Fn(&Entry) -> bool) {
        for entry in self.0.iter_mut().filter(|entry| is_asked(entry)) {
            let (Some(was), Some(now)) = (edit.was.get(&entry.id), edit.now.get(&entry.id)) else { continue };
            let is_too_long = matches!(&now.words, Words::Fact(fact) if fact.is_too_long());
            if was.page == now.page && entry.page == now.page && was.sha != now.sha && !is_too_long {
                *entry = entry.passed_on(was, now);
            }
        }
    }

    fn make_whole(&mut self) {
        let pages = |is_head: bool| self.0.iter().filter(|entry| entry.is_head() == is_head).map(|entry| entry.page.clone()).collect::<HashSet<_>>();
        let (with_head, with_facts) = (pages(true), pages(false));
        self.0.retain(|entry| with_head.contains(&entry.page) && with_facts.contains(&entry.page));
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tilee_rules::notes::FACT_MAX;

    use super::*;

    fn page(id: &str, facts: &[(&str, &str)]) -> PageEntries {
        let sha = "0".repeat(64);
        let facts: Vec<_> = facts.iter().map(|(fact, text)| json!({ "id": fact, "page": id, "date": null, "text": text, "links": [], "linksSha": sha })).collect();
        serde_json::from_value(json!({ "path": "a.md", "sha": sha, "id": id, "head": { "title": "Trip", "kind": "plan", "about": "" }, "facts": facts })).unwrap()
    }

    fn only(facts: &[&str]) -> Choice {
        Choice { facts: facts.iter().map(|id| (*id).to_owned().try_into().unwrap()).collect(), beside: None }
    }

    fn texts(sight: &Sight) -> Vec<String> {
        sight.pages().into_iter().flat_map(|page| page.facts).map(|fact| fact.text).collect()
    }

    /// Of somebody who sees the train of the trip, what they see after the owner made `now` of `was`.
    fn follows(was: &[PageEntries], now: &[PageEntries]) -> Vec<String> {
        let mut sight = Sight::default();
        sight.show(&None, &page("p-lindau01", &[("f-train001", "At nine.")]), &only(&["f-train001"])).unwrap();
        sight.follow(&Edit::new(&None, was, now), |_| true);
        texts(&sight)
    }

    #[test]
    fn what_the_owner_changed_is_followed() {
        let was = [page("p-lindau01", &[("f-train001", "At nine.")])];
        assert_eq!(follows(&was, &[page("p-lindau01", &[("f-train001", "At ten.")])]), ["At ten."]);
        // A right is to a note on its page, and to one short line.
        assert_eq!(follows(&was, &[page("p-other001", &[("f-train001", "At ten.")])]), ["At nine."]);
        assert_eq!(follows(&[page("p-other001", &[("f-train001", "At nine.")])], &[page("p-other001", &[("f-train001", "At ten.")])]), ["At nine."]);
        assert_eq!(follows(&was, &[page("p-lindau01", &[("f-train001", &"x".repeat(FACT_MAX + 1))])]), ["At nine."]);
    }

    #[test]
    fn an_id_at_two_texts_names_neither() {
        let twice = page("p-lindau01", &[("f-train001", "At ten."), ("f-train001", "Eva is ill.")]);
        let one = page("p-lindau01", &[("f-train001", "At nine.")]);
        assert_eq!(follows(std::slice::from_ref(&one), std::slice::from_ref(&twice)), ["At nine."]);
        assert_eq!(follows(std::slice::from_ref(&twice), &[page("p-lindau01", &[("f-train001", "Eva is ill.")])]), ["At nine."]);
        assert_eq!(follows(std::slice::from_ref(&one), &[one.clone(), page("p-other001", &[("f-train001", "Eva is ill.")])]), ["At nine."]);
        assert_eq!(Sight::default().show(&None, &twice, &only(&["f-train001"])), Err(CannotShow::Changed));
        assert_eq!(Sight::default().show(&None, &twice, &only(&["f-train001", "f-other001"])), Err(CannotShow::Changed));
    }

    #[test]
    fn there_is_no_page_without_a_fact_and_no_fact_without_its_page() {
        let all = Entry::all_of(&None, &page("p-lindau01", &[("f-train001", "At nine.")]));
        assert_eq!(Sight::of(all.clone()).entries(), all);
        for alone in all {
            assert!(Sight::of(vec![alone]).is_empty());
        }
    }
}
