//! Something that everybody on this server may take, as the library lists it: what somebody here offers, a starter of the
//! product, or an idea of a gallery that the hub follows.

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_check::ShownProject;
use tilee_check::gallery::{Project, Worded};
use tilee_kit::{Answer, By, Caller, Everyone};
use tilee_rules::Language;
use tilee_rules::clock::Zone;
use tilee_rules::names::TileName;
use tilee_rules::projects;
use tilee_rules::taken::{PLAYBOOK, Script, hosts};

use super::on_board::OnBoard;
use crate::followed::StoredIdea;
use crate::ids::{GalleryId, Id};
use crate::proposals::Proposed;
use crate::starters::Starter;

pub struct Entry {
    pub id: Id,
    /// What a tile taken from it is called, where that name is free.
    pub name: TileName,
    /// Who it is said to be from; empty when nobody is named.
    pub by: String,
    pub taken: u32,
    pub of: Of,
    pub facts: Arc<Facts>,
    /// The project of packages that a tile taken from it runs.
    pub project: Option<Arc<Worded<ShownProject>>>,
}

/// Where it is from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Of {
    /// This account offers it.
    Account(Arc<str>),
    Product,
    /// A gallery, and the host it is at. The product's own is at none.
    Gallery(GalleryId, Option<String>),
}

/// What it says of itself in one version. This never changes.
pub struct Facts {
    pub version: u32,
    pub tags: Vec<String>,
    pub has_script: bool,
    /// Whom its scripts ask.
    pub contacts: Vec<String>,
    pub wants_secrets: Vec<String>,
    /// It has instructions for the assistant.
    pub has_playbook: bool,
    pub words: Worded<Words>,
    /// Whom the card of an idea names as its maker.
    pub credit: Option<String>,
    pub offered_at: Option<String>,
}

pub struct Words {
    pub title: String,
    pub description: String,
    /// The bytes of its files, with the example.
    pub size: usize,
}

impl Facts {
    pub(crate) fn of_starter(starter: &Starter) -> Self {
        let words = |language| Words { title: starter.title(language).into(), description: starter.description(language).into(), size: starter.bytes(language) };
        let scripts = || starter.files().iter().filter(|file| Script::named(&file.path).is_some());
        Self {
            version: starter.version(),
            tags: starter.tags().to_vec(),
            has_script: scripts().next().is_some(),
            contacts: hosts(scripts().map(|script| &*script.content)).into_iter().collect(),
            wants_secrets: Vec::new(),
            has_playbook: false,
            words: Worded { en: words(Language::En), de: Some(words(Language::De)) },
            credit: None,
            offered_at: None,
        }
    }

    pub(crate) fn of_idea(idea: StoredIdea) -> Self {
        let StoredIdea { card, has_script, contacts, wants_secrets, size, .. } = idea;
        let words = |words: tilee_check::gallery::Words| Words { title: words.title, description: words.description, size };
        Self {
            version: card.version,
            tags: card.tags,
            has_script,
            contacts,
            wants_secrets,
            has_playbook: idea.files.iter().any(|file| file.path == PLAYBOOK),
            words: Worded { en: words(card.words.en), de: card.words.de.map(words) },
            credit: card.credit,
            offered_at: None,
        }
    }
}

/// A gallery's project as it goes with a tile, in the languages in which it says what it is for.
pub(crate) fn project_for_tile(name: &projects::Name, project: &Project) -> Worded<tilee_check::Project> {
    let german = project.about.purpose.de.is_some();
    Worded { en: project.for_tile(name.clone(), Language::En), de: german.then(|| project.for_tile(name.clone(), Language::De)) }
}

/// The same as pages show it.
pub(crate) fn shown_project(project: &Worded<tilee_check::Project>) -> Worded<ShownProject> {
    Worded { en: project.en.shown(), de: project.de.as_ref().map(tilee_check::Project::shown) }
}

