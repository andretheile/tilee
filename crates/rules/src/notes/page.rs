//! One page of notes: how it is read from its file, and how it is changed and written.
//!
//! ```text
//! ---
//! id: p-7k2m9xq4
//! title: Emil
//! kind: person
//! ---
//! Your son, five years old.
//!
//! - 2026-12-10: Swims on Thursdays at 15:30. [[swimming-course|his course]] <!-- f-3c8q1dzt you Ab3dEf90 -->
//! ```
//!
//! - The file's name never changes, the title may. Links name the file's name, or an id.
//! - A line that starts with `- ` is a fact. The mark at its end holds the fact's id, where it comes from, the first
//!   characters of the run that wrote it, and `other` when somebody else wrote it: or `ok:` and the beginning of the
//!   hash of its words, once the person said that those are right.
//! - `[[page|why]]` links a fact with a page, and `needs [[page|why]]` says that it depends on it. The link belongs to
//!   the fact and goes with it. `[[@nora/p-…|why]]` names somebody else's page, and `[[tile:shifts|why]]` a tile.
//!
//! The reader takes whatever it finds: a file without a head, a line without a mark and a link to nowhere are shown,
//! never lost. [`Page::repair`] puts a page right, at its next change.
//!
//! `bin/board` in a workspace reads and writes pages by the same rules, for the assistant: `docs/test-vectors/notes.json`
//! has the cases for both.

use std::collections::HashSet;
use std::sync::LazyLock;

use jiff::civil::Date;
use regex::{Captures, Regex};

