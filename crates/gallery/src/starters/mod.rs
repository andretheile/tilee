//! The starters, which come with the product and which anybody takes a tile from, and the product's ideas in
//! words for the assistant.
//!
//! A starter is a folder: `starter.json`, `index.html`, which is written once for both languages, `strings.json`
//! with its words, `example.en.json` and `example.de.json`, and maybe the scripts that `starter.json` names. A
//! starter that names another one as its `page` has that one's page and strings, and none of its own. A tile that
//! is taken gets the page with its strings as a block, a `widget.json` and the scripts, the same for
//! everybody, and never data: the example is for the gallery's preview.

mod dates;
mod ideas;
mod manifest;

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

use serde_json::Value;
use tilee_rules::clock::Zone;
use tilee_rules::names::TileName;
use tilee_rules::taken::File;
use tilee_rules::{Language, json};

pub use ideas::{Idea, IdeaWords};
use manifest::Manifest;

/// What an entry's id begins with when it is a starter.
const ID_PREFIX: &str = "st_";

/// The starters and the ideas, read once.
#[derive(Default)]
pub struct Starters {
    starters: BTreeMap<TileName, Starter>,
    ideas: Vec<Idea>,
    faults: Vec<String>,
}

pub struct Starter {
    name: TileName,
    manifest: Manifest,
    files: Vec<File>,
    examples: [Value; 2],
}

impl Starters {
    /// Reads the product's folder `gallery/`. `product` is what this server calls Tilee: whom a taken tile is from.
    /// What has a fault is left out.
    pub fn read(gallery: &Path, product: &str) -> Self {
        let mut read = Self::default();
        let folders = fs::read_dir(gallery.join("starters")).into_iter().flatten().flatten().filter(|entry| entry.path().join("starter.json").is_file());
        for folder in folders {
            let name = folder.file_name().to_string_lossy().into_owned();
            match Starter::read(&folder.path(), &name, product) {
                Ok(starter) => _ = read.starters.insert(starter.name.clone(), starter),
                Err(fault) => read.faults.push(format!("{name}: {fault}")),
            }
        }
        match text(&gallery.join("ideas.json"), "ideas.json").and_then(|json| ideas::read(&json)) {
            Ok(ideas) => read.ideas = ideas,
            Err(fault) => read.faults.push(fault),
        }
        read
    }

    /// What was left out, and why: for the log, and for whoever writes a starter.
    pub fn faults(&self) -> &[String] {
        &self.faults
    }

    /// The starters by their names.
    pub fn iter(&self) -> impl Iterator<Item = &Starter> {
        self.starters.values()
    }

    pub fn get(&self, name: &str) -> Option<&Starter> {
        self.starters.get(name)
    }

    pub fn ideas(&self) -> &[Idea] {
        &self.ideas
    }
}

impl Starter {
    fn read(folder: &Path, name: &str, product: &str) -> Result<Self, String> {
        let name = TileName::try_from(name).map_err(|_| "the folder's name is not a starter's: lowercase letters, digits and hyphens, at most 40")?;
        let text = |file: &str| text(&folder.join(file), file);
        let manifest = Manifest::read(&text("starter.json")?)?;
        let page = match &manifest.page {
            None => tilee_document::with_strings(&text("index.html")?, &text("strings.json")?)?,
            Some(other) => {
                let other = TileName::try_from(other.as_str()).map_err(|_| "starter.json: \"page\" must be the name of another starter")?;
                let text = |file: &str| self::text(&folder.with_file_name(&*other).join(file), &format!("{other}/{file}"));
                tilee_document::with_strings(&text("index.html")?, &text("strings.json")?)?
            }
        };
        let example = |language: Language| {
            let file = format!("example.{language}.json");
            let example = json::parse(&text(&file)?).map_err(|error| format!("{file} is not valid JSON: {error}"))?;
            dates::made_real(&example, 0, &Zone::utc()).map_err(|fault| format!("{file}: {fault}")).map(|_| example)
        };
        let examples = [example(Language::En)?, example(Language::De)?];
        let id = format!("{ID_PREFIX}{name}");
        let mut files = vec![File { path: "index.html".into(), content: page }, File { path: "widget.json".into(), content: manifest.widget_json(&id, product) }];
        for script in manifest.scripts() {
            files.push(File { path: script.into(), content: text(script)? });
        }
        Ok(Self { name, manifest, files, examples })
    }

    pub fn name(&self) -> &TileName {
        &self.name
    }

    pub fn id(&self) -> String {
        format!("{ID_PREFIX}{}", self.name)
    }

    pub fn version(&self) -> u32 {
        self.manifest.version
    }

    pub fn tags(&self) -> &[String] {
        &self.manifest.tags
    }

    pub fn title(&self, language: Language) -> &str {
        &self.manifest.words(language).title
    }

    pub fn description(&self, language: Language) -> &str {
        &self.manifest.words(language).description
    }

    /// What a tile taken from it gets: the page, which has both languages, its `widget.json`, and the scripts that run
    /// in its owner's workspace.
    pub fn files(&self) -> &[File] {
        &self.files
    }

    /// What the preview shows, as if it had been in use until now.
    pub fn example(&self, language: Language, now: i64, zone: &Zone) -> Value {
        let example = &self.examples[language as usize];
        dates::made_real(example, now, zone).unwrap_or_else(|_| example.clone())
    }

    /// How large its files are, with the example.
    pub fn bytes(&self, language: Language) -> usize {
        self.files.iter().map(|file| file.content.len()).sum::<usize>() + json::stringify(&self.examples[language as usize]).len()
    }
}

/// The names of starters and ideas.
fn is_name(name: &str) -> bool {
    name.len() <= 40 && !name.starts_with('-') && is_words(name)
}

/// Lowercase letters, digits and hyphens.
fn is_words(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

fn text(path: &Path, file: &str) -> Result<String, String> {
    fs::read_to_string(path).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => format!("{file} is missing"),
        _ => format!("{file} cannot be read: {error}"),
    })
}
