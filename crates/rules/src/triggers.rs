//! What the hub asks of a workspace's runner, or of a connector's: each kind of trigger by its name, and what it carries.
//!
//! Both sides are built from this one description, but a workspace may run a version that is older or newer than the hub's.
//! So a form that was released stays as it is: what is new in it may be missing, and what a runner does not know of it, it
//! passes over.
//!
//! Some of it is a secret, or somebody's words. What has any of that says nothing of itself to a log.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use tilee_clock::Time;

use crate::Language;
use crate::addresses::MailServer;
use crate::agents::{Agent, RunToken, ServedModel, StaySignedIn, TableRight};
use crate::checked::{Not, checked_text, words};
use crate::hash::Sha256;
use crate::internet::{Level, Site};
use crate::json::said;
use crate::manifest::Agreed;
use crate::names::{KeptFile, SourceVersion, TileName};
use crate::notes::{Change, EntryId};
use crate::projects::agreed::{Project, Repository, with_hash};
use crate::projects::contract::SettingName;
use crate::projects::{self, Commit, Hosts, Packages};
use crate::run_paths::RunKind;
use crate::sealed::Sealed;
use crate::secrets::SecretName;
use crate::taken::File;

/// What a trigger of one kind carries.
pub trait Carried: Serialize + DeserializeOwned {
    /// What the kind is called.
    const KIND: &'static str;
}

checked_text! {
    /// An id that the hub gave to something: a trigger, a run, a job. It can stand in a path as it is.
    Id, check_id, Not
}

fn check_id(text: &str) -> Result<(), Not> {
    let is_id = (1..=128).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte)) && !text.bytes().all(|byte| byte == b'.');
    if is_id { Ok(()) } else { Err(Not("an id of the hub's")) }
}

impl Id {
    /// One that the hub made, which makes no others. Whoever reads it looks again.
    pub fn made(id: impl Into<String>) -> Self {
        let id = id.into();
        debug_assert!(check_id(&id).is_ok(), "{id:?}");
        Self(id)
    }
}

/// Defines the form of each kind, by its name.
macro_rules! kinds {
    ($($(#[$about:meta])* $kind:literal $name:ident { $($(#[$which:meta])* $part:ident: $type:ty),* $(,)? })+) => {$(
        $(#[$about])*
        #[derive(Clone, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $name {
            $($(#[$which])* pub $part: $type),*
        }

        impl Carried for $name {
            const KIND: &'static str = $kind;
        }
    )+};
}

// Runs of agents, and the agents themselves.
kinds! {
    /// Has an agent do one run.
    "agent-run" AgentRun {
        run: Id,
        agent: Agent,
        /// What the person wrote, or the routine says. It may be empty when there are files.
        #[serde(default)]
        prompt: String,
        /// The hub's name of what the run goes on with. The builder and the assistant each have one of their own in it.
        conversation: Id,
        /// The conversation begins anew with it.
        #[serde(default)]
        new_conversation: bool,
        #[serde(flatten, with = "mode")]
        kind: RunKind,
        /// What the person chose. Without, it is the CLI's own.
        #[serde(deserialize_with = "said")]
        model: Option<String>,
        #[serde(deserialize_with = "said")]
        effort: Option<String>,
        /// What its commands show to the hub.
        run_token: RunToken,
        #[serde(flatten)]
        internet: Internet,
        /// It goes to the CLI as it is: a command of the CLI's own, for one.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        raw: bool,
        /// Where apps get at this board.
        #[serde(skip_serializing_if = "Option::is_none")]
        own_mcp: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<Upload>>,
        /// In which the person wants to be answered, if they ever chose one.
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "known")]
        language: Option<Language>,
        /// Every run of the assistant has them, and none of the builder's.
        #[serde(skip_serializing_if = "Option::is_none")]
        notes: Option<RunNotes>,
        #[serde(skip_serializing_if = "Option::is_none")]
        routine: Option<Routine>,
        /// The model that the server's own AI works with. No other agent has one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        served_model: Option<ServedModel>,
    }

    /// Ends a run.
    "run-cancel" RunCancel { run: Id }

    /// Tries whether an agent can get at the login of its own CLI.
    "agent-check" AgentCheck {
        check: Id,
        agent: Agent,
        run_tokens: RunTokens,
        #[serde(flatten)]
        internet: Internet,
        /// An address by which the hub sees whether somebody opens a page, if it can be reached from everywhere.
        #[serde(skip_serializing_if = "Option::is_none")]
        probe: Option<String>,
        /// One that leads on to an address on another site.
        #[serde(skip_serializing_if = "Option::is_none")]
        probe_redirect: Option<String>,
    }

    /// Begins to sign an agent in, which its person is led through step by step.
    "login-start" LoginStart {
        login: Id,
        /// A newer hub may know one that is unknown to the runner, which says so at the page.
        agent: String,
    }

    /// What the person pastes for it.
    "login-code" LoginCode {
        login: Id,
        #[serde(flatten)]
        code: Sealed,
    }

    "login-cancel" LoginCancel { login: Id }

    "logout" Logout { agent: Agent }

    /// Has an agent's program fetched from its vendor and put in the workspace, where the image leaves that to the person. How
    /// far it is stands in what the runner says of its agents.
    "program-install" ProgramInstall { agent: Agent }

    /// Takes the program out of the workspace again, after it was signed out.
    "program-remove" ProgramRemove { agent: Agent }

    /// The person changed for how long an agent stays signed in. The runner asks for all of it anew.
    "access-set" AccessSet {
        agent: Agent,
        stay_signed_in: StaySignedIn,
        signed_in_until: Option<Time>,
    }

    /// Nothing of the agent begins until then, or until it is resumed.
    "pause" Pause { agent: Agent, until: Option<Time> }

    "resume" Resume { agent: Agent }
}

/// How much of the internet an agent's own tools have.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Internet {
    /// Nothing for the builder, whose tools have all of it. A level that only a newer hub knows is none.
    #[serde(default, rename = "internet", skip_serializing_if = "Option::is_none", deserialize_with = "known")]
    pub level: Option<Level>,
    /// Those of [`Level::Sites`].
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "known_sites")]
    pub sites: Option<Vec<Site>>,
}