impl Entry {
    pub fn is_from(&self, account: &str) -> bool {
        matches!(&self.of, Of::Account(owner) if **owner == *account)
    }

    /// What it says of itself, which is the same for everybody.
    pub fn about(&self, language: Language) -> About<'_> {
        let Self { facts, .. } = self;
        let Words { title, description, .. } = facts.words.to(language);
        About {
            id: self.id.to_string(),
            version: facts.version,
            title,
            description,
            tags: &facts.tags,
            by: Credit { name: &self.by },
            has_script: facts.has_script,
            contacts: &facts.contacts,
            wants_secrets: &facts.wants_secrets,
            starter: self.of == Of::Product,
            widget: &self.name,
            gallery: if let Of::Gallery(id, host) = &self.of { Some(At { id: id.as_str(), host: host.as_deref() }) } else { None },
            project: self.project.as_ref().map(|project| project.to(language)),
            playbook: facts.has_playbook,
        }
    }

    /// As this reader is shown it, with where its preview is, their own tiles that were taken from it, and what became of
    /// proposing it to the product's gallery.
    pub fn shown<'a>(&'a self, reader: &Reader, preview: Option<String>, on_board: Vec<OnBoard>, proposed: Option<Proposed>) -> Shown<'a> {
        let Self { facts, .. } = self;
        Shown {
            about: self.about(reader.language),
            size: facts.words.to(reader.language).size,
            taken: self.taken,
            mine: self.is_from(&reader.account),
            offered_at: facts.offered_at.as_deref(),
            preview,
            on_board,
            proposed,
        }
    }
}

/// Who reads the library, and how it is shown to them.
#[derive(Clone, Debug)]
pub struct Reader {
    pub account: Arc<str>,
    pub language: Language,
    /// The session that previews are made for. An agent's run has none.
    pub session: Option<Arc<str>>,
    pub zone: Zone,
}

impl Reader {
    /// `asked` is the language that the request names.
    pub fn of(everyone: &Everyone<'_>, caller: &Caller, asked: Option<Language>) -> Answer<Self> {
        let account = Arc::clone(&caller.account);
        let session = if let By::Session { session, .. } = &caller.by { Some(Arc::clone(session)) } else { None };
        let language = asked.map_or_else(|| everyone.language(&account), Ok)?;
        let zone = Zone::named(&everyone.timezone(&account)?).unwrap_or_else(Zone::utc);
        Ok(Self { account, language, session, zone })
    }
}

/// What an entry says of itself, as it goes over the wire.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct About<'a> {
    id: String,
    version: u32,
    title: &'a str,
    description: &'a str,
    tags: &'a [String],
    by: Credit<'a>,
    has_script: bool,
    /// The hosts that its scripts name.
    contacts: &'a [String],
    /// The secrets that its scripts need.
    wants_secrets: &'a [String],
    /// It is of the product.
    starter: bool,
    /// What a tile taken from it is called, where that name is free.
    widget: &'a str,
    /// The gallery that it is an idea of.
    #[serde(skip_serializing_if = "Option::is_none")]
    gallery: Option<At<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<&'a ShownProject>,
    /// It has instructions for the assistant.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    playbook: bool,
}

/// An entry of the library as somebody with an account is shown it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "LibraryEntry")]
pub struct Shown<'a> {
    #[serde(flatten)]
    about: About<'a>,
    /// The bytes of its files, with the example.
    size: usize,
    /// How often somebody else took it.
    taken: u32,
    /// The reader offers it.
    mine: bool,
    offered_at: Option<&'a str>,
    /// Where its preview is, for this session and for some hours.
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<String>,
    /// The reader's tiles that were taken from it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    on_board: Vec<OnBoard>,
    /// For whoever offers it.
    #[serde(flatten)]
    proposed: Option<Proposed>,
}

/// Who it is said to be from; empty when nobody is named.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Credit<'a> {
    name: &'a str,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct At<'a> {
    id: &'a str,
    /// Where it is, unless it is the product's own.
    host: Option<&'a str>,
}
