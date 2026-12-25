//! What the programs of a project are set to. Which settings there are, its package declares in its contract; what each is
//! set to, only the person says, on the page. An assistant may propose a value there, which waits for them.
//!
//! The workspace gets the values as a list of all projects', whole and with a version that rises: whenever one changes, and
//! at every connection. It keeps the list, so that programs start with it while the hub is away.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_channels::Notice;
use tilee_kit::{Account, Answer, Own, Refusal, Time, secrets};
use tilee_rules::Language;
use tilee_rules::projects::Name;
use tilee_rules::projects::contract::{FromAccount, Kind, Origin, Setting, SettingName, Settings};
use tilee_storage::Record;
use tilee_workspaces::Trigger;

use super::record::{Of, Packages, Project};

/// What is kept of one project's settings.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    project: Name,
    /// When the person saved them for the first time.
    saved_at: Option<Time>,
    values: BTreeMap<String, Set>,
    /// One of each setting waits at most.
    proposals: BTreeMap<String, Proposal>,
}

/// What a setting was set to.
#[derive(Clone, Serialize, Deserialize)]
struct Set {
    /// None: a new version of the package sent it back to its default.
    value: Option<String>,
    /// The setting as it was declared then.
    declared: Setting,
    #[serde(flatten)]
    change: Change,
}

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "ProjectSettingChange")]
struct Change {
    how: How,
    at: Time,
    /// The package and its version that sent it back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    package: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
enum How {
    #[serde(rename = "person")]
    Person,
    #[serde(rename = "proposal:builder")]
    BuilderProposed,
    #[serde(rename = "proposal:assistant")]
    AssistantProposed,
    #[serde(rename = "reset")]
    Reset,
}

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
struct Proposal {
    id: String,
    value: String,
    by: Proposer,
    /// The run under whose answer it stands.
    run: String,
    at: Time,
}

#[derive(Clone, Copy, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub(super) enum Proposer {
    Builder,
    Assistant,
}

impl Record for Kept {
    const KIND: &'static str = "project-settings";

    fn id(&self) -> &str {
        &self.project
    }
}

/// Of the list that the workspace gets. An account has it since the list was another one than the empty one.
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
struct Version {
    version: u64,
}

impl Record for Version {
    const KIND: &'static str = "project-settings-version";

    fn id(&self) -> &str {
        ""
    }
}

impl Kept {
    fn of(own: &Account<'_>, project: &Name) -> Answer<Self> {
        let empty = || Self { project: project.clone(), saved_at: None, values: BTreeMap::new(), proposals: BTreeMap::new() };
        Ok(own.get(project)?.unwrap_or_else(empty))
    }

    /// What it is set to, which is not what it is while it has its default.
    fn set(&self, setting: &Setting) -> Option<&str> {
        self.values.get(&*setting.name)?.value.as_deref()
    }

    /// Keeps it in the place of `before`. Whether the list for the workspace is another one now.
    fn keep(&self, own: &Own<'_>, before: &Self) -> Answer<bool> {
        own.put(self)?;
        Ok(self.list() != before.list())
    }

    fn list(&self) -> BTreeMap<&str, &str> {
        self.values.iter().filter_map(|(name, set)| Some((name.as_str(), set.value.as_deref()?))).collect()
    }
}

/// The settings that a project's package declares, unless there is none to set.
fn declared(own: &Account<'_>, name: &str) -> Answer<(Project, Settings)> {
    let project = own.get::<Project>(name)?.ok_or_else(|| Refusal::missing("not_found", "There is no such project."))?;
    let Of::Packages(packages) = &project.of else {
        return Err(Refusal::conflict("no_settings", "A repository has no settings here: only a project of packages has its contract read."));
    };
    let Some(contract) = &packages.contract else {
        return Err(Refusal::conflict("not_read", "The workspace reads this project's settings after it is installed; try again in a moment."));
    };
    let settings = contract.settings().ok().flatten().cloned();
    settings.map(|settings| (project, settings)).ok_or_else(|| Refusal::conflict("no_settings", "This project has no settings."))
}

