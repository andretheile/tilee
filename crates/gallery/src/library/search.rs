//! What fits a request in somebody's own words: of the library for whoever looks through the gallery, and of their own
//! tiles too for their builder, so that it builds nothing that is there.
//!
//! It is found by what the request means, as long as that can be said for all there is, and by its words. What means the
//! same comes first. A single word often means too little to come close to a tile, even to one that is called so.

use std::collections::HashSet;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{Board, Tile, View};
use tilee_document::in_language;
use tilee_kit::Answer;
use tilee_kit::limits::Rate;
use tilee_meaning::{Near, Text, Thing};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::taken::PAGE;

use super::entry::{Entry, Facts, Of, Words};
use super::shelf::{Shelf, Stock};
use super::{Library, too_often};

const A_MINUTE: usize = 30;

/// What there is for a request.
pub struct Search {
    request: String,
    near: Option<Near>,
    shelf: Arc<Shelf>,
    own: Option<Arc<Board>>,
}

/// How it was searched, and how something was found. What means the same fits better than what only has the words.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub enum By {
    Meaning,
    Words,
}

/// Something that fits.
pub struct Match<'a> {
    pub what: What<'a>,
    by: By,
    /// How well, compared with the others that were found the same way.
    fit: f64,
}

#[derive(Clone, Copy)]
pub enum What<'a> {
    Own(&'a TileName, &'a Tile),
    Entry(&'a Entry),
}

/// How often an account may search, whichever way.
pub fn limit() -> Rate<Arc<str>> {
    Rate::new(A_MINUTE, Duration::from_mins(1)).forgetting()
}

impl Library {
    /// Looks for what somebody asks for in the library, and among their published tiles if they want these too.
    pub async fn search(&self, account: &Arc<str>, request: String, with_own: bool) -> Answer<Search> {
        let counted = self.searches.take(Arc::clone(account), self.kit.clock.now());
        counted.map_err(|wait| too_often(wait, format!("at most {A_MINUTE} searches a minute; wait a little")))?;
        let near = match &self.meaning {
            Some(meaning) => meaning.near(&request, with_own.then_some(account)).await?,
            None => None,
        };
        let own = if with_own { Some(self.boards.board(account, View::Published).await?) } else { None };
        Ok(Search { request, near, shelf: self.stock.shelf().await?, own })
    }
}

impl Search {
    pub const fn by(&self) -> By {
        if self.near.is_some() { By::Meaning } else { By::Words }
    }

    /// The best of what fits, at most so many. An entry is left out when a tile that was taken from it fits too.
    pub fn best(&self, most: usize) -> Vec<Match<'_>> {
        let near = self.near.iter().flat_map(|near| self.near(near));
        let mut found: Vec<_> = near.map(|one| (one.what.place(), one)).collect();
        let is_near: HashSet<_> = found.iter().map(|(place, _)| place.clone()).collect();
        found.extend(self.by_words().map(|one| (one.what.place(), one)).filter(|(place, _)| !is_near.contains(place)));
        let from = |(_, one): &(_, Match<'_>)| if let What::Own(_, tile) = one.what { Some(tile.manifest.from.as_ref()?.entry.clone()) } else { None };
        let taken: HashSet<_> = found.iter().filter_map(from).collect();
        found.retain(|((is_entry, name), _)| !(*is_entry && taken.contains(name)));
        found.sort_by(|(a, better), (b, worse)| better.by.cmp(&worse.by).then_with(|| worse.fit.total_cmp(&better.fit)).then_with(|| a.cmp(b)));
        found.into_iter().take(most).map(|(_, one)| one).collect()
    }

    /// What is near, as far as it is still there.
    fn near<'a>(&'a self, near: &'a Near) -> impl Iterator<Item = Match<'a>> {
        let own = near.own.iter().filter_map(|(name, fit)| {
            let (name, tile) = self.own.as_ref()?.tiles.get_key_value(name)?;
            Some(Match { what: What::Own(name, tile), by: By::Meaning, fit: *fit })
        });
        own.chain(near.library.iter().filter_map(|(id, fit)| Some(Match { what: What::Entry(self.shelf.get(&id.parse().ok()?)?), by: By::Meaning, fit: *fit })))
    }

    /// What has every word of the request that counts. What has more of them in its title fits better.
    fn by_words(&self) -> impl Iterator<Item = Match<'_>> {
        let words = words(&self.request);
        let own = self.own.iter().flat_map(|board| &board.tiles).map(|(name, tile)| What::Own(name, tile));
        let all = own.chain(self.shelf.entries().iter().map(What::Entry)).take(if words.is_empty() { 0 } else { usize::MAX });
        all.filter_map(move |what| Some(Match { what, by: By::Words, fit: what.count(&words)? }))
    }
}

impl Match<'_> {
    /// How well it fits, as far as that says something to others: by words it is only an order.
    pub fn score(&self) -> Option<f64> {
        (self.by == By::Meaning).then(|| (self.fit * 1000.0).round() / 1000.0)
    }
}

