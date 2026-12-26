//! The folder that a tile gets in the product's gallery, made of what somebody offers here and of what they type for its
//! card. They are shown all of it and say yes to that very folder, by its hash.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_check::gallery::{About, Card, Idea, LICENCE, Project as Theirs, Worded, Words};
use tilee_check::{Copy, Problem, Project, ShownProject};
use tilee_kit::{Answer, Refusal};
use tilee_rules::hash::sha256;
use tilee_rules::json::stringify;
use tilee_rules::manifest::Size;
use tilee_rules::names::TileName;
use tilee_rules::projects::{Hosts, Name};
use tilee_rules::taken::File;
use tilee_rules::text::trim;

use super::stored::{AboutProject, New, StoredProject, Thing};
use crate::library::Offer;

/// Which text a person says yes to when they propose a tile, and the text.
const CONSENT: (&str, &str) = (
    "6",
    "I give this tile's code, its example data, the texts I wrote for its card and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. \
     Anyone may copy, change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a \
     maintainer decides, and my handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only \
     be left out of later versions of the gallery.",
);

/// What somebody types to share a tile with everyone, and what they were shown of it.
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ContributionRequest")]
pub struct Typed {
    /// The version of the text that they said yes to.
    pub consent: String,
    /// The version of their offer that they saw.
    entry_version: u32,
    /// What names the project that the text named.
    project: Option<String>,
    name: TileName,
    version: u32,
    credit: Option<String>,
    en: Words,
    de: Option<Words>,
    tags: Option<Vec<String>>,
    /// What the project is for, when it goes with the tile.
    #[serde(default)]
    purpose: Purpose,
}

#[derive(Default, Deserialize, JsonSchema)]
#[schemars(inline)]
struct Purpose {
    en: Option<String>,
    de: Option<String>,
}

/// The folder of an idea, and that of its project.
pub struct Folder {
    pub name: TileName,
    pub card: Card,
    pub files: Vec<File>,
    pub project: Option<ProjectFolder>,
}

/// The project that a tile runs, beside the one that the gallery has by that name.
pub struct Beside {
    /// As it is in its owner's workspace.
    ours: Project,
    theirs: Option<Theirs>,
    /// What names it as the tile was offered with it.
    digest: String,
}

/// The same with the files that go with the tile. There are none when the gallery has this very project.
pub struct ProjectFolder {
    beside: Beside,
    pub files: Vec<File>,
}

/// How the project of a tile stands beside what the gallery has.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ProjectBeside")]
pub enum Kind {
    /// The gallery has it, with these very packages and hosts.
    There,
    New,
    /// The gallery has another one by this name.
    Changed,
}

/// The same before anything is typed, with what the gallery says that it is for, if it has one by this name.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
pub struct ShownBeside {
    kind: Kind,
    name: Name,
    gallery: Option<TheirPurpose>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct TheirPurpose {
    en: String,
    de: Option<String>,
}

/// The project of a folder as a page shows it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ContributionProject")]
pub struct ShownFolder<'a> {
    kind: Kind,
    name: &'a Name,
    package: &'a str,
    version: &'a str,
    packages: usize,
    hosts: &'a Hosts,
    /// The version that the gallery has, where this one replaces it, and the one that the tile needs there.
    from: Option<u32>,
    to: u32,
    files: &'a [File],
}

impl Typed {
    /// Whether this is a yes to what is offered now, and to the text as it is now.
    pub(crate) fn is_yes_to(&self, offer: &Offer) -> Answer<()> {
        let project = offer.project.as_ref().map(Project::shown);
        if self.consent != CONSENT.0 {
            let current = json!({ "version": CONSENT.0, "text": consent(project.as_ref()) });
            return Err(Refusal::conflict("consent_outdated", "the consent text has changed; show the current one").beside("consent", current));
        }
        let version = offer.facts.version;
        let changed = |why: String| Err(Refusal::conflict("changed", why).beside("entry", json!({ "id": offer.id, "version": version })));
        match (&project, &self.project) {
            (Some(_), None) => {
                let why = "this tile runs a project of packages; show the consent that names it, and send \"project\": the digest of the project shown";
                return Err(Refusal::conflict("project_not_seen", why));
            }
            (Some(shown), Some(seen)) if *seen != shown.digest => {
                return changed("the project this tile runs is not the one the consent named; look at it again before it is shared".into());
            }
            _ => {}
        }
        if self.entry_version != version {
            return changed(format!("the entry is at version {version} now; look at it again before it is shared"));
        }
        Ok(())
    }

