//! A look on its way to the product's gallery: the one file that it gets there, `looks/<name>.json`, which the hub writes
//! from the values of the look, the words that its person wrote for it here and the name that they chose to be credited by.
//!
//! The commit and the pull request say its values, which the hub read itself, and nothing that anybody typed.

use std::sync::Arc;

use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_check::Problem;
use tilee_check::gallery::{After, Card, LICENCE, Look, Words};
use tilee_kit::{Answer, Caller, Refusal};
use tilee_net::{Change, Main, RepositoryFailure};
use tilee_rules::hash::sha256;
use tilee_rules::json::stringify;
use tilee_rules::names::TileName;
use tilee_rules::taken::File;
use tilee_rules::text::trim;
use tilee_rules::theme::{Moved, OwnLook};

use super::Proposals;
use super::change::{NotSent, branch, replaces};
use super::stored::{Files, New, Proposal, Thing, Told};
use crate::followed::{Kept, Kind};
use crate::ids::GalleryId;

/// Which text a person says yes to when they propose a look, and the text.
const CONSENT: (&str, &str) = (
    "1",
    "I give this look, the title and the description I wrote for it and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. Anyone may copy, \
     change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a maintainer decides, and my \
     handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions \
     of the gallery.",
);

/// What a person says yes to when they give a look to everyone.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "LookProposalRequest")]
pub struct GivesLook {
    /// The version of the text that they said yes to.
    consent: String,
    /// The version of what they share here that they saw.
    version: u32,
    credit: Option<String>,
}

/// A look that somebody shares here, as everybody here is shown it.
pub struct SharedLook {
    pub id: String,
    /// What it is called on their board.
    pub name: TileName,
    pub look: Arc<Look>,
}

/// What an administrator looks at before a look goes to the gallery.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ProposedLook")]
pub struct Drawn {
    look: OwnLook,
    en: Words,
    de: Option<Words>,
    credit: Option<String>,
    after: Option<After>,
    /// The colours that are shown otherwise than they were chosen, because nobody could read them.
    moved: Vec<Moved>,
    contrast: Contrast,
}

/// The lowest contrast of any text of a look.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Contrast {
    light: f64,
    dark: f64,
}

/// What sending a look changes in the gallery: its file.
pub struct ChangedLook<'a> {
    proposal: &'a Proposal,
    file: &'a File,
    look: Look,
    /// The version that the gallery has of it.
    pub replaces: Option<u32>,
}

impl Proposals {
    /// Keeps a look that this person shares here for the administrators.
    pub(crate) async fn propose_look(&self, caller: &Caller, shared: SharedLook, gives: GivesLook) -> Answer<Told> {
        if gives.consent != CONSENT.0 {
            let current = json!({ "version": CONSENT.0, "text": CONSENT.1 });
            return Err(Refusal::conflict("consent_outdated", "the consent text has changed; show the current one").beside("consent", current));
        }
        let SharedLook { id, name: on_board, look: shared } = shared;
        if gives.version != shared.version {
            return Err(Refusal::conflict("changed", format!("the look is at version {} now; look at it again before it is shared", shared.version)));
        }
        let credit = gives.credit.as_deref().map(trim).filter(|credit| !credit.is_empty());
        let credit = credit.map(Card::credit).transpose().map_err(|why| Refusal::invalid("invalid_credit", why))?.map(str::to_owned);
        let entry = id.clone();
        let keep = self.keep(caller, (id, shared.version), move |everyone, stored, of| {
            let (product, kept) = (GalleryId::product(), Kept::of(everyone));
            let called = name(&shared.words.en.title).unwrap_or(on_board);
            let (name, version) = stored.next_look(&entry, called.choices(), |name| kept.has(Kind::Look, &product, name))?;
            let Look { after, words, own, .. } = &*shared;
            let look = Look::new(&name, version, credit.as_deref(), after.clone(), words.clone(), own.values()).map_err(|problems| {
                let why = "the look would not pass the gallery's check as it is; its texts are changed and it is shared here again";
                Refusal::new(StatusCode::UNPROCESSABLE_ENTITY, "not_shareable", why).beside("problems", problems)
            })?;
            let file = File { path: format!("{name}.json"), content: look.text() };
            let hash = sha256(&file.content);
            let new = New { of: Thing::Look, name: &name, version, title: &look.words.en.title, files: &[file], project: None, hash, consent: CONSENT.0 };
            stored.propose(of, &new, None)
        });
        Ok(keep.await?.told)
    }

    /// Takes back what waits of a look.
    pub(crate) async fn withdraw_look(&self, caller: &Caller, id: String) -> Answer<()> {
        self.withdraw(Thing::Look, id, &caller.account).await
    }
}

/// What a look of this title may be called: by its words that a name can have, as many as fit.
fn name(title: &str) -> Option<TileName> {
    let title = title.to_lowercase().replace(['\'', '’'], "");
    let words = title.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty() && word.is_ascii());
    let name = words.fold(String::new(), |name, word| match name.len() {
        0 if word.len() <= TileName::MAX => word.to_owned(),
        1.. if name.len() + 1 + word.len() <= TileName::MAX => format!("{name}-{word}"),
        _ => name,
    });
    TileName::try_from(name).ok()
}

/// The look of a proposal, by the rules that the product's gallery has now, or what is wrong with it.
fn read(files: &[File]) -> Result<Look, Vec<Problem>> {
    let File { path, content } = files.first().ok_or_else(Vec::new)?;
    Look::of_file(path, content.as_bytes(), Some(LICENCE))
}

