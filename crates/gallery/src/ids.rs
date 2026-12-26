//! What everything that the gallery shows is called.

use std::fmt;
use std::str::FromStr;

use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use tilee_rules::names::TileName;
use tilee_rules::projects;

/// The id of a gallery that the hub follows: `product`, or `g` and ten hexadecimal digits.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct GalleryId(pub(crate) String);

/// Something that the gallery shows, or that goes with what it shows.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Id {
    /// What somebody offers here: `le_` and 12 characters.
    Offer(String),
    /// What comes with the product: `st_<name>`.
    Starter(TileName),
    /// What a gallery that the hub follows has: `gi_<gallery>_<name>`.
    Idea(GalleryId, TileName),
    /// A project of such a gallery, which its ideas run: `gj_<gallery>_<name>`. Nobody takes one alone.
    Project(GalleryId, projects::Name),
    /// A look of such a gallery: `gl_<gallery>_<name>`.
    Look(GalleryId, TileName),
    /// A look that somebody shares here: `lo_` and 12 characters.
    LookOffer(String),
}

/// The text is the id of nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NoId;

impl GalleryId {
    pub(crate) const PRODUCT: &str = "product";

    pub(crate) fn product() -> Self {
        Self(Self::PRODUCT.into())
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }

    /// Whether it is the product's own gallery.
    #[must_use]
    pub(crate) fn is_product(&self) -> bool {
        self.0 == Self::PRODUCT
    }
}

impl FromStr for GalleryId {
    type Err = NoId;

    fn from_str(text: &str) -> Result<Self, NoId> {
        let is_other = |digits: &str| digits.len() == 10 && digits.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
        if text == Self::PRODUCT || text.strip_prefix('g').is_some_and(is_other) { Ok(Self(text.to_owned())) } else { Err(NoId) }
    }
}

impl FromSql for GalleryId {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        value.as_str()?.parse().map_err(|NoId| FromSqlError::InvalidType)
    }
}

impl fmt::Display for GalleryId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl FromStr for Id {
    type Err = NoId;

    fn from_str(text: &str) -> Result<Self, NoId> {
        let (kind, rest) = text.split_once('_').ok_or(NoId)?;
        let of_gallery = || {
            let (gallery, name) = rest.split_once('_').ok_or(NoId)?;
            Ok((gallery.parse()?, name))
        };
        let is_offered = || rest.len() == 12 && rest.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
        match kind {
            "le" if is_offered() => Ok(Self::Offer(text.to_owned())),
            "lo" if is_offered() => Ok(Self::LookOffer(text.to_owned())),
            "st" => rest.try_into().map(Self::Starter).map_err(|_| NoId),
            "gi" => of_gallery().and_then(|(gallery, name)| Ok(Self::Idea(gallery, name.try_into().map_err(|_| NoId)?))),
            "gl" => of_gallery().and_then(|(gallery, name)| Ok(Self::Look(gallery, name.try_into().map_err(|_| NoId)?))),
            "gj" => of_gallery().and_then(|(gallery, name)| Ok(Self::Project(gallery, name.try_into().map_err(|_| NoId)?))),
            _ => Err(NoId),
        }
    }
}

impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Offer(id) | Self::LookOffer(id) => f.write_str(id),
            Self::Starter(name) => write!(f, "st_{name}"),
            Self::Idea(gallery, name) => write!(f, "gi_{gallery}_{name}"),
            Self::Project(gallery, name) => write!(f, "gj_{gallery}_{name}"),
            Self::Look(gallery, name) => write!(f, "gl_{gallery}_{name}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_is_read_as_it_is_written() {
        for id in [
            "le_Ab_-56789012",
            "le_____________",
            "st_reading-list",
            "gi_product_water",
            "gi_g0123456789_2-do",
            "gj_product_garmin",
            "gj_gabcdef0123_a_b",
            "gl_product_harbour",
            "lo_Ab_-56789012",
        ] {
            assert_eq!(id.parse::<Id>().unwrap().to_string(), id);
        }
    }

    #[test]
    fn nothing_else_is_one() {
        for id in [
            "",
            "st_",
            "le_short",
            "le_12345678901!",
            "lo_short",
            "gl_harbour",
            "gl_product_a_b",
            "xx_a",
            "gi_product",
            "gi_water",
            "gi_other_water",
            "gi_g01234_water",
            "gi_gABCDEF0123_water",
            "gj_product_a-b",
            "gi_product_a_b",
            "st_A",
        ] {
            assert_eq!(id.parse::<Id>(), Err(NoId), "{id}");
        }
    }
}