/// A text that only a newer hub knows is as if it were not there.
fn known<'de, D: Deserializer<'de>, T: std::str::FromStr>(from: D) -> Result<Option<T>, D::Error> {
    Ok(Option::<String>::deserialize(from)?.and_then(|text| text.parse().ok()))
}

fn known_sites<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Vec<Site>>, D::Error> {
    let texts = Option::<Vec<String>>::deserialize(from)?;
    Ok(texts.map(|texts| texts.into_iter().filter_map(|site| site.try_into().ok()).collect()))
}

/// What a run is for, as the two words `mode` and `origin`.
mod mode {
    use serde::{Deserialize, Deserializer, Serialize, Serializer, de};

    use super::RunKind;

    #[derive(Serialize, Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum Mode {
        Assistant,
        Builder,
    }

    #[derive(Default, Serialize, Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum Origin {
        #[default]
        Chat,
        Routine,
    }

    #[derive(Serialize, Deserialize)]
    struct Words {
        mode: Mode,
        #[serde(default)]
        origin: Origin,
    }

    pub fn serialize<S: Serializer>(kind: &RunKind, to: S) -> Result<S::Ok, S::Error> {
        let (mode, origin) = match kind {
            RunKind::Builder => (Mode::Builder, Origin::Chat),
            RunKind::Assistant => (Mode::Assistant, Origin::Chat),
            RunKind::Routine => (Mode::Assistant, Origin::Routine),
        };
        Words { mode, origin }.serialize(to)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(from: D) -> Result<RunKind, D::Error> {
        match Words::deserialize(from)? {
            Words { mode: Mode::Assistant, origin: Origin::Chat } => Ok(RunKind::Assistant),
            Words { mode: Mode::Assistant, origin: Origin::Routine } => Ok(RunKind::Routine),
            Words { mode: Mode::Builder, origin: Origin::Chat } => Ok(RunKind::Builder),
            Words { mode: Mode::Builder, origin: Origin::Routine } => Err(de::Error::custom("a routine runs as the assistant")),
        }
    }
}

