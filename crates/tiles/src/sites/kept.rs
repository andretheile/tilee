//! The sites that the hub has, on its disk.

use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Value, json};
use tilee_boards::{Board, View};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal};
use tilee_rules::names::TileName;
use tilee_rules::site::SITES_MAX;
use tilee_sites::{Head, Index, NewSite, Replaced, Site};
use tilee_storage::Visitor;

use super::address::Addresses;
use super::upload::Upload;

/// Which site of whom.
#[derive(Clone, Debug)]
pub struct Which {
    pub account: Arc<str>,
    pub view: View,
    pub name: TileName,
}

/// Clones are the same sites. An index is read from the disk for each question, so nothing of it is in memory that a
/// change or a deleted account would have to take back.
#[derive(Clone)]
pub struct Kept(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    files: tilee_sites::Sites,
    addresses: Addresses,
}

/// A site that everybody sees.
pub struct Public {
    pub index: Index,
    pub address: String,
    /// Whether search engines may have it, as with its owner's page.
    pub indexed: bool,
}

/// What `site.json` says that matters once the site is here.
#[derive(Deserialize)]
pub struct Says {
    pub entry: String,
    /// Who published it, when it came from outside.
    pub from: Option<Value>,
}

impl Which {
    fn site(&self) -> Site<'_> {
        Site { account: &self.account, view: self.view.name(), name: &self.name }
    }
}

impl Says {
    pub fn of(index: &Index) -> Answer<Self> {
        Ok(serde_json::from_str(index.manifest.get())?)
    }
}

impl Kept {
    pub fn new(kit: &Arc<Kit>) -> Self {
        Self(Arc::new(Inner { kit: Arc::clone(kit), files: tilee_sites::Sites::new(&kit.settings.data_dir), addresses: Addresses::of(kit) }))
    }

    pub fn addresses(&self) -> &Addresses {
        &self.0.addresses
    }

    pub async fn find(&self, which: &Which) -> Answer<Option<Index>> {
        let (kept, of) = (self.clone(), which.clone());
        if let Some(index) = aside(move || kept.0.files.index(&of.site()).map_err(broken)).await? {
            return Ok(Some(index));
        }
        // While a site is replaced there is none for a moment, and for longer if the hub was stopped just then. In its turn
        // among the changes it is there, or there is none.
        let (kept, of) = (self.clone(), which.clone());
        self.0.kit.look(&which.account, move |_| Ok(kept.all(&of.account, of.view)?.remove(&*of.name))).await
    }

    /// A site of an account whose published board this is, if everybody sees it: the account's page is shown, and a tile
    /// with the site is on it. That can end at any moment, so it is asked every time.
    pub async fn public(&self, owner: &Arc<str>, published: Arc<Board>, name: &TileName) -> Answer<Option<Public>> {
        let (whose, of) = (Arc::clone(owner), name.clone());
        let look = self.0.kit.look_at_all(move |everyone| {
            if !is_on_the_page(everyone, &whose, &published, &of)? {
                return Ok(None);
            }
            Ok(everyone.handle(&whose)?.zip(Some(everyone.page(&whose)?.indexing)))
        });
        let Some((handle, indexed)) = look.await? else { return Ok(None) };
        let index = self.find(&Which { account: Arc::clone(owner), view: View::Published, name: name.clone() }).await?;
        Ok(index.map(|index| Public { index, address: self.0.addresses.public(&handle, name), indexed }))
    }

    /// Where a file of this version of a site is, for one that its index names.
    pub fn file(&self, which: &Which, version: &str, path: &str) -> Answer<PathBuf> {
        self.0.files.file(&which.site(), version, path).map_err(broken)
    }

    /// Writes a site beside the one in use, for [`Self::put`].
    pub fn write(&self, which: &Which, upload: &Upload<'_>) -> Answer<NewSite> {
        let (now, manifest) = (self.0.kit.clock.now().to_string(), serde_json::to_string(&upload.manifest)?);
        let head = Head { commit: upload.commit.as_deref(), hash: &upload.hash, manifest: &manifest, uploaded_at: &now };
        self.0.files.write(&which.site(), &head, upload.files.iter().map(|(path, bytes)| (path.as_str(), *bytes))).map_err(broken)
    }

