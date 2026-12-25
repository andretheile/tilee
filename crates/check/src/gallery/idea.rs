//! An idea of a gallery: a tile that anybody can take, with a card that shows it.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_rules::json::{parse, stringify_indented, whole};
use tilee_rules::manifest::Size;
use tilee_rules::taken::{File, MANIFEST, PAGE};
use tilee_rules::{say, text};

use super::{Files, Kind, Listed, Texts, VERSION, Worded, Words, Wrong, other_field, version};
use crate::copy::Copy;
use crate::page::page_faults;
use crate::private::private_lines;
use crate::problem::{MOST, Problem, Reason};

/// An idea that is as it should be.
#[derive(Clone, Debug, PartialEq)]
pub struct Idea {
    pub card: Card,
    /// Its `idea.json`, as it came.
    pub card_text: String,
    /// The tile, as whoever takes it gets it.
    pub copy: Copy,
}

/// What an `idea.json` says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Card {
    pub version: u32,
    pub size: Size,
    pub tags: Vec<String>,
    /// The name that whoever made it wants to be credited by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credit: Option<String>,
    /// Its licence, by the name that SPDX has for it.
    pub licence: String,
    #[serde(flatten)]
    pub words: Worded<Words>,
}

impl Idea {
    /// Judges the files that came for an idea which the index of a gallery lists. `licence` is the one that the gallery
    /// asks for, if it asks for one.
    pub fn judge(listed: &Listed, files: Files, licence: Option<&str>) -> Result<Self, Vec<Problem>> {
        let (texts, wrong) = listed.texts(files);
        Self::read(&listed.name, texts, licence, wrong, |card| {
            let mut other = Vec::new();
            if card.version != listed.version {
                other.push(format!("its version is {}, and idea.json says {}", listed.version, card.version));
            }
            let words = listed.words.as_ref();
            for (language, differ) in
                [("English", words.map(|words| &words.en) != Some(&card.words.en)), ("German", words.and_then(|words| words.de.as_ref()) != card.words.de.as_ref())]
            {
                if differ {
                    other.push(format!("its {language} title and description are not those of idea.json"));
                }
            }
            other
        })
    }

    /// Judges a folder that no index describes yet, such as somebody proposes, and says how one would list it.
    pub fn of_folder(name: &str, files: &Files, licence: Option<&str>) -> Result<(Listed, Self), Vec<Problem>> {
        let (texts, wrong) = Kind::Idea.texts(name, files);
        let idea = Self::read(name, texts, licence, wrong, |_| vec![])?;
        Ok((Listed::of(name, idea.card.version, Some(idea.card.words.clone()), files), idea))
    }

    /// The project of its gallery that it runs, by its name there.
    #[must_use]
    pub fn project(&self) -> Option<&str> {
        self.copy.manifest.as_ref()?.project.as_deref()
    }

    /// What is wrong with it if its gallery lacks the project that it runs. `passed` says whether a project of the
    /// gallery is as it should be, and nothing of one that the gallery does not have.
    pub fn without_project(&self, passed: impl FnOnce(&str) -> Option<bool>) -> Option<Problem> {
        let name = self.project()?;
        let sentence = match passed(name) {
            Some(true) => return None,
            Some(false) => say!("gallery.problem.project_failed", name = name),
            None => say!("gallery.problem.project_missing", name = name),
        };
        Some(Problem::new(MANIFEST, None, Reason::Project, sentence))
    }

    /// `wrong` is what is wrong with its files already, and `compared` what else speaks against a card.
    fn read(name: &str, mut texts: Texts, licence: Option<&str>, mut wrong: Vec<Problem>, compared: impl FnOnce(&Card) -> Vec<String>) -> Result<Self, Vec<Problem>> {
        let not_accepted = |problem: &str| Problem::new(Card::FILE, None, Reason::IdeaJson, say!("gallery.problem.idea_json", problem = problem));
        let known: Vec<_> = wrong.iter().map(|problem| problem.file.clone()).collect();
        let card_text = texts.remove(Card::FILE);
        let card = match card_text.as_deref().map(Card::read) {
            Some(Ok(card)) => Some(card),
            Some(Err(problems)) => {
                wrong.extend(problems.iter().map(|problem| not_accepted(problem)));
                None
            }
            None => {
                if !known.iter().any(|file| file == Card::FILE) {
                    wrong.push(Problem::new(Card::FILE, None, Reason::Missing, say!("gallery.problem.idea_json_missing")));
                }
                None
            }
        };
        let card_text = card_text.unwrap_or_default();
        // The tile, as one that somebody offers. Only the gallery knows whether it has the project that the tile names.
        let copy = Copy::read(texts.into_iter().map(|(path, content)| File { path, content }).collect(), &[], name, |_| Ok(None));
        if let Some(card) = &card {
            wrong.extend(compared(card).iter().map(|problem| Kind::Idea.not_as_listed(Card::FILE, problem)));
            if licence.is_some_and(|licence| licence != card.licence) {
                wrong.push(Problem::new(Card::FILE, None, Reason::Licence, say!("gallery.problem.licence", licence = card.licence.as_str())));
            }
            if let Some(size) = copy.manifest.as_ref().map(|manifest| manifest.size).filter(|size| *size != card.size) {
                wrong.push(not_accepted(&format!("\"size\" is {} by {}, and widget.json gives the tile {} by {}", card.size.w, card.size.h, size.w, size.h)));
            }
        }
        wrong.extend(private_lines(&[File { path: Card::FILE.into(), content: card_text.clone() }], &Value::Null));

        let mut found = copy.private_lines(&Value::Null);
        found.extend(page_faults(copy.file(PAGE).unwrap_or_default()));
        if copy.manifest.as_ref().is_some_and(|manifest| manifest.from.is_some() || manifest.published.is_some()) {
            found.push(Problem::new(MANIFEST, None, Reason::From, say!("gallery.problem.from")));
        }
        // A file that did not come as it should is not missing besides.
        let is_known = |problem: &Problem| problem.reason == Reason::Missing && known.contains(&problem.file);
        wrong.extend(copy.problems(&found).into_iter().filter(|problem| !is_known(problem)));
        wrong.truncate(MOST);
        match card {
            Some(card) if wrong.is_empty() => Ok(Self { card, card_text, copy }),
            _ => Err(wrong),
        }
    }
}

