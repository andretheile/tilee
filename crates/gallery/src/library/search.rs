//! What fits a request in somebody's own words: of the library for whoever looks through the gallery, and of their own
//! tiles too for their builder, so that it builds nothing that is there.

use std::collections::HashSet;
use std::sync::LazyLock;

use tilee_boards::{Board, Tile};
use tilee_rules::names::TileName;

use super::entry::{Entry, Facts, Words};
use super::shelf::Shelf;

/// Something that fits.
pub struct Match<'a> {
    pub what: What<'a>,
    /// How well, compared with the others that were found.
    fit: f64,
}

#[derive(Clone, Copy)]
pub enum What<'a> {
    Own(&'a TileName, &'a Tile),
    Entry(&'a Entry),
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

/// The best of what fits, at most so many. An entry is left out when a tile that was taken from it fits too.
fn best<'a>(fitting: impl Iterator<Item = Match<'a>>, most: usize) -> Vec<Match<'a>> {
    let mut found: Vec<_> = fitting.map(|one| (one.what.place(), one)).collect();
    let from = |(_, one): &(_, Match<'_>)| if let What::Own(_, tile) = one.what { Some(tile.manifest.from.as_ref()?.entry.clone()) } else { None };
    let taken: HashSet<_> = found.iter().filter_map(from).collect();
    found.retain(|((is_entry, name), _)| !(*is_entry && taken.contains(name)));
    found.sort_by(|(a, better), (b, worse)| worse.fit.total_cmp(&better.fit).then_with(|| a.cmp(b)));
    found.into_iter().take(most).map(|(_, one)| one).collect()
}

impl Shelf {
    /// What has every word of a request, at most so many. What has more of them in its title comes first.
    pub fn by_words<'a>(&'a self, request: &str, own: Option<&'a Board>, most: usize) -> Vec<Match<'a>> {
        let words = words(request);
        if words.is_empty() {
            return Vec::new();
        }
        let own = own.into_iter().flat_map(|board| &board.tiles).map(|(name, tile)| What::Own(name, tile));
        let all = own.chain(self.entries().iter().map(What::Entry));
        best(all.filter_map(|what| Some(Match { what, fit: what.count(&words)? })), most)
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