/// A file that waits at the hub until the workspace has it.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Upload {
    pub id: Id,
    pub name: String,
    pub size: u64,
    /// As the person's browser named it.
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// The notes of one run.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RunNotes {
    /// The set of its own chat: a tile's or folder's, or the board's.
    #[serde(deserialize_with = "said")]
    pub own: Option<TileName>,
    /// Those it may use besides.
    pub read: Read,
    /// Those that are made when they are missing, for the board's chat to pass something on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub make: Option<Vec<TileName>>,
    /// It is to look through them and to change none.
    #[serde(default, rename = "look", skip_serializing_if = "std::ops::Not::not")]
    pub only_looks: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Read {
    All(All),
    Of(Vec<TileName>),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum All {
    All,
}

impl RunNotes {
    /// Those of a run in the board's own chat, which may use all of them.
    pub const BOARD: Self = Self { own: None, read: Read::All(All::All), make: None, only_looks: false };
}

/// The routine that a run is of. No runner needs it.
#[derive(Clone, Serialize, Deserialize)]
pub struct Routine {
    pub id: String,
    pub title: String,
    pub quiet: bool,
}

/// What the commands of a check's runs show to the hub.
#[derive(Clone, Serialize, Deserialize)]
pub struct RunTokens {
    pub builder: RunToken,
    pub assistant: RunToken,
}

// Scripts of tiles, and what they use.
kinds! {
    /// Runs a tile's script for its contents.
    "refresh" Refresh {
        widget: TileName,
        /// What was sent to the tile's push address, as JSON, for the script to take. Only for a runner that said it can
        /// ([`Receive`](crate::abilities::Ability::Receive)).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sent: Option<String>,
    }

    /// Begins to connect a tile to its service, which its person is led through step by step.
    "connect-start" ConnectStart { connect: Id, widget: TileName }

    /// What the person pastes for it.
    "connect-code" ConnectCode {
        connect: Id,
        #[serde(flatten)]
        code: Sealed,
    }

    "connect-cancel" ConnectCancel { connect: Id }

    /// Runs a job of a tile.
    "job-start" JobStart {
        widget: TileName,
        job: String,
        /// Of what the page showed of it. It is run while it is still that.
        digest: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        input: Option<String>,
    }

    /// Ends the job that has the id of this trigger.
    "job-stop" JobStop {}

    /// Runs one action of a tile, which its person agreed to.
    "action-run" ActionRun {
        widget: TileName,
        action: String,
        /// The values that the action takes, or null in their place.
        input: Map<String, Value>,
        /// What the person agreed to. It is run while it asks for no more than that.
        agreed: Agreed,
        /// How long it may take, in milliseconds, with its wait for a place.
        ms: u32,
    }

    /// Has a tile read a file that its person handed to it.
    "intake" Intake {
        widget: TileName,
        name: String,
        /// The hub has it, or it is in the file space already.
        #[serde(skip_serializing_if = "Option::is_none")]
        upload: Option<Upload>,
        #[serde(skip_serializing_if = "Option::is_none")]
        file: Option<String>,
    }

    /// Keeps a value that the page encrypted.
    "secret-set" SecretSet {
        name: SecretName,
        #[serde(flatten)]
        value: Sealed,
    }

    "secret-delete" SecretDelete { name: SecretName }

    /// The user name and the password of a mailbox.
    "mail-set" MailSet {
        server: MailServer,
        #[serde(flatten)]
        sign_in: Sealed,
    }

    "mail-delete" MailDelete {}

    /// Tries the mailbox that is connected.
    "mail-test" MailTest {}

    /// A connector is to ask anew which tiles it runs.
    "tiles" Tiles {}
}

// The board, and the tiles on it.
kinds! {
    /// The board, or one tile, as it was at this commit.
    "restore" Restore {
        sha: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        widget: Option<TileName>,
    }

    /// Puts a copy of a tile from elsewhere into the repository.
    "library-take" LibraryTake {
        entry: String,
        version: u32,
        title: String,
        /// What the folder is to be called. It gets a number when there is one, or its name is one of `avoid`.
        name: TileName,
        #[serde(default)]
        avoid: BTreeSet<String>,
        files: Vec<File>,
        #[serde(skip_serializing_if = "Option::is_none")]
        project: Option<Needed>,
        /// Whether it is to stand on the board at once.
        #[serde(default = "yes")]
        place: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        playbook: Option<Instructions>,
    }

    /// How far a tile is one with the version that it can get.
    "library-update-check" LibraryUpdateCheck {
        #[serde(flatten)]
        newer: Newer,
    }

    /// The page of both of them, merged.
    "library-update-page" LibraryUpdatePage {
        #[serde(flatten)]
        newer: Newer,
    }

    /// Lays both out for the builder, who is to merge them.
    "library-update-merge" LibraryUpdateMerge {
        #[serde(flatten)]
        newer: Newer,
        /// The hash of the tile's own files, as the person was shown them.
        base: Sha256,
    }

    "library-update" LibraryUpdate {
        widget: TileName,
        entry: String,
        version: u32,
        /// The hash of the files that the person saw, which are to be replaced.
        base: Sha256,
        files: Vec<File>,
        /// The hash of the merged tile that they saw, when their own changes are to stay.
        #[serde(skip_serializing_if = "Option::is_none")]
        merged: Option<Sha256>,
        #[serde(skip_serializing_if = "Option::is_none")]
        project: Option<Needed>,
        /// The tile's instructions from now on, or that it has none; left out, they stay as they are.
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "or_none")]
        playbook: Option<Option<Instructions>>,
        /// The hash of those that the person saw, or that there were none. It is there whenever `playbook` is.
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "or_none")]
        playbook_base: Option<Option<Sha256>>,
    }

    /// Makes the tile that shows the assistant's notes.
    "memory-tile" MemoryTile {
        #[serde(default)]
        avoid: BTreeSet<String>,
    }

    /// Writes a script that a person wrote at the page, into a tile that has one or into a new one.
    "script-write" ScriptWrite {
        /// An [`OwnScript`](crate::own_script::OwnScript).
        script: Value,
        /// Names that a new tile is not to have.
        #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
        avoid: BTreeSet<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        widget: Option<TileName>,
        /// The hash of the files that the person saw in it.
        #[serde(skip_serializing_if = "Option::is_none")]
        base: Option<Sha256>,
    }

    "script-read" ScriptRead { widget: TileName }

    /// Switches a tile's instructions for the assistant on, or takes them away.
    "playbook-set" PlaybookSet {
        widget: TileName,
        on: bool,
        /// Both are there when it is switched on.
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<Sha256>,
    }

    /// Takes what a source of the person's publishes. The runner comes for it by the id of this trigger.
    "publish" Publish {
        kind: PublishKind,
        /// Of the tile's folder, or the site's.
        name: TileName,
        source: TileName,
        version: SourceVersion,
        /// Whether the source may put a new tile on the board.
        place: bool,
    }

    /// Hands over all that the workspace has of a board. The runner brings it by the id of this trigger.
    "export" Export {}
}