impl Card {
    pub const FILE: &str = "idea.json";
    const TAGS_MAX: usize = 12;
    const COLUMNS_MAX: i64 = 12;
    const ROWS_MAX: i64 = 48;

    /// The text of the `idea.json` that says this.
    #[must_use]
    pub fn text(&self) -> String {
        format!("{}\n", stringify_indented(&json!(self)))
    }

    /// A name as somebody wants to be credited by, and nothing that could be a handle, an address or a link. The error says
    /// what is wrong with it.
    pub fn credit(name: &str) -> Result<&str, &'static str> {
        static ADDRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[@/:<>\\]|[\p{L}\p{N}-]\.\p{L}{2}").expect("the expression is one"));
        if text::trim(name).is_empty() || text::units(name) > 60 {
            Err("\"credit\" must be 1 to 60 characters, or left out")
        } else if name.contains(text::is_control_or_bidi) {
            Err("\"credit\" has a control character or one that changes the direction of text")
        } else if ADDRESS.is_match(name) {
            Err("\"credit\" is a name as its maker wants to be credited, never a handle, a mail address or an address of a site")
        } else {
            Ok(name)
        }
    }

    fn read(text: &str) -> Result<Self, Wrong> {
        let value = parse(text).map_err(|error| vec![format!("it is not valid JSON: {error}")])?;
        let fields = value.as_object().ok_or_else(|| vec!["it must be an object".into()])?;
        let mut wrong = Wrong::new();
        if let Some(other) = other_field(fields, &["version", "size", "tags", "credit", "licence", "en", "de"]) {
            wrong.push(format!("it has a field \"{other}\", which idea.json does not have"));
        }
        let field = |name: &str| fields.get(name).filter(|value| !value.is_null());
        let version = version(fields);
        if version.is_none() {
            wrong.push(VERSION.into());
        }
        let size = field("size").and_then(read_size);
        if size.is_none() {
            wrong.push(format!("\"size\" must be {{ \"w\": 1 to {}, \"h\": 1 to {} }}, the tile's size", Self::COLUMNS_MAX, Self::ROWS_MAX));
        }
        let tags = field("tags").map_or(Some(vec![]), read_tags);
        if tags.is_none() {
            wrong.push(format!("\"tags\" must be at most {} different words of lowercase letters, digits and hyphens", Self::TAGS_MAX));
        }
        let credit = field("credit").map(|credit| {
            let credit = credit.as_str().ok_or("\"credit\" must be a name, or left out").and_then(Self::credit);
            credit.map(str::to_owned).map_err(|problem| wrong.push(problem.into()))
        });
        let licence = field("licence").and_then(Value::as_str).filter(|licence| is_licence(licence));
        if licence.is_none() {
            wrong.push("\"licence\" must name the licence by its SPDX identifier, such as Apache-2.0".into());
        }
        let words = Worded::read(fields, &mut wrong);
        match (version, size, tags, licence, words) {
            (Some(version), Some(size), Some(tags), Some(licence), Some(words)) if wrong.is_empty() => {
                Ok(Self { version, size, tags, credit: credit.and_then(Result::ok), licence: licence.to_owned(), words })
            }
            _ => Err(wrong),
        }
    }
}

fn read_size(value: &Value) -> Option<Size> {
    let fields = value.as_object().filter(|fields| fields.len() == 2)?;
    let side = |name, max| fields.get(name).and_then(whole).filter(|side| (1..=max).contains(side)).and_then(|side| side.try_into().ok());
    Some(Size { w: side("w", Card::COLUMNS_MAX)?, h: side("h", Card::ROWS_MAX)? })
}

fn read_tags(value: &Value) -> Option<Vec<String>> {
    let is_tag = |tag: &str| {
        let letters = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
        (1..=30).contains(&tag.len()) && !tag.starts_with('-') && tag.bytes().all(|b| letters(b) || b == b'-')
    };
    let mut tags = Vec::new();
    for tag in value.as_array().filter(|tags| tags.len() <= Card::TAGS_MAX)? {
        let tag = tag.as_str().filter(|tag| is_tag(tag) && !tags.iter().any(|other| other == tag))?;
        tags.push(tag.to_owned());
    }
    Some(tags)
}

fn is_licence(name: &str) -> bool {
    (1..=40).contains(&name.len()) && name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
}
