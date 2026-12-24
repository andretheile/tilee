//! Where a tile is seen before somebody takes it: an address that holds for one person while they are signed in, and for
//! as long as what they were shown is there.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tilee_kit::Answer;
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::taken::PAGE;

use super::{Library, SHORT};
use super::entry::{Entry, Reader};
use crate::ids::Id;

const PURPOSE: &str = "library-preview";

/// What an address says. A list has one for each entry, so the names in it are short.
#[derive(Serialize, Deserialize)]
struct Sealed {
    /// Who looks, and with which session.
    #[serde(rename = "u")]
    viewer: String,
    #[serde(rename = "s")]
    session: String,
    #[serde(rename = "t")]
    of: What,
    #[serde(rename = "l")]
    language: Language,
}

#[derive(Serialize, Deserialize)]
enum What {
    /// An entry in this version.
    #[serde(rename = "e")]
    Entry(String, u32),
    /// The viewer's own copy of this tile, whose hash begins so.
    #[serde(rename = "c")]
    Copy(TileName, String),
}

/// A page to be shown as a tile, without anything of whoever looks at it.
#[derive(Debug, PartialEq, Eq)]
pub struct Previewed {
    pub viewer: Arc<str>,
    pub tile: TileName,
    pub page: String,
    /// What the viewer reads.
    pub language: Language,
}

/// Why there is no page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotShown {
    /// The hub did not make the address for whoever is signed in there.
    Forbidden,
    /// It is not there any more, or it is another one.
    Gone,
}

impl Library {
    /// Where the reader sees an entry. An agent's run sees none.
    pub fn preview(&self, reader: &Reader, entry: &Entry) -> Option<String> {
        self.address(reader, What::Entry(entry.id.to_string(), entry.facts.version))
    }

    pub fn preview_of_copy(&self, reader: &Reader, tile: &TileName, hash: &str) -> Option<String> {
        self.address(reader, What::Copy(tile.clone(), hash[..SHORT].to_owned()))
    }

    fn address(&self, reader: &Reader, of: What) -> Option<String> {
        let session = reader.session.as_ref()?.to_string();
        let sealed = Sealed { viewer: reader.account.to_string(), session, of, language: reader.language };
        Some(format!("{}/l/{}/", self.kit.settings.tiles.as_str(), self.kit.seal(PURPOSE, &sealed)))
    }

    /// The page at such an address, of which `sealed` is the part that was made.
    pub async fn previewed(&self, sealed: &str) -> Answer<Result<Previewed, NotShown>> {
        let Some(Sealed { viewer, session, of, language }) = self.kit.unseal(PURPOSE, sealed) else { return Ok(Err(NotShown::Forbidden)) };
        let viewer: Arc<str> = viewer.into();
        let account = Arc::clone(&viewer);
        let acts = self.kit.look_at_all(move |everyone| Ok(everyone.acts(&session)?.is_some_and(|acts| acts.account == *account)));
        if !acts.await? {
            return Ok(Err(NotShown::Forbidden));
        }
        let found = match of {
            What::Entry(id, version) => {
                let whole = if let Ok(id) = id.parse::<Id>() { self.whole(id).await? } else { None };
                whole.filter(|whole| whole.entry.facts.version == version).and_then(|whole| Some((whole.entry.name.clone(), whole.file(PAGE)?.to_owned())))
            }
            What::Copy(tile, hash) => {
                let copy = self.copy(&viewer, &tile).await?.map(|(copy, _)| copy).filter(|copy| copy.hash().starts_with(&hash));
                copy.and_then(|copy| Some((tile, copy.file(PAGE)?.to_owned())))
            }
        };
        Ok(found.map(|(tile, page)| Previewed { viewer, tile, page, language }).ok_or(NotShown::Gone))
    }
}