    /// The name to be credited by, if they want one.
    pub fn credit(&self) -> Answer<Option<&str>> {
        let Some(credit) = written(self.credit.as_deref()) else { return Ok(None) };
        Card::credit(credit).map(Some).map_err(|why| Refusal::invalid("invalid_credit", why))
    }

    /// What the project is for, which has to be said when it goes with the tile.
    fn purpose(&self) -> Answer<Worded<String>> {
        let one = |language: &str, purpose: Option<&str>| {
            let Some(purpose) = written(purpose) else { return Ok(None) };
            About::purpose(language, purpose).map(|purpose| Some(purpose.to_owned())).map_err(|why| Refusal::invalid("invalid_purpose", why).beside("field", language))
        };
        let Some(en) = one("en", self.purpose.en.as_deref())? else {
            let why = "this tile's project goes with it: say in English what the project is for (\"purpose\": { \"en\" }), and in German when you can";
            return Err(Refusal::invalid("purpose_required", why));
        };
        Ok(Worded { en, de: one("de", self.purpose.de.as_deref())? })
    }
}

/// What somebody typed, if it says anything.
fn written(typed: Option<&str>) -> Option<&str> {
    typed.map(trim).filter(|typed| !typed.is_empty())
}

/// The text of the consent for a tile that runs this project.
fn consent(project: Option<&ShownProject>) -> String {
    let Some(ShownProject { name, main, version, packages, hosts, .. }) = project else { return CONSENT.1.to_owned() };
    let (count, hosts) = (packages.len(), hosts.iter().map(|host| &**host).collect::<Vec<_>>().join(", "));
    format!(
        "{} With it I give the project {name} to everyone under the same licence: its lock, which names the package {main} at version {version} and every package from PyPI it \
         installs (in all: {count}), each with its hashes, the hosts it may reach: {hosts}, and, when its folder goes with the tile, its purpose as I wrote it here.",
        CONSENT.1
    )
}

impl Folder {
    /// Makes the folder of what somebody offers. The files are those of the offer, and nothing else that this server knows
    /// is in it.
    pub fn make(offer: &Offer, project: Option<Beside>, typed: Typed) -> Answer<Self> {
        let credit = typed.credit()?.map(str::to_owned);
        let project = project.map(|project| project.folder(&typed)).transpose()?;
        let words = |Words { title, description }| Words { title: trim(&title).to_owned(), description: trim(&description).to_owned() };
        let size = Copy::read(offer.files.clone(), &[], &offer.tile, |_| Ok(None)).manifest.map_or(Size { w: 4, h: 3 }, |manifest| manifest.size);
        let words = Worded { en: words(typed.en), de: typed.de.map(words) };
        let card = Card { version: typed.version, size, tags: typed.tags.unwrap_or_default(), credit, licence: LICENCE.into(), words };
        let files = std::iter::once(File { path: Card::FILE.into(), content: card.text() }).chain(offer.files.iter().cloned()).collect();
        Ok(Self { name: typed.name, card, files, project })
    }

    /// What names all of it.
    pub fn hash(&self) -> String {
        let project = self.project.iter().flat_map(|project| {
            let folder = project_path(&project.beside.ours.name);
            project.files.iter().map(move |file| (format!("{folder}/{}", file.path), &file.content))
        });
        let all: Vec<_> = self.files.iter().map(|file| (file.path.clone(), &file.content)).chain(project).collect();
        sha256(stringify(&json!(all)))
    }

    /// The same as a proposal keeps it, with the version of the text that its person said yes to.
    pub fn kept<'a>(&'a self, consent: &'a str) -> New<'a> {
        let project = self.project.as_ref().map(|project| StoredProject { about: project.about(), files: project.files.clone() });
        let Card { version, words, .. } = &self.card;
        New { of: Thing::Tile, name: &self.name, version: *version, title: &words.en.title, files: &self.files, project, hash: self.hash(), consent }
    }

    /// What is wrong with it by the rules of the gallery.
    pub fn problems(&self) -> Vec<Problem> {
        judge(&self.name, &self.files, self.project.as_ref().map(|project| (&*project.beside.ours.name, &*project.files)))
    }
}

