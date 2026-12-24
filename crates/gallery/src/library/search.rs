//! Which entries fit a request in somebody's own words, by the words alone.

use std::collections::HashSet;
use std::sync::LazyLock;

use super::entry::{Entry, Facts};
use super::shelf::Shelf;

/// At most so many are found.
const MOST: usize = 24;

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

/// How many of the words are in what the entry is called. None unless all are in what it says of itself in one language.
fn fits(facts: &Facts, words: &[String]) -> Option<usize> {
    let tags = facts.tags.join(" ");
    let in_language = |said: &super::entry::Words| {
        let title = said.title.to_lowercase();
        let all = format!("{title} {} {}", said.description.to_lowercase(), tags.to_lowercase());
        words.iter().all(|word| all.contains(word.as_str())).then(|| words.iter().filter(|word| title.contains(word.as_str())).count())
    };
    [Some(&facts.words.en), facts.words.de.as_ref()].into_iter().flatten().filter_map(in_language).max()
}

impl Shelf {
    /// The entries that have every word of a request, those that have more of them in their title first.
    pub fn by_words(&self, request: &str) -> Vec<&Entry> {
        let words = words(request);
        if words.is_empty() {
            return Vec::new();
        }
        let mut found: Vec<_> = self.entries().iter().filter_map(|entry| Some((fits(&entry.facts, &words)?, entry.id.to_string(), entry))).collect();
        found.sort_by(|(more, a, _), (less, b, _)| less.cmp(more).then_with(|| a.cmp(b)));
        found.into_iter().take(MOST).map(|(.., entry)| entry).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_is_the_words_that_say_something() {
        assert_eq!(words("Build me a weather tile, please!"), ["weather"]);
        assert_eq!(words("Baue mir bitte eine Übersicht für Bücher und Bücher"), ["übersicht", "bücher"]);
        assert_eq!(words("a b 7 c4"), ["c4"]);
        assert_eq!(words("widget tile"), Vec::<String>::new());
    }
}