/// The texts of the library, by which its entries are found by meaning.
pub struct Texts(pub Arc<Stock>);

impl tilee_meaning::Library for Texts {
    fn all(&self) -> BoxFuture<'_, Answer<Vec<Thing>>> {
        Box::pin(async {
            let shelf = self.0.shelf().await?;
            let things = shelf.entries().iter().flat_map(|entry| {
                let languages = match (&entry.of, &entry.facts.words.de) {
                    (Of::Account(_), _) => vec![None],
                    (_, None) => vec![Some(Language::En)],
                    (_, Some(_)) => vec![Some(Language::En), Some(Language::De)],
                };
                let thing = |language| Thing { id: entry.id.to_string(), language, mark: shelf.state(&entry.id).to_owned() };
                languages.into_iter().map(thing).collect::<Vec<_>>()
            });
            Ok(things.collect())
        })
    }

    fn read<'a>(&'a self, thing: &'a Thing) -> BoxFuture<'a, Answer<Option<Text>>> {
        Box::pin(async {
            let whole = if let Ok(id) = thing.id.parse() { self.0.whole(id).await? } else { None };
            Ok(whole.map(|whole| {
                let Words { title, description, .. } = whole.entry.facts.words.to(thing.language.unwrap_or(Language::En));
                let page = whole.file(PAGE).map(|page| match thing.language {
                    Some(language) if whole.entry.of == Of::Product => in_language(page, language),
                    _ => page.to_owned(),
                });
                Text { title: title.clone(), description: description.clone(), page }
            }))
        })
    }
}

/// Words that say nothing about a tile, so that whoever says "build me a weather tile" gets the weather.
static FILLERS: LazyLock<HashSet<&str>> = LazyLock::new(|| {
    "a an and the for of to in on my me i you please can could would build make create want need show widget tile board some something new \
     ein eine einen einem einer der die das den dem des und für fur mit mein meine meinen mir mich ich du bitte bau baue bauen mach mache machen \
     zeig zeige brauche möchte will hätte gern etwas was neues neu kannst"
        .split(' ')
        .collect()
});

/// The words of a request that count, each once.
fn words(request: &str) -> Vec<String> {
    let request = request.to_lowercase();
    let mut words: Vec<String> = Vec::new();
    for word in request.split(|c: char| !c.is_alphanumeric()) {
        if word.chars().nth(1).is_some() && !FILLERS.contains(word) && !words.iter().any(|known| known == word) {
            words.push(word.to_owned());
        }
    }
    words
}

/// How many of the words are in what something is called. None unless all are in what it says of itself.
fn count(words: &[String], called: &str, more: &str) -> Option<f64> {
    let (called, more) = (called.to_lowercase(), more.to_lowercase());
    let is_in_name = |word: &&String| called.contains(word.as_str());
    words.iter().all(|word| is_in_name(&word) || more.contains(word.as_str())).then(|| words.iter().filter(is_in_name).map(|_| 1.0).sum())
}

impl What<'_> {
    /// How well it fits by the words alone, in the language in which it fits best.
    fn count(self, words: &[String]) -> Option<f64> {
        match self {
            Self::Own(name, Tile { manifest, .. }) => {
                let title = |words: &Option<tilee_rules::manifest::Words>| words.as_ref().and_then(|words| words.title.clone()).unwrap_or_default();
                let called = format!("{name} {} {} {}", manifest.title, title(&manifest.en), title(&manifest.de));
                count(words, &called, manifest.description.as_deref().unwrap_or_default())
            }
            Self::Entry(Entry { facts, .. }) => {
                let Facts { words: said, tags, .. } = &**facts;
                let in_language = |Words { title, description, .. }: &Words| count(words, title, &format!("{description} {}", tags.join(" ")));
                [Some(&said.en), said.de.as_ref()].into_iter().flatten().filter_map(in_language).max_by(f64::total_cmp)
            }
        }
    }

    /// Where it stands among those that fit as well: their own tiles come first.
    fn place(self) -> (bool, String) {
        match self {
            Self::Own(name, _) => (false, name.to_string()),
            Self::Entry(entry) => (true, entry.id.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    /// The page counts the words alike when it looks through the ideas.
    #[derive(Deserialize)]
    struct Cases {
        filler: HashSet<String>,
        searches: Vec<(String, Vec<String>)>,
    }

    #[test]
    fn a_request_is_the_words_that_say_something() {
        let Cases { filler, searches } = serde_json::from_str(include_str!("../../../../docs/test-vectors/gallery.json")).unwrap();
        assert_eq!(filler, FILLERS.iter().map(ToString::to_string).collect());
        for (request, said) in &searches {
            assert_eq!(&words(request), said, "{request}");
        }
        assert_eq!(words("Baue mir bitte eine Übersicht für Bücher und Bücher"), ["übersicht", "bücher"]);
        assert_eq!(words("a b 7 c4"), ["c4"]);
    }
}
