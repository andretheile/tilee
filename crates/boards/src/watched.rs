//! The folder of a hub without accounts, in which whoever builds a tile writes: its page shows each change at once.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::json;
use tilee_kit::Answer;
use tilee_kit::live::{Event, Topic};
use tilee_storage::LOCAL;

use crate::board::Board;
use crate::{Boards, View};

/// How often it is looked, while a page is open. A folder has few files, and to read them misses nothing, which what a disk
/// tells of its files does in some containers and on some systems.
const LOOKS: Duration = Duration::from_millis(500);

impl Boards {
    pub(crate) fn watch(&self) {
        let (weak, seen) = (Arc::downgrade(&self.0), Arc::new(Mutex::new(None)));
        let looks = move || {
            let (boards, seen) = (weak.upgrade().map(Boards), Arc::clone(&seen));
            async move { if let Some(boards) = boards { boards.look(&seen).await } else { Ok(()) } }
        };
        // The first at once, so that a page also hears of what changes in the time before the next. It is a round like the
        // others: beside them, a slow one would tell the pages of what was there before.
        self.0.kit.work.every("folder", LOOKS, looks).soon();
    }

    /// Tells the pages what is another one than when it was `seen` last.
    async fn look(&self, seen: &Mutex<Option<Arc<Board>>>) -> Answer<()> {
        let (live, pages) = (&self.0.kit.live, Topic::Account(LOCAL.into()));
        let is_first = seen.lock().unwrap_or_else(PoisonError::into_inner).is_none();
        if !is_first && live.hearing(&pages) == 0 {
            return Ok(());
        }
        let now = self.board(LOCAL, View::Draft).await?;
        let Some(before) = seen.lock().unwrap_or_else(PoisonError::into_inner).replace(Arc::clone(&now)) else { return Ok(()) };
        let changes = now.since(&before);
        for (tile, revision) in changes.tiles {
            live.tell(&pages, &Event::new("widget", &json!({ "name": tile, "revision": revision })));
        }
        if changes.board {
            live.tell(&pages, &Event::changed("board"));
        }
        Ok(())
    }
}