/// What is wrong with an idea and with the project that it runs, by the rules that the product's gallery has now. A
/// project without files is one that the gallery has.
pub fn judge(name: &str, files: &[File], project: Option<(&str, &[File])>) -> Vec<Problem> {
    let bytes = |files: &[File]| files.iter().map(|file| (file.path.clone(), file.content.clone().into_bytes())).collect();
    let mut problems = match Idea::of_folder(name, &bytes(files), Some(LICENCE)) {
        Ok((_, idea)) => idea.without_project(|runs| project.is_some_and(|(name, _)| name == runs).then_some(true)).into_iter().collect(),
        Err(problems) => problems,
    };
    if let Some((name, files)) = project.filter(|(_, files)| !files.is_empty())
        && let Err(wrong) = Theirs::of_folder(name, &bytes(files))
    {
        let folder = project_path(name);
        problems.extend(wrong.into_iter().map(|problem| Problem { file: format!("{folder}/{}", if problem.file == "." { "" } else { &problem.file }), ..problem }));
    }
    problems
}

/// Where the gallery has a tile.
pub(crate) fn tile_path(name: &str) -> String {
    format!("tiles/{name}")
}

/// Where it has a project.
pub(crate) fn project_path(name: &str) -> String {
    format!("projects/{name}")
}

impl Beside {
    /// `offered` is the project as the tile was offered with it.
    pub fn new(ours: Project, offered: &Project, theirs: Option<Theirs>) -> Self {
        Self { ours, theirs, digest: offered.yes() }
    }

    fn kind(&self) -> Kind {
        match &self.theirs {
            None => Kind::New,
            Some(theirs) if is_same(theirs, &self.ours.packages.lock().sha256(), &self.ours.hosts) => Kind::There,
            Some(_) => Kind::Changed,
        }
    }

    /// The version that the gallery has, where this one replaces it, and the one that the tile needs there.
    fn versions(&self) -> (Option<u32>, u32) {
        let has = self.theirs.as_ref().map(|theirs| theirs.about.version);
        if self.kind() == Kind::There { (None, has.unwrap_or(1)) } else { (has, has.unwrap_or(0) + 1) }
    }

    /// What a page is told before anything is typed.
    pub fn shown(&self) -> ShownBeside {
        let purpose = |Theirs { about: About { purpose, .. }, .. }: &Theirs| TheirPurpose { en: purpose.en.clone(), de: purpose.de.clone() };
        ShownBeside { kind: self.kind(), name: self.ours.name.clone(), gallery: self.theirs.as_ref().map(purpose) }
    }

    /// The folder of the project, made of what its owner's workspace has.
    fn folder(self, typed: &Typed) -> Answer<ProjectFolder> {
        let mut files = Vec::new();
        if self.kind() != Kind::There {
            let Project { packages, hosts, .. } = &self.ours;
            let about = About { version: self.versions().1, package: packages.main().name.clone(), hosts: hosts.clone(), purpose: typed.purpose()? };
            files = [(Theirs::FILE, about.text()), (Theirs::LOCK, packages.lock().to_string())].map(|(path, content)| File { path: path.into(), content }).into();
        }
        Ok(ProjectFolder { beside: self, files })
    }
}

/// Whether what the gallery has is the project with this lock, by its hash, and these hosts.
pub fn is_same(theirs: &Theirs, lock: &str, hosts: &Hosts) -> bool {
    *theirs.packages.lock().sha256() == *lock && theirs.about.hosts == *hosts
}