pub fn judge(files: &[File]) -> Vec<Problem> {
    read(files).err().unwrap_or_default()
}

impl Drawn {
    /// None once its files are gone, or when it is none by the rules of now.
    pub fn of(files: &[File]) -> Option<Self> {
        let Look { credit, after, words, own, .. } = read(files).ok()?;
        let (light, dark) = own.values().contrast();
        Some(Self { en: words.en, de: words.de, credit, after, moved: own.moved(), contrast: Contrast { light, dark }, look: own })
    }
}

impl<'a> ChangedLook<'a> {
    pub async fn of(proposal: &'a Proposal, files: &'a Files, main: &Main<'_>) -> Result<Self, NotSent> {
        let invalid = |mut problems: Vec<Problem>| {
            problems
                .pop()
                .map_or_else(|| NotSent::Failed(RepositoryFailure { code: "invalid", status: None, detail: String::new() }), |problem| NotSent::Refused(Box::new(problem)))
        };
        let look = read(&files.files).map_err(invalid)?;
        let replaces = replaces(main, &Look::address(&look.name), look.version).await?;
        Ok(Self { proposal, file: &files.files[0], look, replaces })
    }

    /// Proposes it to the gallery's maintainers, and gives the number of the pull request. `host` is where this hub is.
    pub async fn propose(&self, main: &Main<'_>, host: &str) -> Result<u32, RepositoryFailure> {
        let files = vec![(Look::address(&self.look.name), &*self.file.content)];
        main.propose(&Change { branch: &branch(self.proposal), message: &self.message(host), text: &self.text(host), folders: Vec::new(), files }).await
    }

    fn message(&self, host: &str) -> String {
        let Proposal { handle, consent, hash, .. } = self.proposal;
        format!(
            "{}: version {}\n\nProposed by {handle} on {host}.\nLicence: {LICENCE}. Consent: version {consent}.\nFile: sha256 {hash}\n",
            Look::address(&self.look.name),
            self.look.version
        )
    }

    fn text(&self, host: &str) -> String {
        let Proposal { handle, consent, hash, .. } = self.proposal;
        let (path, version) = (Look::address(&self.look.name), self.look.version);
        let replacing = self.replaces.map(|version| format!(", replacing version {version}")).unwrap_or_default();
        let values = self.look.own.values();
        let (light, dark) = values.contrast();
        let mut lines = vec![
            "A look proposed through a Tilee hub, sent by its administrator.".to_owned(),
            String::new(),
            format!("- Look: `{path}`, version {version}{replacing}"),
            format!("- Licence: {LICENCE}"),
            format!("- Consent: version {consent} of the hub's consent text"),
            format!("- File: SHA-256 `{hash}`"),
            format!("- Proposed by `{handle}` on `{host}`"),
        ];
        if self.look.after.is_some() {
            lines.push("- It was made from another look, which its file names under `after`".into());
        }
        lines.push(String::new());
        lines.extend(table(&values.fields().into()));
        lines.push(String::new());
        lines.push(format!("The lowest contrast of any text is {light:.2} in light and {dark:.2} in dark."));
        let moved = self.look.own.moved();
        if !moved.is_empty() {
            let moved: Vec<_> = moved.iter().map(|Moved { field, from, to }| format!("`{field}` is `{from}` and shown as `{to}`")).collect();
            lines.push(format!("So that everything reads, some colours are shown in another shade: {}.", moved.join(", ")));
        }
        lines.extend([
            String::new(),
            format!("The card's texts and the name to be credited by are in `{path}`. In a copy of Tilee's own repository, `LOOKS=<that file> pnpm looks` draws a board in it."),
            String::new(),
        ]);
        lines.join("\n")
    }
}

/// The values of a look, for a maintainer to see: each colour is code, beside which GitHub shows it.
fn table(values: &Value) -> Vec<String> {
    let cell = |value: &Value| value.as_str().map_or_else(|| stringify(value), str::to_owned);
    let mut lines = vec!["| | Light | Dark |".to_owned(), "| --- | --- | --- |".to_owned()];
    let row = |name: &str, light: &Value, dark: &Value| format!("| {name} | `{}` | `{}` |", cell(light), cell(dark));
    for (field, light) in values["light"].as_object().into_iter().flatten() {
        lines.push(row(field, light, &values["dark"][field]));
    }
    if let Some(accent) = values.get("accent") {
        lines.push(row("accent", &accent["light"], &accent["dark"]));
    }
    lines.push(String::new());
    let others = ["base", "font", "radius", "shadow"].into_iter().filter_map(|field| Some(format!("{field} `{}`", cell(values.get(field)?))));
    lines.push(format!("Besides its colours: {}.", others.collect::<Vec<_>>().join(", ")));
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_look_is_called_by_its_title() {
        for (title, called) in [
            ("Harbour", "harbour"),
            (" Grandma's  cookbook, 1950! ", "grandmas-cookbook-1950"),
            ("Öl & Wasser", "wasser"),
            ("one two three four five six seven eight nine", "one-two-three-four-five-six-seven-eight"),
        ] {
            assert_eq!(name(title).as_deref(), Some(called));
        }
        for title in ["夜", "!", &"a".repeat(60)] {
            assert_eq!(name(title), None);
        }
    }

    #[test]
    fn the_page_shows_what_a_person_says_yes_to() {
        let cases: Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/gallery.json")).unwrap();
        assert_eq!(cases["lookProposal"], json!({ "version": CONSENT.0, "text": CONSENT.1 }));
    }
}