/// Whether the values are few enough together, with those that `change` has in the place of what is kept.
fn fit_together(settings: &Settings, kept: &Kept, change: &BTreeMap<String, Option<String>>) -> Result<(), String> {
    settings.check_together(|setting| match change.get(&*setting.name) {
        Some(value) => value.as_deref(),
        None => kept.values.get(&*setting.name)?.value.as_deref(),
    })
}

/// Sets what the person typed, all or nothing. A value is a text, a number, a switch's true or false, a list of choices, or
/// null for the default. Whether the list for the workspace is another one now.
pub(super) fn save(own: &Own<'_>, project: &str, typed: Map<String, Value>) -> Answer<bool> {
    let (project, settings) = declared(own, project)?;
    let mut wrong = BTreeMap::new();
    let mut change = BTreeMap::new();
    for (name, value) in typed {
        let choices = value.as_array().and_then(|choices| choices.iter().map(Value::as_str).collect::<Option<Vec<_>>>());
        let value = choices.map_or(value.clone(), |choices| choices.join(",").into());
        let checked = match settings.get(&name) {
            None => Err("Is not a setting of this project.".to_owned()),
            Some(setting) if value.is_null() && !setting.is_the_accounts() => Ok(None),
            Some(setting) => setting.check(&value).map(Some).map_err(|why| sentence(&why)),
        };
        match checked {
            Ok(value) => _ = change.insert(name, value),
            Err(why) => _ = wrong.insert(name, why),
        }
    }
    let refuse = |message: String, fields: BTreeMap<String, String>| Err(Refusal::invalid("invalid_settings", message).with("fields", fields));
    if !wrong.is_empty() {
        return refuse("Nothing was saved: a value does not fit its setting.".to_owned(), wrong);
    }
    let before = Kept::of(own, &project.about.name)?;
    if let Err(why) = fit_together(&settings, &before, &change) {
        return refuse(format!("Nothing was saved: {why}."), wrong);
    }
    let mut now = before.clone();
    now.saved_at.get_or_insert(own.now());
    for (name, value) in change {
        // What the person set stands. What was proposed for it waits no longer.
        now.proposals.remove(&name);
        let (Some(value), Some(setting)) = (value, settings.get(&name)) else {
            now.values.remove(&name);
            continue;
        };
        let is_the_same = |set: &Set| set.value.as_ref() == Some(&value) && set.change.how == How::Person && set.declared == *setting;
        if !before.values.get(&name).is_some_and(is_the_same) {
            now.values.insert(name, Set { value: Some(value), declared: setting.clone(), change: Change { how: How::Person, at: own.now(), package: None } });
        }
    }
    now.keep(own, &before)
}

/// A reason of the rules as a sentence below a field.
fn sentence(why: &str) -> String {
    let mut chars = why.chars();
    let first = chars.next().map(|c| c.to_uppercase().to_string()).unwrap_or_default();
    format!("{first}{}{}", chars.as_str(), if why.ends_with(['.', '!', '?']) { "" } else { "." })
}

/// What was proposed.
pub(super) struct Proposed {
    pub id: String,
    pub value: String,
    /// Another value waited for the setting.
    pub replaced: bool,
}