use super::messages::{FactRef, Link, PageKind, Refusal};
use super::source::{FactId, PageId, Source};
use super::{ABOUT_MAX, FACT_MAX, TITLE_MAX, WHY_MAX};
use crate::clock::day;
use crate::hash::Sha256;
use crate::text::{first, is_control_or_bidi, is_space, spaced, trim, units};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Page {
    /// It has the head or a mark of a page. A file without either is an older note.
    pub is_page: bool,
    has_head: bool,
    pub id: Option<PageId>,
    title: Option<String>,
    pub kind: PageKind,
    /// Lines of the head that are none of the three.
    more: Vec<String>,
    /// Everything below the head, in its order.
    pub parts: Vec<Part>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Part {
    Fact(Fact),
    /// The text between facts, without the empty lines around it.
    Text(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Fact {
    /// None when the line has no mark, or one that a line further up has too.
    pub id: Option<FactId>,
    /// The id that a line further up has: this fact would get it when that one goes.
    pub repeats: Option<FactId>,
    pub date: Option<Date>,
    /// Its words, without date, links and mark; a link inside them stands as its words.
    pub text: String,
    pub links: Vec<Link>,
    pub source: Option<Source>,
    /// The first characters of the run that wrote it.
    pub run: Option<String>,
    pub author: Author,
    /// Its lines in the file, exactly, without the last line break.
    raw: String,
}

/// Who wrote the words of a fact, as its mark says it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Author {
    /// The person or their assistant, as far as the mark knows: see [`Source::is_others`].
    Own,
    /// Somebody else.
    Other,
    /// Somebody else, and the person said that these words are right.
    Confirmed,
}

impl Page {
    /// Reads a file, whatever is in it. Only Markdown can be a page: another text is an older note, also with a head.
    pub fn read(file: &str, is_markdown: bool) -> Self {
        let file = with_line_feeds(file.strip_prefix('\u{feff}').unwrap_or(file));
        let lines: Vec<&str> = file.split('\n').collect();
        let mut page = Self::default();
        let head = page.read_head(&lines);
        page.has_head = head > 0;
        let mut lines = lines[head..].iter().copied().peekable();
        let mut text = Vec::new();
        let mut ids = HashSet::new();
        while let Some(line) = lines.next() {
            if !is_fact(line) {
                text.push(line);
                continue;
            }
            page.add_text(&text);
            text.clear();
            let mut raw = line.to_owned();
            // What is indented below a fact belongs to it.
            while let Some(more) = lines.next_if(|line| line.starts_with(BLANKS) && has_words(line.trim_start_matches(BLANKS))) {
                raw.push('\n');
                raw.push_str(more);
            }
            let mut fact = Fact::read(raw.trim_end_matches(is_space));
            if fact.id.as_ref().is_some_and(|id| !ids.insert(id.clone())) {
                fact.repeats = fact.id.take();
            }
            page.parts.push(Part::Fact(fact));
        }
        page.add_text(&text);
        page.is_page = is_markdown && (page.has_head || !ids.is_empty());
        page
    }

    /// Reads the head, if there is one, and says how many lines it has.
    fn read_head(&mut self, lines: &[&str]) -> usize {
        let is_rule = |line: &&str| line.trim_end_matches(is_space) == "---";
        let Some(end) = lines.first().filter(|line| is_rule(line)).and_then(|_| lines.iter().skip(1).position(is_rule)) else { return 0 };
        let head = &lines[1..=end];
        // Between two rules there may be text as well: a head is lines of `key: value` only.
        if !head.iter().all(|line| trim(line).is_empty() || head_line(line).is_some()) {
            return 0;
        }
        for line in head {
            let Some((key, value)) = head_line(line) else { continue };
            let value = unquoted(value);
            match key {
                "id" => self.id = self.id.take().or_else(|| value.try_into().ok()),
                "title" => self.title = self.title.take().or_else(|| Some(one_line(value, TITLE_MAX)).filter(|title| !title.is_empty())),
                "kind" => self.kind = trim(value).to_lowercase().parse().unwrap_or_default(),
                _ => self.more.push(line.trim_end_matches(is_space).to_owned()),
            }
        }
        end + 2
    }

    fn add_text(&mut self, lines: &[&str]) {
        if lines.iter().any(|line| !trim(line).is_empty()) {
            self.parts.push(Part::Text(lines.join("\n").trim_matches('\n').to_owned()));
        }
    }

    pub fn facts(&self) -> impl Iterator<Item = &Fact> {
        self.parts.iter().filter_map(|part| match part {
            Part::Fact(fact) => Some(fact),
            Part::Text(_) => None,
        })
    }

    /// The text above the first fact.
    fn first_text(&self) -> &str {
        match self.parts.first() {
            Some(Part::Text(text)) => text,
            _ => "",
        }
    }

    /// The words above the first fact, as one line; empty when there are none.
    pub fn about(&self) -> String {
        let lines = self.first_text().split('\n').map(trim);
        // A heading is a title, not a sentence.
        let words: Vec<&str> = lines.skip_while(|line| line.is_empty() || heading(line).is_some()).take_while(|line| !line.is_empty()).collect();
        one_line(&words.join(" "), ABOUT_MAX)
    }

    /// What the page in the file `name` is called: its title, or its first heading, or its file's name.
    pub fn title(&self, name: &str) -> String {
        if let Some(title) = &self.title {
            return title.clone();
        }
        let heading = self.first_text().split('\n').find_map(heading).map(|heading| one_line(heading, TITLE_MAX));
        heading.filter(|title| !title.is_empty()).unwrap_or_else(|| {
            let name = name.rsplit('/').next().unwrap_or(name);
            let words = spaced(name.strip_suffix(".txt").unwrap_or(name), |c| matches!(c, '-' | '_'));
            let mut letters = words.chars();
            let first = letters.next().map(char::to_uppercase);
            one_line(&first.into_iter().flatten().chain(letters).collect::<String>(), TITLE_MAX)
        })
    }

    /// The page as its file, with each fact and each text as they were in it unless they were changed.
    pub fn text(&self) -> String {
        let mut file = String::new();
        let mut add = |line: &str| {
            file.push_str(line);
            file.push('\n');
        };
        if self.is_page || self.has_head {
            add("---");
            self.id.iter().for_each(|id| add(&format!("id: {id}")));
            self.title.iter().filter(|title| !title.is_empty()).for_each(|title| add(&format!("title: {title}")));
            add(&format!("kind: {}", self.kind));
            self.more.iter().for_each(|line| add(line));
            add("---");
        }
        let mut before: Option<&Part> = None;
        for part in &self.parts {
            // Facts stand line under line; an empty line sets text apart.
            if before.is_some_and(|before| !matches!((before, part), (Part::Fact(_), Part::Fact(_)))) {
                add("");
            }
            add(match part {
                Part::Fact(fact) => &fact.raw,
                Part::Text(text) => text,
            });
            before = Some(part);
        }
        if file.is_empty() { "\n".to_owned() } else { file }
    }

    /// Gives the page in the file `name` everything that a page has: an id, a title and a mark at every fact. Lines that
    /// have theirs stay as they are.
    pub fn repair(&mut self, name: &str) {
        self.title = Some(self.title(name));
        self.id.get_or_insert_with(PageId::random);
        self.is_page = true;
        for part in &mut self.parts {
            if let Part::Fact(fact) = part
                && fact.id.is_none()
            {
                fact.id = Some(FactId::random());
                fact.raw = fact.line(true);
            }
        }
    }

    /// Adds a fact of the person's own below the last one, or below the text of a page without one.
    pub fn add(&mut self, date: Date, text: String, link: Link) {
        let mut fact = Fact {
            id: Some(FactId::random()),
            repeats: None,
            date: Some(date),
            text,
            links: vec![link],
            source: Some(Source::is("you")),
            run: None,
            author: Author::Own,
            raw: String::new(),
        };
        fact.raw = fact.line(true);
        let last = self.parts.iter().rposition(|part| matches!(part, Part::Fact(_)));
        self.parts.insert(last.map_or(self.parts.len(), |last| last + 1), Part::Fact(fact));
    }

    /// Finds the fact that somebody read before: its place in the page.
    pub fn find(&self, read: &FactRef) -> Result<usize, Refusal> {
        let place = |is: &dyn Fn(&Fact) -> bool| self.parts.iter().position(|part| matches!(part, Part::Fact(fact) if fact.id == read.id && is(fact)));
        match place(&|fact| fact.sha() == read.sha) {
            Some(at) => Ok(at),
            None if read.id.is_some() && place(&|_| true).is_some() => Err(Refusal::Changed),
            None => Err(Refusal::Gone),
        }
    }

    /// Changes the fact at a place that [`Page::find`] gave. An older note keeps its form, without a mark.
    pub fn change(&mut self, at: usize, change: impl FnOnce(&mut Fact) -> Result<(), Refusal>) -> Result<(), Refusal> {
        let Some(Part::Fact(fact)) = self.parts.get_mut(at) else { return Err(Refusal::Gone) };
        change(fact)?;
        fact.raw = fact.line(self.is_page);
        Ok(())
    }
}

impl Fact {
    /// Reads a fact of its lines.
    fn read(raw: &str) -> Self {
        let mut text = raw[1..].trim_start_matches(BLANKS).to_owned();
        let mut fact = Self { id: None, repeats: None, date: None, text: String::new(), links: Vec::new(), source: None, run: None, author: Author::Own, raw: raw.to_owned() };
        let mut confirms = None;
        if let Some(mark) = Mark::last(&text) {
            let mut words = mark.words;
            match words.last().map(String::as_str) {
                Some("other") => {
                    fact.author = Author::Other;
                    words.pop();
                }
                Some(word) if is_confirmation(word) => {
                    fact.author = Author::Other;
                    confirms = words.pop();
                }
                _ => {}
            }
            let mut words = words.into_iter();
            fact.id = Some(mark.id);
            fact.source = words.next().and_then(|word| word.try_into().ok());
            fact.run = words.next().filter(|word| (4..=64).contains(&word.len()) && word.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'));
            text.replace_range(mark.place, "");
        }
        let (date, words) = read_date(&text);
        fact.date = date;
        fact.links = links(words);
        let words = LINK.replace_all(without_last_links(words), |link: &Captures<'_>| {
            let Some((to, why)) = parts_of(link) else { return link[0].to_owned() };
            let needs = if link.get(1).is_some() { "needs " } else { "" };
            format!("{needs}{}", Some(trim(why)).filter(|why| !why.is_empty()).unwrap_or_else(|| trim(to)))
        });
        fact.text = trim(&words.split('\n').map(trim).collect::<Vec<_>>().join("\n")).to_owned();
        // Said of these words: with others in their place it says nothing.
        if confirms.is_some_and(|confirms| confirms == confirmation(&fact.text)) {
            fact.author = Author::Confirmed;
        }
        fact
    }

    /// Whether somebody else wrote it, whoever may change the person's own tiles apart.
    pub(crate) fn is_others(&self) -> bool {
        self.author != Author::Own || self.source.as_ref().is_some_and(Source::is_others)
    }

    /// The hash by which a change names the fact as it was read.
    pub fn sha(&self) -> Sha256 {
        Sha256::of(&self.raw)
    }

    /// The fact as a line of its file, with its mark or without.
    fn line(&self, is_marked: bool) -> String {
        let text = one_line(&self.text, FACT_MAX);
        let mut words = vec!["-".to_owned()];
        words.extend(self.date.map(|date| format!("{date}:")));
        words.extend(self.links.iter().map(|Link { to, why, needs }| {
            let (needs, bar) = (if *needs { "needs " } else { "" }, if why.is_empty() { "" } else { "|" });
            format!("{needs}[[{to}{bar}{why}]]")
        }));
        if let Some(id) = self.id.as_ref().filter(|_| is_marked) {
            let author = match self.author {
                Author::Own => None,
                Author::Other => Some("other".to_owned()),
                Author::Confirmed => Some(confirmation(&text)),
            };
            // A `-` stands where a later word needs an earlier one.
            let source = self.source.as_deref().or((self.run.is_some() || author.is_some()).then_some("-"));
            let run = self.run.as_deref().or((self.source.is_some() && author.is_some()).then_some("-"));
            let mark = [Some(&**id), source, run, author.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(" ");
            words.push(format!("<!-- {mark} -->"));
        }
        if !text.is_empty() {
            words.insert(1 + usize::from(self.date.is_some()), text);
        }
        words.join(" ")
    }
}

/// The mark of a fact, at the end of one of its lines.
struct Mark {
    id: FactId,
    words: Vec<String>,
    /// Where it stands, with the blanks around it.
    place: std::ops::Range<usize>,
}

impl Mark {
    /// The last one of a text: any before it is text.
    fn last(text: &str) -> Option<Self> {
        // What parts its words is what JavaScript takes for white space, as in `bin/board`.
        static MARK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)[ \t]*<!--[ \t]*(f-[a-z0-9]{4,32})((?:[ \t]+[\x{85}[^\s\x{feff}<>]]+){0,3})[ \t]*-->[ \t]*$").unwrap());
        let mark = MARK.captures_iter(text).last()?;
        Some(Self { id: mark[1].try_into().ok()?, words: mark[2].split(BLANKS).filter(|word| !word.is_empty()).map(str::to_owned).collect(), place: mark.get(0)?.range() })
    }
}

const BLANKS: [char; 2] = [' ', '\t'];

/// One link, with the word that says a dependency before it. Whether its parts are short enough, [`parts_of`] says.
static LINK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?:(?-u:\b)(needs)[ \t]+)?\[\[([^\[\]|\n]+)(?:\|([^\[\]\n]*))?\]\]").unwrap());

/// Where a link leads, and why.
fn parts_of<'a>(link: &Captures<'a>) -> Option<(&'a str, &'a str)> {
    let (to, why) = (link.get(2)?.as_str(), link.get(3).map_or("", |why| why.as_str()));
    (units(to) <= LINK_MAX && units(why) <= 400).then_some((to, why))
}

