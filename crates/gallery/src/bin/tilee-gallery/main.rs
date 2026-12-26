//! The gallery from the command line, for whoever writes tiles for it.
//!
//! ```text
//! check                         what comes with the product: the starters, the ideas in words, and the copy of the
//!                               shared gallery in gallery/shared
//! check --dir <folder>          a checkout of a gallery's repository, also with a change that somebody proposes to it
//! check --dir <folder> --published
//!                               a gallery as it is served, with its index.json, and its looks.json if it has looks
//! index <folder> [--out <folder>]
//!                               writes the index.json and the looks.json of a gallery; with --out, all that is served
//!                               goes there
//! pull <checkout> [--into <folder>] [--repository <address>]
//!                               makes the copy in gallery/shared anew from a commit of the gallery's repository
//! starters [--at <moment>] [--zone <name>]
//!                               the starters as a hub gives and shows them, in JSON, their examples as at that moment
//! document                      the document that shows a tile, in JSON, for the tile that standard input tells of
//! ```
//!
//! It judges as a hub does: what passes here a hub shows, and what a hub would leave out is a fault here. It only reads
//! what others wrote, runs nothing of it, and never uses the network. What it was asked for is on standard output, with
//! the notices that GitHub shows beside a change. Faults, one on a line, are on standard error. The exit code is 0
//! when all is well, 1 with a fault, and 2 when the command was not understood.

mod folder;
mod pages;
mod source;

use std::collections::HashMap;
use std::fmt::Display;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use jiff::Timestamp;
use tilee_check::Copy;
use tilee_check::gallery::{Index, Looks};
use tilee_gallery::Starters;
use tilee_rules::clock::{self, Zone};
use tilee_rules::text;

use folder::Gallery;
use source::{Source, commit_of};

const USAGE: &str = "usage: tilee-gallery check [--dir <folder> [--published]] | index <folder> [--out <folder>] | pull <checkout> [--into <folder>] [--repository <address>] \
                     | starters [--at <moment>] [--zone <name>] | document";

/// Whom a tile that is taken from a starter is from.
const PRODUCT: &str = "Tilee";

/// Why a command ends without what it was given for.
enum Stopped {
    Misgiven(String),
    Faults(Vec<String>),
}

impl Stopped {
    fn because(why: impl Into<String>) -> Self {
        Self::Faults(vec![why.into()])
    }

    /// The system did not let it read or write this.
    fn at(path: &Path) -> impl FnOnce(std::io::Error) -> Self {
        move |error| Self::because(format!("{}: {error}", path.display()))
    }
}

fn main() -> ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    match run(&words) {
        Ok(done) => {
            println!("{done}");
            ExitCode::SUCCESS
        }
        Err(Stopped::Misgiven(what)) => {
            eprintln!("{what}\n{USAGE}");
            ExitCode::from(2)
        }
        Err(Stopped::Faults(faults)) => {
            faults.iter().for_each(|fault| eprintln!("{}", line(fault)));
            ExitCode::FAILURE
        }
    }
}

fn run(words: &[String]) -> Result<String, Stopped> {
    let (command, rest) = words.split_first().ok_or_else(|| Stopped::Misgiven("there is no command".into()))?;
    match command.as_str() {
        "check" => {
            let given = Given::read(rest, 0, &["--dir"], &["--published"])?;
            match given.path("--dir") {
                None if given.has("--published") => Err(Stopped::Misgiven("--published is for a folder that --dir names".into())),
                None => check_product(),
                Some(folder) => check(&folder, if given.has("--published") { Kind::Published } else { Kind::Repository }).map(|gallery| gallery.to_string()),
            }
        }
        "index" => {
            let given = Given::read(rest, 1, &["--out"], &[])?;
            index(Path::new(given.folder), given.path("--out"))
        }
        "pull" => {
            let given = Given::read(rest, 1, &["--into", "--repository"], &[])?;
            pull(Path::new(given.folder), &given.path("--into").unwrap_or_else(copy), given.options.get("--repository").copied())
        }
        "starters" => {
            let given = Given::read(rest, 0, &["--at", "--zone"], &[])?;
            let now = given.value("--at", clock::moment, "a moment such as 2026-12-24T18:00:00Z")?;
            let zone = given.value("--zone", Zone::named, "a time zone such as Europe/Berlin")?;
            let now = now.unwrap_or_else(|| Timestamp::now().as_millisecond());
            Ok(pages::starters(&Starters::read(&product(), PRODUCT), now, &zone.unwrap_or_else(Zone::utc)))
        }
        "document" => {
            Given::read(rest, 0, &[], &[])?;
            let shown = io::read_to_string(io::stdin()).map_err(|error| Stopped::because(format!("standard input: {error}")))?;
            pages::document(&shown).map_err(Stopped::Misgiven)
        }
        other => Err(Stopped::Misgiven(format!("there is no command {other}"))),
    }
}

/// What stands behind the name of a command.
struct Given<'a> {
    folder: &'a str,
    options: HashMap<&'a str, &'a str>,
}

impl<'a> Given<'a> {
    fn read(words: &'a [String], folders: usize, with_value: &[&str], without: &[&str]) -> Result<Self, Stopped> {
        let mut given = Vec::new();
        let mut options = HashMap::new();
        let mut words = words.iter().map(String::as_str);
        while let Some(word) = words.next() {
            if with_value.contains(&word) {
                let value = words.next().ok_or_else(|| Stopped::Misgiven(format!("{word} needs a value")))?;
                options.insert(word, value);
            } else if without.contains(&word) {
                options.insert(word, "");
            } else if word.starts_with("--") {
                return Err(Stopped::Misgiven(format!("there is no {word} here")));
            } else {
                given.push(word);
            }
        }
        if given.len() != folders {
            return Err(Stopped::Misgiven(if folders == 0 { "check takes a folder with --dir" } else { "it needs one folder" }.into()));
        }
        Ok(Self { folder: given.first().copied().unwrap_or_default(), options })
    }