/// Proposes a value to the person, in the place of the one that waits for this setting. `may` is asked last, and refuses
/// one too many. The refusals are for the assistant to read, which knows a command and not a page.
pub(super) fn propose(own: &Own<'_>, project: &str, name: &str, value: &str, by: Proposer, run: &str, may: impl FnOnce() -> Answer<()>) -> Answer<Proposed> {
    let (project, settings) = declared(own, project).map_err(|refusal| match refusal.code() {
        "not_found" => Refusal::missing("not_found", format!("There is no project {project:.40}: bin/board project list names them.")),
        "not_read" => Refusal::conflict(
            "not_read",
            format!("The workspace has not read the contract of {project} yet: propose again once bin/board project settings {project} lists its settings."),
        ),
        "no_settings" => Refusal::conflict("no_settings", format!("{project} has no settings to propose a value for (bin/board project settings {project} says why).")),
        _ => refusal,
    })?;
    let project = &project.about.name;
    let Some(setting) = settings.get(name) else {
        let message = format!("{project} declares no setting {name}: bin/board project settings {project} lists them.");
        return Err(Refusal::missing("unknown_setting", message));
    };
    if setting.needs_consent() {
        let message = format!(
            "{name} lets {project} fetch and keep health data: only the person turns it on, themselves, in Settings, Projects. Never propose it; if they ask, tell them where it is."
        );
        return Err(Refusal::forbidden("consent_setting", message));
    }
    if setting.is_the_accounts() {
        let (what, place) = if setting.kind == Kind::TimeZone { ("time zone", "Settings, Time zone") } else { ("language", "Settings, Language") };
        let message = format!("{name} is always the account's {what}, never set for the project: the person changes it in {place}, for everything at once. Tell them so.");
        return Err(Refusal::conflict("account_setting", message));
    }
    let invalid = |message: String| Refusal::invalid("invalid_value", message);
    let value = setting.check(&value.into()).map_err(|why| invalid(format!("{name}: {} Nothing was proposed.", sentence(&why))))?;
    let mut kept = Kept::of(own, project)?;
    let now = kept.set(setting).or(setting.default.as_deref()).unwrap_or_default();
    if value == now {
        let now = if now.is_empty() { "not set".to_owned() } else { format!("\"{now}\"") };
        return Err(Refusal::conflict("same_value", format!("{name} is {now} already: nothing to propose.")));
    }
    let change = BTreeMap::from([(name.to_owned(), Some(value.clone()))]);
    fit_together(&settings, &kept, &change).map_err(|why| invalid(format!("Nothing was proposed: {why}.")))?;
    may()?;
    let id = secrets::random_id();
    let replaced = kept.proposals.insert(name.to_owned(), Proposal { id: id.clone(), value: value.clone(), by, run: run.to_owned(), at: own.now() });
    own.put(&kept)?;
    Ok(Proposed { id, value, replaced: replaced.is_some() })
}

fn gone() -> Refusal {
    Refusal::missing("proposal_gone", "This suggestion waits no longer: it was set, put away or replaced.")
}

/// Sets what was proposed, as the person's own act. They saw this one value, so it does not count as saving the settings.
/// Whether the list for the workspace is another one now.
pub(super) fn accept(own: &Own<'_>, project: &str, id: &str) -> Answer<bool> {
    let (before, name) = proposal(own, project, id)?;
    let (_, settings) = declared(own, project)?;
    let mut now = before.clone();
    let (Some(proposal), Some(setting)) = (now.proposals.remove(&name), settings.get(&name)) else { return Err(gone()) };
    // It fits, or it would have gone when the package changed.
    let change = BTreeMap::from([(name, Some(proposal.value))]);
    fit_together(&settings, &before, &change).map_err(|why| Refusal::invalid("invalid_settings", format!("Nothing was set: {why}.")))?;
    let how = match proposal.by {
        Proposer::Builder => How::BuilderProposed,
        Proposer::Assistant => How::AssistantProposed,
    };
    for (name, value) in change {
        now.values.insert(name, Set { value, declared: setting.clone(), change: Change { how, at: own.now(), package: None } });
    }
    now.keep(own, &before)
}

/// Puts away what was proposed.
pub(super) fn put_away(own: &Own<'_>, project: &str, id: &str) -> Answer<()> {
    let (mut kept, name) = proposal(own, project, id)?;
    kept.proposals.remove(&name);
    Ok(own.put(&kept)?)
}

/// The values that wait for a yes, as entries of the list behind the bell, each with when it was proposed.
pub(super) fn proposals(own: &Account<'_>, project: &Project) -> Answer<Vec<(Time, Notice)>> {
    let notice = |ShownProposal { proposal: Proposal { id, by, at, .. }, project, project_title, setting, .. }: ShownProposal| {
        let of_project =
            json!({ "kind": "setting-proposal", "proposal": id, "project": project, "projectTitle": project_title, "setting": setting.name, "label": setting.label, "by": by });
        (at, Notice::waiting(format!("setting-proposal:{id}"), &of_project).at(at))
    };
    Ok(Shown::of(own, project, Theirs::unasked())?.proposals.into_iter().map(notice).collect())
}

