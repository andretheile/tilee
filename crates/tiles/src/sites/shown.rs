//! A site's tile on a board.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use serde::Serialize;
use serde_json::Value;
use tilee_boards::{Part, Shown, To};
use tilee_kit::Answer;
use tilee_rules::names::TileName;
use tilee_rules::say;
use tilee_rules::snapshot::{Path, TileFile};

use super::kept::{Kept, Says, Which};

/// What the page is told of it besides where it is.
#[derive(Serialize)]
struct Site<'a> {
    name: &'a TileName,
    /// Its address for everybody, while everybody sees it.
    public: Option<&'a str>,
    /// Who published it, for the tile's menu.
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<Value>,
}

/// Says where the sites of an account's own tiles are, and which of them never came.
impl Part for Kept {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async {
            if shown.to == To::Document {
                return Ok(());
            }
            let board = Arc::clone(&shown.board);
            for (tile, about) in &board.tiles {
                let Some(name) = &about.manifest.site else { continue };
                let which = Which { account: Arc::clone(&shown.caller.account), view: shown.view, name: name.clone() };
                let index = self.find(&which).await?;
                if index.is_none() {
                    shown.problems.error(&Path::Tile(tile.clone(), TileFile::Manifest).to_string(), say!("problem.site_missing", name = &**name), "");
                }
                let published = Arc::clone(shown.published());
                let Some(fields) = shown.tiles.get_mut(&**tile) else { continue };
                let public = self.public(&which.account, published, name).await?.map(|public| public.address);
                let (mut url, mut version, mut from) = (String::new(), "-", None);
                if let Some(index) = &index {
                    (url, version, from) = (self.addresses().own(&which, &index.version), &index.version, Says::of(index)?.from);
                }
                fields.set("url", url);
                // The tile looks different as soon as its site does.
                fields.set("revision", &tilee_disk::sha256(format!("{}\n{version}", about.revision).as_bytes())[..12]);
                fields.set("site", Site { name, public: public.as_deref(), from });
            }
            Ok(())
        })
    }
}
