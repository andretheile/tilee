//! What there is of this area in the list behind the bell: what waits for the person's yes, what failed, and what is done.
//! Each part knows its own, and says it as it stands when somebody looks.

use std::sync::Arc;

use serde::Serialize;
use tilee_boards::{Board, Boards, View};
use tilee_channels::{Asker, Channels, Notice};
use tilee_kit::{Answer, Kit};
use tilee_rules::Language;

use crate::connectors::Connectors;
use crate::refresh::Refreshes;
use crate::{jobs, projects, tables, usage};

/// Of each kind, so many are listed at most.
const OF_A_KIND: usize = 50;

/// The list as it is made, for whoever looks.
pub(crate) struct List {
    pub draft: Arc<Board>,
    language: Language,
    notices: Vec<Notice>,
}

/// A tile, as an entry names it.
#[derive(Serialize)]
pub(crate) struct Tile<'a> {
    widget: &'a str,
    /// `None`: it is no longer on the board.
    title: Option<&'a str>,
}

impl List {
    /// Adds entries of one kind. Of too many, the first stay.
    pub fn add(&mut self, notices: impl IntoIterator<Item = Notice>) {
        self.notices.extend(notices.into_iter().take(OF_A_KIND));
    }

    pub fn tile<'a>(&'a self, name: &'a str) -> Tile<'a> {
        Tile { widget: name, title: self.draft.tiles.get(name).map(|tile| tile.manifest.title_in(self.language)) }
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
