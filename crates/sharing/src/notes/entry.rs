//! A single note as others can be shown it: the head of a page, or one fact of it, in the words that it had when its owner
//! said yes to them.

use jiff::civil::Date;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_rules::hash::Sha256;
use tilee_rules::json;
use tilee_rules::names::TileName;
use tilee_rules::notes::{EntryFact, EntryId, EntryLink, FACT_MAX, Head, PageEntries, PageId};
use tilee_rules::text::{code_points, is_control_or_bidi};
use tilee_storage::tiles::NoteCopy;

/// Whose assistant's notes: those of the tile or folder of this name, or of the board.
pub(super) type Set = Option<TileName>;

/// It never changes: other words are another one, with the same id.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Entry {
    pub id: EntryId,
    pub set: Set,
    pub page: PageId,
    pub words: Words,
    /// The words as a text. The same words are always the same text.
    text: String,
    /// The hash of the id and the words, so that the words of one entry are never another's. A right names it.
    pub sha: Sha256,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Words {
    Head(Head),
    Fact(Fact),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Fact {
    page: PageId,
    pub date: Option<Date>,
    pub text: String,
    /// Those that lead to a page of the same notes.
    pub links: Vec<EntryLink>,
    /// The hash of all its links as they stand in the file. No reader gets it: it would say that some are left out.
    links_sha: Sha256,
}

impl Fact {
    pub(crate) fn is_too_long(&self) -> bool {
        code_points(&self.text) > FACT_MAX
    }
}

impl Entry {
    /// What there is on a page: its head, and then its facts.
    pub fn all_of(set: &Set, page: &PageEntries) -> Vec<Self> {
        let Head { title, kind, about } = &page.head;
        let head = Head { title: seen(title), kind: *kind, about: seen(about) };
        let facts = page.facts.iter().map(|EntryFact { id, page: _, date, text, links, links_sha }| {
            let links = links.iter().map(|link| EntryLink { why: seen(&link.why), ..link.clone() }).collect();
            (id.clone().into(), Words::Fact(Fact { page: page.id.clone(), date: *date, text: seen(text), links, links_sha: links_sha.clone() }))
        });
        let all = [(page.id.clone().into(), Words::Head(head))].into_iter().chain(facts);
        all.map(|(id, words)| Self::new(id, set.clone(), page.id.clone(), words)).collect()
    }

    fn new(id: EntryId, set: Set, page: PageId, words: Words) -> Self {
        let text = json::stringify(&match &words {
            Words::Head(head) => json!(head),
            Words::Fact(fact) => json!(fact),
        });
        let sha = Sha256::of(format!("{id}\n{text}"));
        Self { id, set, page, words, text, sha }
    }

    /// From its copy; `None` when that holds anything but the words that its hash was made of.
    pub fn read(NoteCopy { entry, sha, set, page, words: text }: NoteCopy) -> Option<Self> {
        let (id, page): (EntryId, PageId) = (entry.try_into().ok()?, page.try_into().ok()?);
        if *Sha256::of(format!("{id}\n{text}")) != *sha {
            return None;
        }
        let words = if *id == *page { Words::Head(serde_json::from_str(&text).ok()?) } else { Words::Fact(serde_json::from_str(&text).ok()?) };
        let set = set.map(TryInto::try_into).transpose().ok()?;
        Some(Self { id, set, page, words, text, sha: sha.try_into().ok()? })
    }

    pub fn copy(&self) -> NoteCopy {
        NoteCopy { entry: self.id.to_string(), sha: self.sha.to_string(), set: self.set.as_ref().map(ToString::to_string), page: self.page.to_string(), words: self.text.clone() }
    }

    pub(crate) fn is_head(&self) -> bool {
        matches!(self.words, Words::Head(_))
    }

    /// What somebody who sees this gets when the owner made `now` of what was `was`: each part that the owner changed, as it
    /// is now. If another part is not as it was here, that is an assistant's work, which waits for the owner's yes.
    pub fn passed_on(&self, was: &Self, now: &Self) -> Self {
        let words = match (&self.words, &was.words, &now.words) {
            (Words::Head(here), Words::Head(was), Words::Head(now)) => Words::Head(Head {
                title: part(&here.title, &was.title, &now.title),
                kind: part(&here.kind, &was.kind, &now.kind),
                about: part(&here.about, &was.about, &now.about),
            }),
            (Words::Fact(here), Words::Fact(was), Words::Fact(now)) => {
                // Whether its links are others is said by their hash: what they lead to comes and goes without the fact.
                let links_sha = part(&here.links_sha, &was.links_sha, &now.links_sha);
                let links = if links_sha == now.links_sha { &now.links } else { &here.links };
                Words::Fact(Fact {
                    page: now.page.clone(),
                    date: part(&here.date, &was.date, &now.date),
                    text: part(&here.text, &was.text, &now.text),
                    links: links.clone(),
                    links_sha,
                })
            }
            // One id is never both.
            _ => return self.clone(),
        };
        Self::new(now.id.clone(), now.set.clone(), now.page.clone(), words)
    }
}

fn part<T: Clone + PartialEq>(here: &T, was: &T, now: &T) -> T {
    if was == now { here.clone() } else { now.clone() }
}

/// Words as others get them: without what nobody sees, which their owner did not see either.
fn seen(text: &str) -> String {
    text.chars().map(|c| if c != '\n' && is_control_or_bidi(c) { ' ' } else { c }).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    fn page(title: &str, about: &str, fact: &Value) -> PageEntries {
        serde_json::from_value(json!({ "path": "a.md", "sha": "0".repeat(64), "id": "p-lindau01", "head": { "title": title, "kind": "plan", "about": about }, "facts": [fact] }))
            .unwrap()
    }

    fn fact(text: &str, date: Option<&str>, links: &Value, links_sha: char) -> Value {
        json!({ "id": "f-train001", "page": "p-lindau01", "date": date, "text": text, "links": links, "linksSha": links_sha.to_string().repeat(64) })
    }

    /// The rights that are stored name words by these hashes.
    #[test]
    fn words_have_the_hash_that_they_always_had() {
        let link = json!([{ "to": "p-hotel001", "why": "where", "needs": true }]);
        let page_now = page("Zoë \"at\"\u{202e}9 </b>", "One\ntwo \u{0}three \u{1f385}", &fact("At nine.", Some("2026-12-01"), &link, 'a'));
        let entries = Entry::all_of(&None, &page_now);
        let copy = |at: usize| entries[at].copy();
        assert_eq!(copy(0).words, r#"{"title":"Zoë \"at\" 9 </b>","kind":"plan","about":"One\ntwo  three 🎅"}"#);
        assert_eq!(copy(0).sha, "3c68452ffbc3fae6cea603576bf65cdacf9ac3f9773affe1ddeb15a110cb69c6");
        assert_eq!(copy(1).sha, "2cfcf6a3469e6a177814cdd6d556b741d0c6b74d591d0c487378b15c4324f0b1");
        let undated = Entry::all_of(&None, &page("Trip", "", &fact("At nine.", None, &json!([]), 'a')));
        assert_eq!(undated[1].copy().sha, "15fd8119a721909e66d8eaf4808b43ee4caa891a7d7886c5723d3ac6618fba63");
        for entry in entries.into_iter().chain(undated) {
            assert_eq!(Entry::read(entry.copy()), Some(entry));
        }
    }

    #[test]
    fn a_copy_with_other_words_is_none() {
        let [head, fact] = Entry::all_of(&None, &page("Trip", "", &fact("At nine.", None, &json!([]), 'a'))).try_into().unwrap();
        for copy in [
            NoteCopy { words: head.copy().words.replace("Trip", "TRIP"), ..head.copy() },
            // The words of another entry.
            NoteCopy { entry: "f-other001".into(), ..fact.copy() },
            NoteCopy { entry: "../x".into(), ..fact.copy() },
        ] {
            assert_eq!(Entry::read(copy), None);
        }
    }

    #[test]
    fn of_a_fact_each_part_is_passed_on_by_itself() {
        let entry = |text: &str, date: &str, link: char| {
            let links = json!([{ "to": "p-hotel001", "why": link.to_string(), "needs": false }]);
            Entry::all_of(&None, &page("Trip", "", &fact(text, Some(date), &links, link))).remove(1)
        };
        // They still see the first text, and an assistant wrote the second.
        let here = entry("At nine.", "2026-12-01", 'a');
        let was = entry("Eva is ill.", "2026-12-02", 'b');
        assert_eq!(here.passed_on(&was, &entry("Eva is ill.", "2026-12-02", 'c')), entry("At nine.", "2026-12-01", 'c'));
        assert_eq!(here.passed_on(&was, &entry("Eva is ill.", "2026-12-03", 'b')), entry("At nine.", "2026-12-03", 'a'));
        assert_eq!(here.passed_on(&was, &entry("At ten.", "2026-12-02", 'b')), entry("At ten.", "2026-12-01", 'a'));
        // Of what was the same, everything is passed on.
        assert_eq!(here.passed_on(&here, &was), was);
    }
}