fn yes() -> bool {
    true
}

/// Something that may be left out, and may be nothing.
fn or_none<'de, D: Deserializer<'de>, T: Deserialize<'de>>(from: D) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(from).map(Some)
}

/// What a person arranged on their board, which is one of these.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BoardEdit {
    /// As [`layout_from_page`](crate::board::layout_from_page) reads it.
    Layout(Value),
    /// The order of the public page, or nothing to take its own one away.
    Page(Value),
    Theme(Map<String, Value>),
    Look(Look),
}

impl Carried for BoardEdit {
    const KIND: &'static str = "board-edit";
}

/// A look of the person's own.
#[derive(Clone, Serialize, Deserialize)]
pub struct Look {
    pub name: TileName,
    /// What its file is to say; nothing when the look goes.
    #[serde(deserialize_with = "said")]
    pub text: Option<String>,
    /// The board's theme from now on, if that is to be another one as well.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wear: Option<Map<String, Value>>,
}

/// The project that a tile needs, which the workspace has to have at this lock.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Needed {
    pub name: projects::Name,
    pub lock_sha256: Sha256,
}

/// What a tile would have the assistant of whoever takes it do.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct Instructions {
    pub text: String,
    pub sha256: Sha256,
}

/// A tile, and the version that it can get.
#[derive(Clone, Serialize, Deserialize)]
pub struct Newer {
    pub widget: TileName,
    /// What it was taken from.
    pub entry: String,
    /// Those of the new version. A hub from before changes were merged sends none.
    #[serde(default)]
    pub files: Vec<File>,
}

words! {
    /// What a source publishes.
    PublishKind, "a kind of what is published" {
        /// `widget` is what a tile is called on the wire, and where it is kept.
        Tile = "widget",
        Site = "site",
    }
}

// Projects.
kinds! {
    /// Sets a project up as its person agreed to it.
    "project-apply" ProjectApply {
        kind: projects::Kind,
        name: projects::Name,
        hosts: Hosts,
        purpose: String,
        #[serde(flatten)]
        step: Step,
    }

    "project-remove" ProjectRemove { name: projects::Name }

    /// The values of all settings of all projects.
    "project-settings" ProjectSettings {
        /// One that was sent before the last one says nothing any more.
        version: u64,
        projects: Vec<ProjectValues>,
    }
}

/// From where to where a project goes. `from` is where it was when its person agreed, and nothing for a new one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "lowercase")]
pub enum Step {
    Repository {
        #[serde(flatten)]
        to: Repository,
        #[serde(rename = "fromCommit")]
        from: Option<Commit>,
    },
    Packages {
        #[serde(flatten, serialize_with = "with_hash")]
        to: Packages,
        #[serde(rename = "fromLockSha256")]
        from: Option<Sha256>,
    },
}