    /// Puts a site in its place, whole or not at all.
    pub async fn put(&self, caller: &Caller, which: &Which, new: NewSite) -> Answer<()> {
        let (kept, of) = (self.clone(), which.clone());
        let puts = self.0.kit.change_as(caller, move |own| {
            let there = kept.all(&of.account, of.view)?;
            if there.len() >= SITES_MAX && !there.contains_key(&*of.name) {
                return Err(Refusal::conflict("too_many_sites", format!("an account has at most {SITES_MAX} sites")));
            }
            let replaced = new.put_in_place()?;
            own.after(move || kept.tell(&of));
            Ok(replaced)
        });
        self.clear_away(which, puts.await?).await;
        Ok(())
    }

    pub async fn remove(&self, caller: &Caller, which: &Which) -> Answer<()> {
        let (kept, of) = (self.clone(), which.clone());
        let takes = self.0.kit.change_as(caller, move |own| {
            let taken = kept.0.files.remove(&of.site()).map_err(broken)?;
            if taken.is_some() {
                own.after(move || kept.tell(&of));
            }
            Ok(taken)
        });
        if let Some(taken) = takes.await? {
            self.clear_away(which, taken).await;
        }
        Ok(())
    }

    /// All of an account's sites in both views, by their names.
    pub async fn of(&self, account: &Arc<str>) -> Answer<[(View, BTreeMap<String, Index>); 2]> {
        let (kept, of) = (self.clone(), Arc::clone(account));
        let [draft, published] = View::BOTH;
        self.0.kit.look(account, move |_| Ok([(draft, kept.all(&of, draft)?), (published, kept.all(&of, published)?)])).await
    }

    /// The same in one view, for a step on the account's own thread, where no change comes between.
    fn all(&self, account: &str, view: View) -> Answer<BTreeMap<String, Index>> {
        let mut all = BTreeMap::new();
        for name in self.0.files.names(account, view.name()).map_err(broken)? {
            if let Some(index) = self.0.files.index(&Site { account, view: view.name(), name: &name }).map_err(broken)? {
                all.insert(name, index);
            }
        }
        Ok(all)
    }

    /// Has the pages that show a site look at it again.
    fn tell(&self, Which { account, view, .. }: &Which) {
        let live = &self.0.kit.live;
        live.tell(&Topic::Account(Arc::clone(account)), &Event::new("board", &json!({ "view": view })));
        if *view == View::Published {
            live.tell(&Topic::Page(Arc::clone(account)), &Event::changed("page"));
        }
    }

    /// Removes what is in use no longer. If that fails now, it goes with a later change.
    async fn clear_away(&self, which: &Which, old: Replaced) {
        if let Err(error) = aside(move || Ok(old.remove()?)).await {
            self.0.kit.log.warn("sites.replaced-left", &[("account", &format_args!("@{}", which.account)), ("site", &which.name), ("error", &error)]);
        }
    }
}

/// Whether one of the tiles that an account has on its page shows this site.
fn is_on_the_page(everyone: &Everyone<'_>, owner: &str, published: &Arc<Board>, site: &TileName) -> Answer<bool> {
    if !everyone.page_is_shown(owner)? {
        return Ok(false);
    }
    for (name, tile) in &published.tiles {
        // A site is seen by others in no other way than on the page.
        if tile.manifest.site.as_ref() == Some(site) && published.seen(everyone, &Visitor::Anonymous, owner, name)?.is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}

fn broken(error: impl std::fmt::Display) -> Refusal {
    Refusal::broken(io::Error::other(format!("{error:#}")))
}

/// Does what takes long beside the threads that answer.
async fn aside<T: Send + 'static>(work: impl FnOnce() -> Answer<T> + Send + 'static) -> Answer<T> {
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|error| Err(Refusal::broken(error)))
}
