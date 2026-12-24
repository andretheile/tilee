//! The page an account may have at `/<handle>`, for whoever comes by, and the hosts whose pages an account's
//! tiles may show.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::Everyone;
use super::people::{Kind, Named};
use crate::error::Result;
use crate::time::Text;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(super) enum Question {
    /// What an account chose for its page.
    Page {
        account: String,
    },
    /// Chooses that; answers with what it was.
    SetPage {
        account: String,
        page: Page,
    },
    /// Whether an account's page is shown.
    IsShown {
        account: String,
    },
    /// The pages that are shown and want to be in the list of all.
    Listed,
    /// The hosts whose pages an account's tiles may show.
    Hosts {
        account: String,
    },
    SetHosts {
        account: String,
        hosts: Vec<String>,
    },
    AllowsHost {
        account: String,
        host: String,
    },
    /// Those of these accounts that allow any host.
    AllowAnyHost {
        accounts: Vec<String>,
    },
}

/// What an account chose for its page; nothing of it without a choice.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Page {
    pub enabled: bool,
    pub about: String,
    /// Search engines may list it.
    pub indexing: bool,
    /// It shows the board's background.
    pub background: bool,
    /// It is in the server's list of pages.
    pub listed: bool,
}

#[derive(Debug, Serialize)]
pub struct ListedPage {
    #[serde(flatten)]
    pub whose: Named,
    pub kind: Kind,
    pub about: String,
}

impl Everyone<'_> {
    pub(super) fn answer_pages(&self, question: Question) -> Result<String> {
        use Question::*;
        let json = match question {
            Page { account } => serde_json::to_string(&self.page(&account)?),
            SetPage { account, page } => serde_json::to_string(&self.set_page(&account, &page)?),
            IsShown { account } => serde_json::to_string(&self.page_is_shown(&account)?),
            Listed => serde_json::to_string(&self.listed_pages()?),
            Hosts { account } => serde_json::to_string(&self.hosts(&account)?),
            SetHosts { account, hosts } => serde_json::to_string(&self.set_hosts(&account, &hosts)?),
            AllowsHost { account, host } => serde_json::to_string(&self.allows_host(&account, &host)?),
            AllowAnyHost { accounts } => serde_json::to_string(
                &self.column("SELECT DISTINCT user_id FROM embed_hosts WHERE user_id IN (SELECT value FROM json_each(?))", [serde_json::to_string(&accounts)?])?,
            ),
        };
        Ok(json?)
    }

    /// What an account chose for its page.
    pub fn page(&self, account: &str) -> Result<Page> {
        let mut page = self.db.prepare_cached("SELECT enabled, about, indexing, background, listed FROM pages WHERE user_id = ?")?;
        let page = page.query_one([account], |row| Ok(Page { enabled: row.get(0)?, about: row.get(1)?, indexing: row.get(2)?, background: row.get(3)?, listed: row.get(4)? }));
        Ok(page.optional()?.unwrap_or_default())
    }

    /// Chooses that, and answers with what it was.
    pub fn set_page(&self, account: &str, page: &Page) -> Result<Page> {
        self.change(|| {
            let before = self.page(account)?;
            let mut set =
                self.db.prepare_cached("INSERT OR REPLACE INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")?;
            set.execute(params![account, page.enabled, page.about, page.indexing, page.background, page.listed, Text(self.now)])?;
            Ok(before)
        })
    }

    /// Whether somebody who comes to an account's page sees it: it is on, on a server that has pages, and the
    /// account is served.
    pub fn page_is_shown(&self, account: &str) -> Result<bool> {
        Ok(self.settings.pages && self.db.prepare_cached("SELECT 1 FROM shown_pages WHERE id = ?")?.exists([account])?)
    }

    /// The pages that are shown and want to be in the list of all.
    pub fn listed_pages(&self) -> Result<Vec<ListedPage>> {
        if !self.settings.pages {
            return Ok(Vec::new());
        }
        let mut listed = self.db.prepare_cached(
            "SELECT u.handle, u.name, u.kind, p.about FROM shown_pages u JOIN pages p ON p.user_id = u.id WHERE p.listed = 1 ORDER BY u.name COLLATE NOCASE, u.handle",
        )?;
        let listed = listed.query_map([], |row| Ok(ListedPage { whose: Named { handle: row.get(0)?, name: row.get(1)? }, kind: row.get(2)?, about: row.get(3)? }))?;
        Ok(listed.collect::<rusqlite::Result<_>>()?)
    }

    /// The hosts whose pages an account's tiles may show.
    pub fn hosts(&self, account: &str) -> Result<Vec<String>> {
        self.column("SELECT host FROM embed_hosts WHERE user_id = ? ORDER BY added_at, host", [account])
    }

    /// Whether an account's tiles may show pages of this host.
    pub fn allows_host(&self, account: &str, host: &str) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM embed_hosts WHERE user_id = ? AND host = ?")?.exists([account, host])?)
    }

    pub fn set_hosts(&self, account: &str, hosts: &[String]) -> Result<()> {
        self.change(|| {
            let hosts_json = serde_json::to_string(hosts)?;
            self.db.prepare_cached("DELETE FROM embed_hosts WHERE user_id = ? AND host NOT IN (SELECT value FROM json_each(?))")?.execute([account, &hosts_json])?;
            let mut allow = self.db.prepare_cached("INSERT OR IGNORE INTO embed_hosts (user_id, host, added_at) SELECT ?, value, ? FROM json_each(?)")?;
            allow.execute(params![account, Text(self.now), hosts_json])?;
            Ok(())
        })
    }
}