/// The most characters of a link's address.
pub(crate) const LINK_MAX: usize = 160;
/// The most links of one fact.
const LINKS_MAX: usize = 12;

/// The links in a text, each once.
fn links(text: &str) -> Vec<Link> {
    let mut links: Vec<Link> = Vec::new();
    for link in LINK.captures_iter(text) {
        let Some((to, why)) = parts_of(&link) else { continue };
        let to = trim(to);
        let link = Link { to: to.strip_suffix(".md").unwrap_or(to).to_owned(), why: one_line(why, WHY_MAX), needs: link.get(1).is_some() };
        if !link.to.is_empty() && links.len() < LINKS_MAX && !links.iter().any(|other| other.to == link.to && other.needs == link.needs) {
            links.push(link);
        }
    }
    links
}

/// A text without the links at its end, and without what stands before, between and after them: blanks and one `,` or
/// `;`.
fn without_last_links(text: &str) -> &str {
    let before = |end: usize| {
        let text = text[..end].trim_end_matches(BLANKS);
        text.strip_suffix([',', ';']).map_or(text, |text| text.trim_end_matches(BLANKS)).len()
    };
    let (mut left, mut end) = (text.len(), before(text.len()));
    let links: Vec<_> = LINK.captures_iter(text).filter(|link| parts_of(link).is_some()).filter_map(|link| link.get(0)).collect();
    for link in links.iter().rev() {
        if link.end() != end {
            break;
        }
        end = before(link.start());
        left = end;
    }
    &text[..left]
}

