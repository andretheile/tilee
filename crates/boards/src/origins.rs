//! Whose page a tile is, as far as the hub can know it.
//!
//! What a tile says of itself can be written by anybody who builds one. So the hub keeps a record of its own of each take and
//! of each publish by a source, and believes a tile only as far as the two agree.

use std::sync::{Arc, Mutex, PoisonError, Weak};

use rusqlite::{OptionalExtension as _, params};
use serde::Serialize;
use tilee_kit::{Answer, Everyone};
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;
use tilee_storage::Text;

/// Where a page came from, as the hub saw it.
#[derive(Clone, Debug)]
pub enum Origin {
    /// One of the server's own, which name nobody.
    Starter {
        entry: String,
    },
    /// An entry that somebody offered, or an idea of a gallery.
    Entry {
        entry: String,
        /// The name it is credited by.
        by: Option<String>,
        /// Whose entry it is, for one of an account.
        account: Option<String>,
    },
    Source {
        id: String,
        name: String,
    },
}

impl Origin {
    /// The id of the entry or the source.
    pub(crate) fn reference(&self) -> &str {
        match self {
            Self::Starter { entry } | Self::Entry { entry, .. } => entry,
            Self::Source { id, .. } => id,
        }
    }
}

/// Whose page a tile is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Whose {
    /// Another one where the page is somebody else's. It is stored with what a person decided for this page.
    pub key: String,
    /// `None` for the owner's own page, and for one of the server's.
    pub author: Option<Author>,
}

/// Who is said to have made a page.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Author {
    Gallery {
        name: String,
    },
    Source {
        name: String,
    },
    /// The page says that it is somebody's, and the hub knows nothing of it.
    Unknown,
}

/// Copies that workspaces were asked for and did not answer about yet. Only with the answer it is noted where a copy is from,
/// and the board that has it may come before.
#[derive(Default)]
pub(crate) struct Asked(Mutex<Vec<Weak<Copied>>>);

/// It is asked for until this is dropped.
pub(crate) struct Copied {
    account: Arc<str>,
    entry: String,
}

impl Asked {
    pub fn begin(&self, account: &Arc<str>, origin: &Origin) -> Arc<Copied> {
        let copied = Arc::new(Copied { account: Arc::clone(account), entry: origin.reference().to_owned() });
        let mut asked = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        asked.retain(|copied| copied.strong_count() > 0);
        asked.push(Arc::downgrade(&copied));
        copied
    }

    pub fn has(&self, account: &str, entry: &str) -> bool {
        let asked = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        asked.iter().filter_map(Weak::upgrade).any(|copied| *copied.account == *account && copied.entry == entry)
    }
}

/// Records where the page of a tile comes from from now on. This has to be there before a board with that page is.
pub fn note(everyone: &Everyone<'_>, owner: &str, tile: &TileName, origin: &Origin) -> Answer<()> {
    let (kind, by, account) = match origin {
        Origin::Starter { .. } => ("starter", None, None),
        Origin::Entry { by, account, .. } => ("entry", by.as_ref(), account.as_ref()),
        Origin::Source { name, .. } => ("source", Some(name), None),
    };
    let mut note = everyone.db().prepare_cached(
        "INSERT INTO widget_origins (owner_id, widget, kind, ref, author_name, author_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, widget) DO UPDATE SET kind = excluded.kind, ref = excluded.ref, author_name = excluded.author_name, author_id = excluded.author_id, at = excluded.at",
    )?;
    note.execute(params![owner, &**tile, kind, origin.reference(), by, account, Text(everyone.now())])?;
    Ok(())
}

/// Whose page a tile with this description is. An owner's builder who copies a page by hand, or takes out what a tile says of
/// where it is from, makes the page the owner's own.
pub fn whose(everyone: &Everyone<'_>, owner: &str, tile: &TileName, manifest: &Manifest) -> Answer<Whose> {
    let (is_source, said) = match (&manifest.published, &manifest.from) {
        (Some(published), _) => (true, &*published.source),
        (None, Some(from)) => (false, from.entry.as_str()),
        (None, None) => return Ok(Whose { key: String::new(), author: None }),
    };
    let mut noted = everyone.db().prepare_cached("SELECT kind, ref, author_name FROM widget_origins WHERE owner_id = ? AND widget = ?")?;
    let noted: Option<(String, String, Option<String>)> = noted.query_one([owner, &**tile], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).optional()?;
    let whose = |key, author| Ok(Whose { key, author });
    match noted {
        // A source is known by the id it had when it published: one of the same name that is made anew is another.
        Some((kind, id, name)) if is_source && kind == "source" && name.as_deref() == Some(said) => whose(format!("source:{id}"), Some(Author::Source { name: said.to_owned() })),
        Some((kind, entry, _)) if !is_source && kind == "starter" && entry == said => whose(format!("starter:{entry}"), None),
        Some((kind, entry, by)) if !is_source && kind == "entry" && entry == said => whose(format!("entry:{entry}"), Some(Author::Gallery { name: by.unwrap_or_default() })),
        _ => whose(format!("unknown:{}:{said}", if is_source { "source" } else { "entry" }), Some(Author::Unknown)),
    }
}

/// The tiles of an account are replaced by others, of which nothing is known here.
pub(crate) fn forget_all(everyone: &Everyone<'_>, owner: &str) -> Answer<()> {
    everyone.db().prepare_cached("DELETE FROM widget_origins WHERE owner_id = ?")?.execute([owner])?;
    Ok(())
}

/// An account ends: where it stood as the author of others' tiles, this name stands.
pub fn forget(everyone: &Everyone<'_>, account: &str, instead: &str) -> Answer<()> {
    everyone.db().prepare_cached("UPDATE widget_origins SET author_name = ?, author_id = NULL WHERE author_id = ?")?.execute([instead, account])?;
    Ok(())
}