/// The settings that a proposal waits in, and the one it is for.
fn proposal(own: &Account<'_>, project: &str, id: &str) -> Answer<(Kept, String)> {
    let kept: Kept = own.get(project)?.ok_or_else(gone)?;
    let name = kept.proposals.iter().find(|(_, proposal)| proposal.id == id).map(|(name, _)| name.clone());
    Ok((kept, name.ok_or_else(gone)?))
}

/// Has the values follow what the workspace read of the package. A setting that is still declared keeps its value while
/// this fits, and goes back to its default otherwise. A switch that lets a package have data of the person's health is off
/// again when its words are others, because they agreed to those. A contract that says nothing that counts changes nothing
/// of what they set. Whether the list for the workspace is another one now.
pub(super) fn follow(own: &Own<'_>, project: &Project) -> Answer<bool> {
    let Of::Packages(packages) = &project.of else { return Ok(false) };
    let Some(Ok(settings)) = packages.contract.as_ref().map(|contract| contract.settings()) else { return Ok(false) };
    let Some(before) = own.get::<Kept>(&project.about.name)? else { return Ok(false) };
    let setting = |name: &str| settings?.get(name).filter(|setting| !setting.is_the_accounts());
    let fits = |setting: &Setting, value: &str| setting.check(&value.into()).ok();
    let mut now = before.clone();
    now.values.retain(|name, set| {
        let Some(setting) = setting(name) else { return false };
        if let Some(value) = &set.value {
            let stays = !setting.needs_consent() || set.declared == *setting;
            set.value = fits(setting, value).filter(|_| stays);
            if set.value.is_none() {
                set.change = Change { how: How::Reset, at: own.now(), package: Some(package(packages)) };
            }
        }
        set.declared = setting.clone();
        true
    });
    now.proposals.retain(|name, proposal| {
        let fitting = setting(name).filter(|setting| !setting.needs_consent()).and_then(|setting| fits(setting, &proposal.value));
        fitting.map(|value| proposal.value = value).is_some()
    });
    now.keep(own, &before)
}

/// Forgets the settings of a project that is gone. Whether the list for the workspace is another one now.
pub(super) fn forget(own: &Own<'_>, project: &Name) -> Answer<bool> {
    let kept = Kept::of(own, project)?;
    own.delete::<Kept>(project)?;
    Ok(!kept.list().is_empty())
}

/// How many settings of all projects are set to something.
pub(super) fn count(own: &Account<'_>) -> Answer<usize> {
    Ok(own.all::<Kept>()?.iter().map(|kept| kept.list().len()).sum())
}

/// The list for the workspace is another one than the last that it was told.
pub(super) fn are_others(own: &Own<'_>) -> Answer<()> {
    let Version { version } = own.get("")?.unwrap_or_default();
    Ok(own.put(&Version { version: version + 1 })?)
}

/// What the workspace is told of all values. None: the account never had any, and has no project that could.
pub(super) fn list(own: &Account<'_>) -> Answer<Option<Trigger>> {
    #[derive(Serialize)]
    struct Values<'a> {
        name: &'a Name,
        values: BTreeMap<&'a str, &'a str>,
    }
    let version = own.get::<Version>("")?;
    if version.is_none() && !own.all::<Project>()?.iter().any(|project| matches!(project.of, Of::Packages(_))) {
        return Ok(None);
    }
    let mut kept: Vec<Kept> = own.all()?;
    kept.sort_by(|a, b| a.project.cmp(&b.project));
    let values: Vec<_> = kept.iter().map(|kept| Values { name: &kept.project, values: kept.list() }).filter(|project| !project.values.is_empty()).collect();
    let trigger = Trigger::new("project-settings").with("version", version.unwrap_or_default().version);
    Ok(Some(trigger.with("projects", values)))
}

/// The main package and its version.
fn package(Packages { packages, .. }: &Packages) -> String {
    let main = packages.main();
    format!("{} {}", main.name, main.version)
}

/// What a project always has from its person's account.
#[derive(Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(inline)]
pub(super) struct Theirs {
    pub time_zone: String,
    pub language: Language,
}

impl Theirs {
    /// For whoever asks nothing that depends on the account: what it gives a project is never missing.
    pub(crate) fn unasked() -> Self {
        Self { time_zone: String::new(), language: Language::default() }
    }
}

