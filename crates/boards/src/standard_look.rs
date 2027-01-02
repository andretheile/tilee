//! Every board that was there before "Coloured tiles" became the standard look gets it once, whatever it had. From then on its
//! person chooses as ever.
//!
//! A board that the hub keeps gets it when the hub starts, and one of a workspace as soon as that is there, since only the
//! workspace changes it. What the board had is kept, because somebody may have adjusted it, and would not find that again
//! among the looks that everybody can choose.

use std::sync::Arc;

use rusqlite::OptionalExtension as _;
use tilee_kit::{Answer, Everyone, Refusal};
use tilee_rules::problems::Problems;
use tilee_rules::theme::{Looks, Theme};
use tilee_workspaces::Arrived;

use crate::edit::Edit;
use crate::{Boards, View, fault};

impl Boards {
    pub(crate) fn give_standard_look(&self) {
        let (weak, kit) = (Arc::downgrade(&self.0), &self.0.kit);
        kit.on(move |Arrived { account }| {
            if let Some(boards) = weak.upgrade().map(Self) {
                let account = Arc::clone(account);
                boards.0.kit.work.clone().begin(async move { boards.gets_standard_look(&account).await });
            }
        });
        let boards = self.clone();
        kit.work.begin(async move {
            let waiting = boards.clone();
            match boards.0.kit.look_at_all(move |everyone| waiting.wait_on_hub(everyone)).await {
                Ok(accounts) => {
                    for account in accounts {
                        boards.gets_standard_look(&account).await;
                    }
                }
                Err(error) => boards.0.kit.log.warn("boards.standard-look-failed", &[("error", &error)]),
            }
        });
    }

    fn wait_on_hub(&self, everyone: &Everyone<'_>) -> Answer<Vec<Arc<str>>> {
        let mut waiting = everyone.db().prepare_cached("SELECT user_id FROM looks_before WHERE waits = 1")?;
        let accounts = waiting.query_map([], |row| row.get(0))?.collect::<Result<Vec<Arc<str>>, _>>()?;
        let mut here = Vec::new();
        for account in accounts {
            if self.is_on_hub(everyone, &account)? {
                here.push(account);
            }
        }
        Ok(here)
    }

    /// What does not work now is tried again when the hub starts or the workspace comes back.
    async fn gets_standard_look(&self, account: &Arc<str>) {
        match self.to_standard_look(account).await {
            Ok(false) => {}
            Ok(true) => self.0.kit.log.info("boards.standard-look", &[("account", &format_args!("@{account}"))]),
            Err(error) => self.0.kit.log.warn("boards.standard-look-failed", &[("account", &format_args!("@{account}")), ("error", &error)]),
        }
    }

    /// Whether the board has another look now.
    async fn to_standard_look(&self, account: &Arc<str>) -> Answer<bool> {
        let of = Arc::clone(account);
        let waits = self.0.kit.look_at_all(move |everyone| Ok(everyone.db().prepare_cached("SELECT 1 FROM looks_before WHERE user_id = ? AND waits = 1")?.exists([&*of])?));
        if !waits.await? {
            return Ok(false);
        }
        let board = self.board(account, View::Draft).await?;
        // Of a workspace that never sent its board nobody knows yet what it has.
        if board.files.is_none() {
            return Ok(false);
        }
        let standard = board.theme.in_standard_look();
        let changes = standard.is_some();
        if let Some(standard) = standard {
            let (of, had) = (Arc::clone(account), serde_json::to_string(&board.theme).map_err(Refusal::broken)?);
            // Before the change: whoever is stopped in between finds the new look, and no longer what was there.
            self.0.kit.change_all(move |everyone| Ok(everyone.db().execute("UPDATE looks_before SET theme = ? WHERE user_id = ?", [&*had, &*of])?)).await?;
            let edit = Edit::StandardLook(standard);
            if self.change_here(account, Some(edit.clone()), |_| Ok(())).await?.is_none() {
                let went = self.0.workspaces.ask(account, edit.trigger(&[])?).await?.outcome().await;
                if !went.ok {
                    return Err(fault(anyhow::Error::msg(went.message.text)));
                }
            }
        }
        let of = Arc::clone(account);
        let done = self.0.kit.change_all(move |everyone| {
            everyone.db().execute("UPDATE looks_before SET waits = 0 WHERE user_id = ?", [&*of])?;
            Ok(everyone.db().execute("DELETE FROM looks_before WHERE user_id = ? AND theme IS NULL", [&*of])?)
        });
        done.await?;
        Ok(changes)
    }
}

/// What a board looked like before it got the standard look; `None` for one that had it, or still waits.
pub(crate) fn before(everyone: &Everyone<'_>, account: &str) -> Answer<Option<String>> {
    let mut before = everyone.db().prepare_cached("SELECT theme FROM looks_before WHERE user_id = ? AND waits = 0")?;
    Ok(before.query_one([account], |row| row.get(0)).optional()?)
}

/// The same as a theme, with the looks that the person has now.
pub(crate) fn read(before: &str, looks: &Looks) -> Theme {
    Theme::read(before, looks, &mut Problems::default())
}