    fn has(&self, option: &str) -> bool {
        self.options.contains_key(option)
    }

    fn path(&self, option: &str) -> Option<PathBuf> {
        self.options.get(option).map(PathBuf::from)
    }

    /// What `read` makes of the option's text, which is to be `like` this.
    fn value<T>(&self, option: &str, read: impl FnOnce(&str) -> Option<T>, like: &str) -> Result<Option<T>, Stopped> {
        self.options.get(option).map(|text| read(text).ok_or_else(|| Stopped::Misgiven(format!("{option} is to be {like}")))).transpose()
    }
}

/// What a folder is, by which it has an `index.json` or none.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Repository,
    Published,
    Copy,
}

/// The gallery of a folder, if nothing is wrong with it.
fn check(folder: &Path, kind: Kind) -> Result<Gallery, Stopped> {
    let gallery = read(folder, if kind == Kind::Copy { &[Index::FILE, Looks::FILE, Source::FILE] } else { &[Index::FILE, Looks::FILE] })?;
    let mut faults = Vec::new();
    for (name, list, holds) in [
        (Index::FILE, Some(gallery.index()), "it names every idea and project with the hash of each file"),
        (Looks::FILE, gallery.look_list(), "it has every look, and a gallery without looks has none"),
    ] {
        let file = folder.join(name);
        let fault = match (kind, fs::read_to_string(&file).ok()) {
            (Kind::Repository, _) if file.exists() => "is in the folder: it is made when the gallery is published, and never kept in its repository".into(),
            (Kind::Repository, _) => continue,
            (_, written) if written == list => continue,
            (_, Some(_)) => format!("is not the one of this gallery: {holds} (pnpm gallery:index makes it)"),
            (_, None) => "is missing (pnpm gallery:index makes it)".into(),
        };
        faults.push(format!("{name} {fault}"));
    }
    if faults.is_empty() { Ok(gallery) } else { Err(Stopped::Faults(faults)) }
}

/// Reads a folder, and says what there is to say of it besides its faults.
fn read(folder: &Path, beside: &[&str]) -> Result<Gallery, Stopped> {
    let mut remarks = folder::Remarks::default();
    let read = Gallery::read(folder, beside, &mut remarks);
    remarks.notices.iter().for_each(|notice| println!("{}", line(notice)));
    remarks.notes.iter().for_each(note);
    read
}

fn check_product() -> Result<String, Stopped> {
    let starters = Starters::read(&product(), PRODUCT);
    for starter in starters.iter() {
        let tile = Copy::read(starter.files().to_vec(), &[], starter.name(), |_| Ok(None));
        tile.warnings().iter().for_each(|warning| note(&folder::told(&format!("starters/{}", starter.name()), warning)));
    }
    let shared = check(&copy(), Kind::Copy).and_then(|gallery| Source::read(&copy()).map(|_| gallery));
    match shared {
        Ok(shared) if starters.faults().is_empty() => Ok(format!("{} starters, {} ideas in words\n{shared}", starters.iter().count(), starters.ideas().len())),
        shared => {
            let mut faults = starters.faults().to_vec();
            if let Err(Stopped::Faults(others)) = shared {
                faults.extend(others);
            }
            Err(Stopped::Faults(faults))
        }
    }
}

fn index(folder: &Path, out: Option<PathBuf>) -> Result<String, Stopped> {
    let gallery = read(folder, &[Index::FILE, Looks::FILE, Source::FILE])?;
    let written = match out {
        Some(out) => {
            let has_files = fs::read_dir(&out).is_ok_and(|mut files| files.any(|file| file.is_ok_and(|file| !file.file_name().to_string_lossy().starts_with('.'))));
            if has_files {
                return Err(Stopped::Misgiven(format!("{} is not empty", out.display())));
            }
            gallery.write_to(&out)?;
            out
        }
        None => {
            gallery.write_lists_to(folder)?;
            folder.to_owned()
        }
    };
    Ok(format!("{} is written. {gallery}", written.join(Index::FILE).display()))
}

/// Makes a copy of a gallery anew, which is then exactly a commit of its repository.
fn pull(checkout: &Path, into: &Path, repository: Option<&str>) -> Result<String, Stopped> {
    let commit = commit_of(checkout)?;
    let gallery = check(checkout, Kind::Repository)?;
    let is_new = fs::read_dir(into).map_or(true, |mut files| files.next().is_none());
    if !is_new && !into.join(Source::FILE).exists() {
        return Err(Stopped::because(format!("{} has no {}, so it is no copy of a gallery, and nothing in it was changed", into.display(), Source::FILE)));
    }
    let repository = match repository {
        Some(repository) => repository.to_owned(),
        None if is_new => String::new(),
        None => Source::read(into)?.repository,
    };
    let source = Source::new(repository, commit).map_err(Stopped::Misgiven)?;
    gallery.write_to(into)?;
    source.write_to(into)?;
    Ok(format!("{} is now the gallery at {}. {gallery}", into.display(), source.commit))
}

/// The folder of the product's gallery.
fn product() -> PathBuf {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent();
    crates.and_then(Path::parent).unwrap_or(Path::new("")).join("gallery")
}

/// The copy of the shared gallery that every build has.
fn copy() -> PathBuf {
    product().join("shared")
}

fn note(remark: &impl Display) {
    eprintln!("note: {}", line(&remark.to_string()));
}

/// A text in one line, whatever others wrote into it.
fn line(text: &str) -> String {
    text::spaced(text, char::is_control).to_string()
}
