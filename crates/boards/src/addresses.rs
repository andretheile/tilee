//! Where the document of a tile is, on the origin of the tiles. That origin has no sessions: an address itself says whom it
//! is made for, and holds for twelve hours. Whether they may see the tile is asked again whenever it is used.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tilee_rules::addresses::{Person, Tile};
use tilee_rules::names::TileName;
use tilee_storage::{LOCAL, Visitor};

use crate::{Boards, TileId, View};

/// What an address is of, and for whom. It can be sealed within the address of something else that is for the same one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "a")]
pub enum Address {
    /// For the tile's owner.
    Own {
        #[serde(flatten)]
        tile: TileId,
        view: View,
    },
    /// For somebody whom it is shared with. The tile can read its address, and does not learn who they are.
    Shared {
        #[serde(flatten)]
        tile: TileId,
        viewer: Arc<str>,
    },
    /// The same for a tile on another server. Nothing else that is here is for it, so nothing seals its address.
    #[serde(skip)]
    Elsewhere { tile: Tile, viewer: Arc<str> },
    /// On its owner's page.
    OnPage {
        #[serde(flatten)]
        tile: TileId,
        #[serde(with = "as_code")]
        visitor: Visitor,
    },
    /// Behind the public link with this hash. It does not say whose tile it is.
    Linked { link: String },
}

/// What is sealed for somebody with whom a tile is shared.
#[derive(Serialize, Deserialize)]
struct ForViewer {
    /// The account's id, or the whole address of somebody on another server.
    o: String,
    w: TileName,
    u: String,
}

#[derive(Serialize, Deserialize)]
struct ForVisitor {
    o: String,
    w: TileName,
    v: String,
}

#[derive(Serialize, Deserialize)]
struct ForAnybody {
    h: String,
}

const SHARED: &str = "shared";
const PAGE: &str = "page";
const PUBLIC: &str = "public";

impl Boards {
    /// The address, which a page puts into a frame.
    #[must_use]
    pub fn address(&self, address: Address) -> String {
        let kit = &self.0.kit;
        let path = match address {
            Address::Own { tile, .. } if kit.settings.is_local() => format!("w/{}/{}/", tile.owner, tile.name),
            Address::Own { tile, view } => format!("w/{}/{}/?v={view}&t={}", tile.owner, tile.name, kit.ticket(&own(&tile, view))),
            Address::Shared { tile: TileId { owner, name }, viewer } => format!("s/{}/", kit.seal(SHARED, &ForViewer { o: owner.to_string(), w: name, u: viewer.to_string() })),
            Address::Elsewhere { tile: Tile { owner, name }, viewer } => format!("s/{}/", kit.seal(SHARED, &ForViewer { o: owner.to_string(), w: name, u: viewer.to_string() })),
            Address::OnPage { tile: TileId { owner, name }, visitor } => format!("v/{}/", kit.seal(PAGE, &ForVisitor { o: owner.to_string(), w: name, v: code(&visitor) })),
            Address::Linked { link } => format!("p/{}/", kit.seal(PUBLIC, &ForAnybody { h: link })),
        };
        format!("{}/{path}", kit.settings.tiles.as_str())
    }

    /// What was asked for at the origin of the tiles; `None` when this hub did not make that address, or it does not hold any
    /// more.
    #[must_use]
    pub fn addressed(&self, path: &str, query: &str) -> Option<Address> {
        let kit = &self.0.kit;
        let (kind, rest) = path.strip_prefix('/')?.strip_suffix('/')?.split_once('/')?;
        Some(match kind {
            "w" => {
                let (owner, name) = rest.split_once('/')?;
                let tile = TileId { owner: owner.into(), name: name.try_into().ok()? };
                if kit.settings.is_local() {
                    return (owner == LOCAL).then_some(Address::Own { tile, view: View::Draft });
                }
                let asked = |name| query.split('&').find_map(|part| part.split_once('=').filter(|(is, _)| *is == name)).map(|(_, value)| value);
                let view = View::named(asked("v")?)?;
                kit.admits(asked("t")?, &own(&tile, view)).then_some(Address::Own { tile, view })?
            }
            "s" => {
                let ForViewer { o, w: name, u } = kit.unseal(SHARED, rest)?;
                let viewer = u.into();
                if o.contains('@') {
                    return Some(Address::Elsewhere { tile: Tile { owner: Person::read(&o, &self.here_is()?)?, name }, viewer });
                }
                Address::Shared { tile: TileId { owner: o.into(), name }, viewer }
            }
            "v" => {
                let ForVisitor { o, w: name, v } = kit.unseal(PAGE, rest)?;
                Address::OnPage { tile: TileId { owner: o.into(), name }, visitor: visitor(&v)? }
            }
            "p" => {
                let ForAnybody { h: link } = kit.unseal(PUBLIC, rest)?;
                Address::Linked { link }
            }
            _ => return None,
        })
    }
}

/// What the ticket of an owner's address is for.
fn own(tile: &TileId, view: View) -> String {
    format!("widget\n{}\n{}\n{view}", tile.owner, tile.name)
}

/// A visitor in an address.
fn code(visitor: &Visitor) -> String {
    match visitor {
        Visitor::Anonymous => "a".to_owned(),
        Visitor::User { id } => format!("u:{id}"),
        Visitor::StandIn { lists } => format!("s:{}", lists.join(",")),
        Visitor::Link { hash } => format!("l:{hash}"),
    }
}

fn visitor(code: &str) -> Option<Visitor> {
    Some(match code.split_once(':') {
        None if code == "a" => Visitor::Anonymous,
        Some(("u", id)) => Visitor::User { id: id.to_owned() },
        Some(("s", lists)) => Visitor::StandIn { lists: lists.split(',').filter(|list| !list.is_empty()).map(str::to_owned).collect() },
        Some(("l", hash)) => Visitor::Link { hash: hash.to_owned() },
        _ => return None,
    })
}

/// A visitor in what is sealed.
mod as_code {
    use serde::de::Error as _;
    use serde::{Deserialize as _, Deserializer, Serialize as _, Serializer};
    use tilee_storage::Visitor;

    pub fn serialize<S: Serializer>(visitor: &Visitor, to: S) -> Result<S::Ok, S::Error> {
        super::code(visitor).serialize(to)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(from: D) -> Result<Visitor, D::Error> {
        super::visitor(&String::deserialize(from)?).ok_or_else(|| D::Error::custom("no visitor"))
    }
}
