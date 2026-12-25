//! The tile of the product's that everybody has: the notebook. Whoever begins a board is suggested it with their first
//! tiles. Whoever had a board before that gets it when they next open their page, last on the board, and their list of
//! notices says so. This happens once. From then on it is theirs as any other tile, and stays away when they take it off.

use std::sync::{Arc, Weak};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{Board, Part, View};
use tilee_channels::Notice;
use tilee_kit::live::{Event, Stream, Topic};
use tilee_kit::{Answer, Caller, Refusal, Time};
use tilee_rules::names::TileName;
use tilee_storage::Record;

use super::entry::Reader;
use super::on_board::source;
use super::takes::{Agreed, Wanted};
use super::{Library, NOTICES};
use crate::ids::Id;

/// Its entry in the library.
const NOTEBOOK: &str = "st_notebook";
/// The product's gallery has a notebook too, for the servers that do not come with one. Nobody needs both.
const OF_GALLERY: &str = "gi_product_notebook";
/// Whoever is here for less than so many days still begins their board.
const BEGINS: i64 = 1;

/// The account got the tile, or is not to get it.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct Given {
    entry: String,
    at: Time,
    /// The tile that came unasked. None where its person had one already, or began their board here.
    tile: Option<TileName>,
}

impl Record for Given {
    const KIND: &'static str = "given";

    fn id(&self) -> &str {
        &self.entry
    }
}

impl Library {
    /// Gives it to the person who opened a page of their own. What does not work now, such as while their workspace is
    /// away, is done when they open one again.
    async fn gives(self: Arc<Self>, caller: Caller) {
        if let Err(error) = self.give(&caller).await
            && error.status().is_server_error()
        {
            self.failed(&caller.account, &error);
        }
    }

    fn failed(&self, account: &str, error: &Refusal) {
        self.kit.log.warn("library.give", &[("account", &format_args!("@{account}")), ("error", error)]);
    }

    async fn give(self: &Arc<Self>, caller: &Caller) -> Answer<()> {
        let account = &caller.account;
        // A page account's board is a public page, and no place for somebody's notes.
        if caller.person() != Some(account) || self.has_its_own(account).await? {
            return Ok(());
        }
        let id: Id = NOTEBOOK.parse().map_err(|_| super::takes::unknown_entry())?;
        let board = self.boards.board(account, View::Draft).await?;
        let is_notebook = |from: Id| from == id || from.to_string() == OF_GALLERY;
        if board.tiles.is_empty() || board.tiles.values().filter_map(source).any(|(from, _)| is_notebook(from)) {
            self.was_given(account, None).await;
            return Ok(());
        }
        let by = caller.clone();
        let (reader, is_beginning) = self
            .kit
            .look_at_all(move |everyone| {
                let since: Option<Time> = everyone.account(&by.account)?.and_then(|account| account.created_at.parse().ok());
                Ok((Reader::of(everyone, &by, None)?, since.is_none_or(|since| since > everyone.now().days_before(BEGINS))))
            })
            .await?;
        if is_beginning {
            return Ok(());
        }
        let Some(whole) = self.stock.whole(id.clone()).await? else { return Ok(()) };
        let wanted = Wanted { name: None, place: true, is_given: true };
        self.take(caller, &reader, id, (whole.entry.facts.version, &Agreed::default()), wanted).await.map(drop)
    }

    /// Whether the account got it, or is not to get it any more.
    async fn has_its_own(&self, account: &str) -> Answer<bool> {
        self.kit.look(account, |own| Ok(own.get::<Given>(NOTEBOOK)?.is_some())).await
    }

    /// Refuses to give it a second time, to whoever has their turn to take something.
    pub(super) async fn may_be_given(&self, account: &str) -> Answer<()> {
        if self.has_its_own(account).await? { Err(Refusal::conflict("given", "the account got this tile before")) } else { Ok(()) }
    }

    /// Notes that it is done, with the tile that came, if one did.
    pub(super) async fn was_given(&self, account: &Arc<str>, tile: Option<TileName>) {
        let (live, pages, is_new) = (self.kit.live.clone(), Topic::Account(Arc::clone(account)), tile.is_some());
        let note = self.kit.change(account, move |own| {
            own.put(&Given { entry: NOTEBOOK.to_owned(), at: own.now(), tile })?;
            if is_new {
                own.after(move || live.tell(&pages, &Event::changed(NOTICES)));
            }
            Ok(())
        });
        if let Err(error) = note.await {
            self.failed(account, &error);
        }
    }

    /// The notice of a tile that came, for as long as it is new and there.
    pub(super) async fn notice_of_given(&self, account: &str, board: &Board, shown: impl Fn(&str) -> Option<Value>) -> Answer<Option<Notice>> {
        let given = self.kit.look(account, |own| Ok(own.get::<Given>(NOTEBOOK)?.filter(|given| given.at >= Notice::new_since(own.now()))));
        let Some(Given { entry, at, tile: Some(tile) }) = given.await? else { return Ok(None) };
        let is_there = board.tiles.contains_key(&tile);
        Ok(is_there.then(|| Notice::news(format!("given:{entry}"), &json!({ "kind": "given", "tile": shown(&tile) })).at(at)))
    }
}

/// Has the library give it when a page opens.
pub struct Gives(pub Weak<Library>);

impl Part for Gives {
    fn opens(&self, caller: &Caller, stream: Stream) -> Stream {
        if let Some(library) = self.0.upgrade() {
            library.kit.work.begin(Arc::clone(&library).gives(caller.clone()));
        }
        stream
    }
}