/// A project's settings as the page shows them.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProjectSettings")]
pub(super) struct Shown {
    project: Name,
    state: State,
    /// Why none count, though the package has a contract.
    problem: Option<String>,
    package: Option<String>,
    settings: Vec<ShownSetting>,
    /// Those that need a value and have none, so that the programs do not start.
    missing: Vec<SettingName>,
    proposals: Vec<ShownProposal>,
    saved_at: Option<Time>,
    account: Theirs,
}

#[derive(Clone, Copy, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "ProjectSettingsState")]
enum State {
    Declared,
    /// The package declares none.
    None,
    /// What it declares breaks the rules.
    Refused,
    /// The workspace did not read it yet, after the project was added or changed.
    NotRead,
    /// Of a repository none is read.
    Repository,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ProjectSetting")]
struct ShownSetting {
    #[serde(flatten)]
    setting: Setting,
    required: bool,
    /// What the programs get; empty when that is nothing.
    value: String,
    from: Option<Origin>,
    change: Option<Change>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProjectSettingProposal")]
struct ShownProposal {
    #[serde(flatten)]
    proposal: Proposal,
    project: Name,
    /// How a person reads the project.
    project_title: String,
    setting: Setting,
    /// What the programs get for it now.
    current: String,
}

/// Of a project's settings what the list of all projects says.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProjectSettingsSummary")]
pub(super) struct Summary {
    state: State,
    count: usize,
    missing: Vec<SettingName>,
    saved_at: Option<Time>,
    proposals: Vec<ShownProposal>,
}

impl From<Shown> for Summary {
    fn from(Shown { state, settings, missing, saved_at, proposals, .. }: Shown) -> Self {
        Self { state, count: settings.len(), missing, saved_at, proposals }
    }
}

impl Summary {
    /// Whether nothing of them is left to do for somebody who sets up a tile of the project.
    pub fn is_done(&self) -> bool {
        match self.state {
            State::NotRead => false,
            State::Declared if self.count > 0 => self.missing.is_empty() && self.saved_at.is_some(),
            _ => true,
        }
    }
}

impl Shown {
    pub fn of(own: &Account<'_>, project: &Project, account: Theirs) -> Answer<Self> {
        let name = &project.about.name;
        let kept = Kept::of(own, name)?;
        let packages = if let Of::Packages(packages) = &project.of { Some(packages) } else { None };
        let none = Settings::default();
        let (state, problem, declared) = match packages.map(|packages| packages.contract.as_ref().map(|contract| contract.settings())) {
            None => (State::Repository, None, &none),
            Some(None) => (State::NotRead, None, &none),
            Some(Some(Err(why))) => (State::Refused, Some(why.to_owned()), &none),
            Some(Some(Ok(None))) => (State::None, None, &none),
            Some(Some(Ok(Some(settings)))) => (State::Declared, None, settings),
        };
        let mut shown = Self {
            project: name.clone(),
            state,
            problem,
            package: packages.map(|packages| package(packages)),
            settings: Vec::new(),
            missing: Vec::new(),
            proposals: Vec::new(),
            saved_at: kept.saved_at,
            account,
        };
        let title = packages.map_or_else(|| name.to_string(), |packages| packages.packages.main().name.to_string());
        for setting in &declared.all {
            let given = setting.given(kept.set(setting), FromAccount { time_zone: &shown.account.time_zone, language: shown.account.language });
            let from = match given.from {
                Origin::Missing => None,
                Origin::Unfit => Some(Origin::Default),
                from => Some(from),
            };
            if from.is_none() {
                shown.missing.push(setting.name.clone());
            }
            if let Some(proposal) = kept.proposals.get(&*setting.name) {
                let (proposal, project, setting) = (proposal.clone(), name.clone(), setting.clone());
                shown.proposals.push(ShownProposal { proposal, project, project_title: title.clone(), setting, current: given.value.clone() });
            }
            let change = kept.values.get(&*setting.name).filter(|_| !setting.is_the_accounts()).map(|set| set.change.clone());
            shown.settings.push(ShownSetting { setting: setting.clone(), required: setting.is_required(), value: given.value, from, change });
        }
        Ok(shown)
    }
}
