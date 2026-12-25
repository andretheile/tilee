//! What an account chooses for its page, and the hosts whose pages its tiles may show; and the list of all pages.

use std::ops::Deref;
use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::live::Event;
use tilee_kit::typed::{Body, get};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Routes, Who};
use tilee_rules::addresses::Handle;
use tilee_rules::manifest::Embed;
use tilee_rules::text::{code_points, first_units, trim};
use tilee_storage::pages::{ListedPage, Page};

use crate::tells::Again;
use crate::{Sharing, handle_of, news};

const BODY: usize = 16 * 1024;
const ABOUT: usize = 160;
/// The most hosts whose pages an account's tiles may show.
pub(crate) const HOSTS: usize = 20;

pub(super) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new().at("/api/me/page", Who::PERSON, get(page).put(choose).with_state(this())).at("/api/me/embed-hosts", Who::PERSON, get(hosts).put(allow).with_state(this())).at(
        "/api/explore",
        Who::STRANGERS,
        get(all).with_state(this()),
    )
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PageSettings")]
struct Settings {
    #[serde(flatten)]
    page: Page,
    url: String,
    /// Why the account cannot have a page.
    unavailable: Option<Unavailable>,
    /// The server has a list of pages.
    explore: bool,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
enum Unavailable {
    /// Its address leads to something of the server's own.
    ReservedHandle,
}

/// What somebody chose anew; the rest stays as it is.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "PageChosen")]
struct Chosen {
    enabled: Option<bool>,
    about: Option<About>,
    indexing: Option<bool>,
    background: Option<bool>,
    listed: Option<bool>,
}

/// What an account says of its page.
#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline, with = "String")]
pub(crate) struct About(String);

impl Deref for About {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for About {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        let text = trim(&text);
        if code_points(text) > ABOUT {
            return Err(format!("about may have at most {ABOUT} characters"));
        }
        if text.bytes().any(|byte| byte.is_ascii_control()) {
            return Err("about may not contain control characters or line breaks".to_owned());
        }
        Ok(Self(text.to_owned()))
    }
}

/// Whether the address with this handle leads to something of the server's own, and so to no page.
fn is_reserved(handle: &str) -> bool {
    Handle::try_from(handle).map_or(true, |handle| handle.is_reserved())
}

impl Sharing {
    fn has_pages(&self) -> Answer<()> {
        if self.kit.settings.pages { Ok(()) } else { Err(Refusal::conflict("pages_off", "this server has no pages (PAGES is off)")) }
    }

    fn settings(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Settings> {
        let handle = handle_of(everyone, account)?;
        let unavailable = is_reserved(&handle).then_some(Unavailable::ReservedHandle);
        Ok(Settings { page: everyone.page(account)?, url: format!("{}/{handle}", self.kit.settings.origin), unavailable, explore: self.explore })
    }
}

async fn page(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Settings>> {
    this.has_pages()?;
    let sharing = Arc::clone(&this);
    Ok(Json(this.kit.look_at_all(move |everyone| sharing.settings(everyone, &caller.account)).await?))
}

async fn choose(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Chosen>) -> Answer<Json<Settings>> {
    this.has_pages()?;
    let chosen = sent.json(BODY).await?;
    let (sharing, owner) = (Arc::clone(&this), Arc::clone(&caller.account));
    let settings = this.write(&caller, &caller.account, move |everyone, _, tells| {
        let was = everyone.page(&owner)?;
        let page = Page {
            enabled: chosen.enabled.unwrap_or(was.enabled),
            about: chosen.about.map_or(was.about, |About(about)| about),
            indexing: chosen.indexing.unwrap_or(was.indexing),
            background: chosen.background.unwrap_or(was.background),
            listed: chosen.listed.unwrap_or(was.listed),
        };
        let handle = handle_of(everyone, &owner)?;
        if page.enabled && is_reserved(&handle) {
            let why = format!("\"/{handle}\" is a path of this board, so this account cannot have a page there; ask an administrator");
            return Err(Refusal::conflict("reserved_handle", why));
        }
        let on_page: Vec<String> = everyone.audiences(&owner)?.into_iter().filter(|(_, audience)| audience.page).map(|(tile, _)| tile).collect();
        let see = || sharing.viewers_of(everyone, &owner, on_page.iter().map(String::as_str));
        tells.again(Again::Shared, see()?);
        everyone.set_page(&owner, &page)?;
        tells.again(Again::Shared, see()?);
        if was.enabled != page.enabled {
            // Who had a tile from the page alone has it no longer.
            news::follow(everyone, &owner)?;
        }
        if page.enabled {
            tells.page();
        } else {
            tells.page_ended();
        }
        tells.event(&owner, Event::changed("page"));
        sharing.settings(everyone, &owner)
    });
    Ok(Json(settings.await?))
}

#[derive(Serialize, JsonSchema)]
struct ListedPages {
    pages: Vec<ListedPage>,
}

async fn all(State(this): State<Arc<Sharing>>) -> Answer<Json<ListedPages>> {
    if !this.explore || !this.kit.settings.pages {
        return Err(Refusal::missing("not_found", "no endpoint GET /api/explore"));
    }
    Ok(Json(ListedPages { pages: this.kit.look_at_all(|everyone| Ok(everyone.listed_pages()?)).await? }))
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[schemars(rename = "EmbedHosts")]
struct Hosts {
    hosts: Vec<String>,
}

async fn hosts(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Hosts>> {
    Ok(Json(Hosts { hosts: this.kit.look_at_all(move |everyone| Ok(everyone.hosts(&caller.account)?)).await? }))
}

async fn allow(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Hosts>) -> Answer<Json<Hosts>> {
    let Hosts { hosts: typed } = sent.json(BODY).await?;
    if typed.len() > HOSTS {
        return Err(Refusal::invalid("invalid_body", format!("hosts: at most {HOSTS} hosts")));
    }
    let no_host =
        |typed: &String| Refusal::invalid("invalid_host", format!("\"{}\" is not a host name such as \"example.org\" or \"example.org:8443\"", first_units(trim(typed), 80)));
    let hosts = typed.iter().map(|typed| Embed::typed_host(typed).ok_or_else(|| no_host(typed))).collect::<Answer<Vec<_>>>()?;
    let (sharing, owner) = (Arc::clone(&this), Arc::clone(&caller.account));
    let allowed = this.write(&caller, &caller.account, move |everyone, board, tells| {
        everyone.set_hosts(&owner, &hosts)?;
        let embeds = board.tiles.iter().filter(|(_, tile)| tile.manifest.embed.is_some()).map(|(name, _)| &**name);
        tells.again(Again::Shared, sharing.viewers_of(everyone, &owner, embeds)?);
        tells.page();
        tells.event(&owner, Event::changed("board"));
        Ok(Hosts { hosts: everyone.hosts(&owner)? })
    });
    Ok(Json(allowed.await?))
}