/// The day at the beginning of a fact, if it is one that there is, and what follows it.
fn read_date(text: &str) -> (Option<Date>, &str) {
    static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]{4}-[0-9]{2}-[0-9]{2})(?::[ \t]*|[ \t]+|$)").unwrap());
    let date = DATE.captures(text).and_then(|start| Some((day(&start[1])?, start.get(0)?.end())));
    date.map_or((None, text), |(date, end)| (Some(date), &text[end..]))
}

fn is_fact(line: &str) -> bool {
    line.strip_prefix(['-', '*']).is_some_and(|text| text.starts_with(BLANKS) && has_words(text.trim_start_matches(BLANKS)))
}

fn has_words(text: &str) -> bool {
    text.starts_with(|c| !is_space(c))
}

/// The words of a heading.
fn heading(line: &str) -> Option<&str> {
    let words = line.trim_start_matches('#');
    ((1..=6).contains(&(line.len() - words.len())) && words.starts_with(' ')).then(|| words.trim_start_matches(' ')).filter(|words| !words.is_empty())
}

/// The key and the value of a line in the head.
fn head_line(line: &str) -> Option<(&str, &str)> {
    let (key, value) = line.split_once(':')?;
    let is_key = key.starts_with(|c: char| c.is_ascii_alphabetic()) && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    is_key.then_some((key, value))
}

fn unquoted(value: &str) -> &str {
    let value = trim(value);
    ['"', '\''].iter().find_map(|quote| value.strip_prefix(*quote)?.strip_suffix(*quote)).unwrap_or(value)
}

/// What the person said of a fact's words that somebody else wrote: that these are right.
fn confirmation(text: &str) -> String {
    format!("ok:{}", &Sha256::of(text)[..8])
}

fn is_confirmation(word: &str) -> bool {
    word.strip_prefix("ok:").is_some_and(|hash| hash.len() == 8 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
}

/// A text as one line of at most `max` characters: what a title, a fact and the words of a link are.
pub fn one_line(text: &str, max: usize) -> String {
    first(trim(&spaced(text, |c| c == ' ' || is_control_or_bidi(c))), max).trim_end_matches(is_space).to_owned()
}

/// A text whose lines end as those of Unix do.
pub(crate) fn with_line_feeds(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}
