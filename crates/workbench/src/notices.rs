//! What there is of this area in the list behind the bell: what waits for the person's yes, what failed, and what is done.
//! Each part knows its own, and says it as it stands when somebody looks.

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{Board, Boards, View};
use tilee_channels::{Asker, Channels, Notice, NoticeTile};
use tilee_kit::{Answer, Kit};
use tilee_rules::Language;
use tilee_rules::projects::Name;
use tilee_rules::projects::contract::{SettingName, Words};
use tilee_rules::said::Said;
use tilee_rules::secrets::SecretName;

use crate::connectors::Connectors;
use crate::projects::{Change, Proposer};
use crate::refresh::Refreshes;
use crate::tables::TableName;
use crate::{jobs, projects, tables, usage};

/// Of each kind, so many are listed at most.
const OF_A_KIND: usize = 50;

/// What the entries say.
#[derive(Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub(crate) enum Facts<'a> {
    /// A tile's script would run at a connector once the person says yes.
    TileRun {
        tile: NoticeTile<'a>,
        connector: &'a str,
        state: Unallowed,
    },
    RefreshFailed {
        tile: NoticeTile<'a>,
        /// `false` when only secrets are missing.
        failed: bool,
        missing_secrets: &'a [SecretName],
        /// The failing began shortly after a change of the tile, which its history can take back.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        changed: bool,
    },
    /// The scripts of these tiles failed while there was no internet.
    NoInternet {
        tiles: Vec<NoticeTile<'a>>,
    },
    JobRequest {
        request: &'a str,
        tile: NoticeTile<'a>,
        job: &'a str,
    },
    JobDone {
        run: &'a str,
        tile: NoticeTile<'a>,
        job: &'a str,
    },
    JobFailed {
        run: &'a str,
        tile: NoticeTile<'a>,
        job: &'a str,
        message: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        message_said: Option<&'a Said>,
    },
    ProjectRequest {
        request: &'a str,
        name: &'a Name,
        /// How a person reads the project: its main package's name for packages, else its own.
        title: &'a str,
        change: Change,
    },
    /// A run proposes a value for a setting of a project.
    SettingProposal {
        proposal: &'a str,
        project: &'a Name,
        /// The project's main package.
        project_title: &'a str,
        setting: &'a SettingName,
        /// The package's words for it.
        label: Option<&'a Words>,
        by: Proposer,
    },
    TableGrant {
        table: &'a TableName,
    },
    /// The workspace takes more room than it may.
    StorageOver,
}

/// Why a script does not run at its connector yet.
#[derive(Clone, Copy, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub(crate) enum Unallowed {
    Waits,
    /// The person said yes to other files than the ones there are now.
    Changed,
}

/// One of the list.
pub(crate) type Entry = Notice<Facts<'static>>;

/// The list as it is made, for whoever looks.
pub(crate) struct List {
    pub draft: Arc<Board>,
    language: Language,
    notices: Vec<Entry>,
}

impl List {
    /// Adds entries of one kind. Of too many, the first stay.
    pub fn add(&mut self, notices: impl IntoIterator<Item = Entry>) {
        self.notices.extend(notices.into_iter().take(OF_A_KIND));
    }

    pub fn tile<'a>(&'a self, name: &'a str) -> NoticeTile<'a> {
        NoticeTile { widget: name, title: self.draft.tiles.get(name).map(|tile| tile.manifest.title_in(self.language)) }
    }
}

/// Has the list say what there is of this area whenever somebody looks.
pub(crate) fn begin(kit: &Arc<Kit>, channels: &Channels, boards: &Boards, connectors: &Arc<Connectors>, refreshes: &Arc<Refreshes>) {
    let (kit, boards, connectors, refreshes) = (Arc::downgrade(kit), boards.clone(), Arc::downgrade(connectors), Arc::downgrade(refreshes));
    channels.lists(move |Asker { account, language, only_waiting, .. }| {
        let (parts, boards) = (kit.upgrade().zip(connectors.upgrade()).zip(refreshes.upgrade()), boards.clone());
        async move {
            let Some(((kit, connectors), refreshes)) = parts else { return Ok(Vec::new()) };
            let draft = boards.board(&account, View::Draft).await?;
            let mut list = List { draft, language, notices: Vec::new() };
            connectors.lists(&account, &mut list).await?;
            if !only_waiting {
                refreshes.lists(&account, &mut list).await?;
            }
            let look = kit.look(&account, move |own| -> Answer<_> {
                jobs::lists(own, &mut list)?;
                projects::lists(own, &mut list)?;
                tables::lists(own, &mut list)?;
                usage::lists(own, &mut list)?;
                Ok(list.notices)
            });
            look.await
        }
    });
}