impl ProjectFolder {
    pub fn shown(&self) -> ShownFolder<'_> {
        let (from, to) = self.beside.versions();
        let Project { name, packages, hosts, .. } = &self.beside.ours;
        let main = packages.main();
        ShownFolder { kind: self.beside.kind(), name, package: &main.name, version: &main.version, packages: packages.lock().packages().len(), hosts, from, to, files: &self.files }
    }

    /// What a proposal keeps of it besides its files.
    pub fn about(&self) -> AboutProject {
        let (kind, (from, to)) = (self.beside.kind(), self.beside.versions());
        let there = self.beside.theirs.as_ref().filter(|_| kind == Kind::There).map(|theirs| (theirs.packages.lock().sha256().to_string(), theirs.about.hosts.clone()));
        let (lock_sha256, hosts) = there.unwrap_or_default();
        AboutProject { kind, name: self.beside.ours.name.clone(), from, to, lock_sha256, hosts, digest: self.beside.digest.clone() }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use tilee_rules::Language;

    use super::*;

    fn lock(version: &str) -> String {
        format!("example-sync=={version} --hash=sha256:{}\n", "a".repeat(64))
    }

    fn theirs(version: u32, runs: &str) -> Theirs {
        let about = json!({ "version": version, "package": "example-sync", "hosts": ["api.example.org"], "purpose": { "en": "Fetches runs." } });
        Theirs::of_folder("sync", &[("project.json".into(), about.to_string().into()), ("lock.txt".into(), lock(runs).into())].into()).unwrap().1
    }

    fn typed(purpose: &Value) -> Typed {
        let words = json!({ "title": "Runs", "description": "How far" });
        serde_json::from_value(json!({ "consent": "6", "entryVersion": 1, "name": "runs", "version": 1, "en": words, "purpose": purpose })).unwrap()
    }

    fn ours() -> Project {
        theirs(1, "1.2.0").for_tile("sync".try_into().unwrap(), Language::En)
    }

    #[test]
    fn a_project_goes_along_unless_the_gallery_has_that_very_one() {
        let ours = ours();
        let beside = |theirs| Beside::new(ours.clone(), &ours, theirs);
        let made = |theirs| {
            let folder = beside(theirs).folder(&typed(&json!({ "en": " Counts runs. ", "de": " " }))).unwrap();
            (json!(folder.shown()), folder.about())
        };
        let (shown, kept) = made(None);
        let files = shown["files"].as_array().unwrap();
        let about =
            "{\n  \"version\": 1,\n  \"package\": \"example-sync\",\n  \"hosts\": [\n    \"api.example.org\"\n  ],\n  \"purpose\": {\n    \"en\": \"Counts runs.\"\n  }\n}\n";
        assert_eq!((&files[0], &files[1]), (&json!({ "path": "project.json", "content": about }), &json!({ "path": "lock.txt", "content": lock("1.2.0") })));
        assert_eq!((&shown["kind"], &shown["package"], &shown["version"], &shown["packages"]), (&json!("new"), &json!("example-sync"), &json!("1.2.0"), &json!(1)));
        assert_eq!((kept.kind, kept.from, kept.to, &*kept.lock_sha256, &kept.digest), (Kind::New, None, 1, "", &ours.yes()));

        let (shown, kept) = made(Some(theirs(4, "1.1.0")));
        assert_eq!((&shown["kind"], &shown["from"], &shown["to"], kept.to), (&json!("changed"), &json!(4), &json!(5), 5));
        assert!(shown["files"][0]["content"].as_str().unwrap().contains("\"version\": 5"));

        let (shown, kept) = made(Some(theirs(4, "1.2.0")));
        assert_eq!((&shown["kind"], &shown["from"], &shown["to"], &shown["files"]), (&json!("there"), &Value::Null, &json!(4), &json!([])));
        assert_eq!((kept.lock_sha256, kept.hosts), (sha256(lock("1.2.0")), ours.hosts.clone()));
        assert_eq!(json!(beside(Some(theirs(4, "1.2.0"))).shown()), json!({ "kind": "there", "name": "sync", "gallery": { "en": "Fetches runs.", "de": null } }));
    }

    #[test]
    fn what_a_project_is_for_is_said_when_it_goes_along() {
        let ours = ours();
        for (purpose, why) in [
            (json!({ "en": " ", "de": "Holt" }), "purpose_required: "),
            (json!({ "en": "x".repeat(301) }), "invalid_purpose: \"purpose\".en must be 1 to 300 characters"),
            (json!({ "en": "Fetches", "de": "Ho\u{202e}lt" }), "invalid_purpose: \"purpose\".de has a control character"),
        ] {
            let refusal = Beside::new(ours.clone(), &ours, None).folder(&typed(&purpose)).map(drop).unwrap_err().to_string();
            assert!(refusal.starts_with(why), "{refusal}");
        }
        // The gallery has its purpose already.
        assert!(Beside::new(ours.clone(), &ours, Some(theirs(1, "1.2.0"))).folder(&typed(&json!({}))).is_ok());
    }

    #[test]
    fn the_page_shows_what_a_person_says_yes_to_and_names_the_project_that_goes_to_everyone() {
        let cases: Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/gallery.json")).unwrap();
        assert_eq!(cases["proposal"], json!({ "version": CONSENT.0, "text": consent(None) }));
        let project = &cases["project"]["project"];
        let text = |name: &str| project[name].as_str().unwrap().to_owned();
        let ours = ours().shown();
        let project = ShownProject {
            name: text("name").as_str().try_into().unwrap(),
            main: text("package"),
            version: text("version"),
            packages: vec![ours.packages[0].clone(); project["packages"].as_array().unwrap().len()],
            hosts: serde_json::from_value(project["hosts"].clone()).unwrap(),
            ..ours
        };
        assert_eq!(consent(Some(&project)), format!("{} {}", CONSENT.1, cases["project"]["text"].as_str().unwrap()));
    }
}