impl ProjectApply {
    /// The project as it is after it.
    pub fn project(&self) -> Project {
        let Self { name, hosts, purpose, step, .. } = self.clone();
        let of = match step {
            Step::Repository { to, .. } => projects::agreed::Of::Repository(to),
            Step::Packages { to, .. } => projects::agreed::Of::Packages(to),
        };
        Project { name, hosts, purpose, of }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ProjectValues {
    pub name: projects::Name,
    pub values: BTreeMap<SettingName, String>,
}

// What the workspace holds.
kinds! {
    /// Asks a question of the database.
    "db-query" DbQuery {
        sql: String,
        params: Vec<Value>,
        limits: QueryLimits,
    }

    /// Asks which tables there are.
    "db-info" DbInfo {}

    /// The tables that the assistant may change, all of them.
    "db-assistant-grants" AssistantGrants {
        /// One that was sent before the last one says nothing any more.
        version: u64,
        grants: Vec<Grant>,
    }

    /// Asks what a table is, for the question whether the assistant may change it.
    "db-assistant-table" AssistantTable { table: String }

    /// Asks for a page of the files that the person keeps.
    "kept-list" KeptList { offset: usize, limit: usize }

    "kept-remove" KeptRemove { refs: Vec<KeptFile> }

    /// Checks whether kept files are still what they were: these, or all.
    "kept-verify" KeptVerify {
        #[serde(skip_serializing_if = "Option::is_none")]
        refs: Option<Vec<KeptFile>>,
    }

    /// Asks which notes there are. A set is that of a tile or a folder, or the board's.
    "notes-list" NotesList {
        #[serde(deserialize_with = "said")]
        set: Option<TileName>,
        /// The tiles that others may change too.
        #[serde(default)]
        theirs: HashSet<String>,
    }

    "notes-page" NotesPage {
        #[serde(deserialize_with = "said")]
        set: Option<TileName>,
        path: String,
    }

    /// Asks for the entries of the page in this file, or of whatever holds any of these.
    "notes-entries" NotesEntries {
        #[serde(deserialize_with = "said")]
        set: Option<TileName>,
        #[serde(skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        entries: Option<HashSet<EntryId>>,
    }

    "notes-change" NotesChange {
        #[serde(deserialize_with = "said")]
        set: Option<TileName>,
        change: Change,
        /// What somebody else sees of the set, of which the answer says how it was and how it is.
        #[serde(skip_serializing_if = "Option::is_none")]
        shown: Option<HashSet<EntryId>>,
    }

    /// The runner is to report all of it again.
    "sync" Sync {}

    /// Asks whether the workspace can be stopped now.
    "sleep" Sleep {}
}

/// What one question may use.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct QueryLimits {
    pub ms: u64,
    pub rows: u32,
    pub bytes: usize,
}

/// A table that the person lets the assistant change.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Grant {
    pub table: String,
    /// The server's number of it, by which another one of that name is told from it.
    pub oid: u32,
    pub privileges: BTreeSet<TableRight>,
    /// The digest of the columns that the person saw.
    pub shape: Sha256,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// A workspace of an older version reads what is sent as this says it.
    #[test]
    fn what_there_is_none_of_is_said_where_leaving_it_out_says_something_else() {
        let update = |playbook, playbook_base| {
            let update = LibraryUpdate {
                widget: "runs".try_into().unwrap(),
                entry: "runs".into(),
                version: 2,
                base: Sha256::of("the files"),
                files: Vec::new(),
                merged: None,
                project: None,
                playbook,
                playbook_base,
            };
            let sent = serde_json::to_value(&update).unwrap();
            let read: LibraryUpdate = serde_json::from_value(sent.clone()).unwrap();
            assert_eq!(serde_json::to_value(&read).unwrap(), sent);
            [sent.get("playbook").cloned(), sent.get("playbookBase").cloned()]
        };
        assert_eq!(update(None, None), [None, None]);
        assert_eq!(update(Some(None), Some(None)), [Some(json!(null)), Some(json!(null))]);
    }

    #[test]
    fn files_are_named_in_the_order_in_which_the_person_chose_them() {
        let chosen = json!({ "refs": ["watch/a.fit", "watch/b.fit", "other/c.fit"] });
        assert_eq!(serde_json::to_value(serde_json::from_value::<KeptRemove>(chosen.clone()).unwrap()).unwrap(), chosen);
    }
}
