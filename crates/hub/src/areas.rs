//! The areas of the hub, put together. No other place knows them all.

use std::sync::Arc;

use axum::Router;
use axum::routing::{any, get};
use serde_json::json;
use tilee_boards::{Boards, View};
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_day::Day;
use tilee_gallery::Gallery;
use tilee_kit::archive::Archive;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Commands, Kit, Refusal, Routes, Who};
use tilee_mail::Post;
use tilee_model::Models;
use tilee_net::Net;
use tilee_rules::Language;
use tilee_rules::board::Board as Layout;
use tilee_scripts::Scripts;
use tilee_sharing::Sharing;
use tilee_talk::Talks;
use tilee_tiles::Tiles;
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;

use crate::for_apps::ForApps;
use crate::page::{Page, SaysBuild};
use crate::scripts::{SaysMissing, read_boards};
use crate::{archive, itself, monitoring};

/// What the areas have for those outside.
pub(crate) struct Areas {
    /// At the page's address.
    pub routes: Routes,
    /// At the address of the tiles.
    pub tiles: Router,
    /// Whether a site has this name for a host, under which the tiles' port answers too.
    pub is_site: Box<dyn Fn(&str) -> bool + Send + Sync>,
    /// What the page's document needs to know of whoever opens it.
    pub boards: Boards,
    pub sharing: Arc<Sharing>,
    pub workspaces: Workspaces,
}

impl Areas {
    /// Makes each area with those that it builds on, in the order in which they do.
    pub fn make(kit: &Arc<Kit>, env: &Env, net: &Net, page: &Arc<Page>) -> Result<Self, Wrong> {
        let post = Post::open(kit, env, net)?;
        let channels = Channels::open(kit, env, net, &post)?;
        let workspaces = Workspaces::new(kit, env, &post)?;
        let of_workspaces = workspaces.clone();
        channels.lists(move |asker| of_workspaces.clone().notices(asker));
        let boards = Boards::new(kit, env, &workspaces)?;
        boards.adds(SaysBuild::new(page, kit));
        let scripts = Scripts::new(kit, env, net.clone())?;
        boards.adds(SaysMissing(scripts.clone()));
        read_boards(kit, &boards, &scripts);
        let of_boards = boards.clone();
        channels.titles(move |account, tile, language| title(of_boards.clone(), account, tile, language));
        let workbench = Arc::new(Workbench::new(kit, env, &channels, &workspaces, &boards)?);
        let models = Models::read(kit, env, net)?;
        let says_build = SaysBuild::new(page, kit);
        let chat = Chat::new(kit, &workspaces, &boards, &channels, &workbench, Some(models.clone()));
        let of_chat = chat.clone();
        let talks = Talks::new(kit, models.clone(), Box::new(move |stream| says_build.greets(stream)), Box::new(move |own, run| of_chat.is_for_the_board(own, run)));
        if let Some(tools) = tilee_apps::tools_at(env, &kit.settings)? {
            chat.keeps_from(tools);
        }
        let gallery = Gallery::new(env, &tilee_gallery::On { kit, net, channels: &channels, workspaces: &workspaces, boards: &boards, workbench: &workbench, chat: &chat })?;
        let tiles = Arc::new(Tiles::new(env, &tilee_tiles::On { kit, channels: &channels, boards: &boards, chat: &chat, scripts: &scripts, gallery: &gallery })?);
        // Before the sharing, which looks up on a board what an entry of Today names of others.
        let day = Day::new(kit, &channels, &boards, &workspaces, &workbench, &chat);
        let says_build = SaysBuild::new(page, kit);
        let greets = Box::new(move |stream| says_build.greets(stream));
        let on = tilee_sharing::On {
            kit,
            net,
            workspaces: &workspaces,
            boards: &boards,
            channels: &channels,
            workbench: &workbench,
            chat: &chat,
            gallery: &gallery,
            tiles: &tiles,
            day: &day,
            greets,
        };
        let sharing = Sharing::new(env, on)?;
        let areas = [
            channels.routes(),
            workspaces.routes(),
            boards.routes(),
            workbench.routes(),
            chat.routes(),
            talks.routes(),
            gallery.routes(),
            tiles.routes(),
            day.routes(),
            sharing.routes(),
            tilee_speech::routes(kit, env, net)?,
            tilee_entry::routes(
                env,
                tilee_entry::On { kit, net, post: &post, channels: &channels, workspaces: &workspaces, boards: &boards, models: &models, chat: &chat, day: &day },
            )?,
        ];
        let board = areas.into_iter().fold(health(env)?, Routes::and);
        let on = tilee_apps::On { kit, net, boards: &boards, assistant: Arc::new(ForApps::new(kit, chat)), is_site: Box::new(tiles.is_name_of_a_site()), board: &board };
        let apps = tilee_apps::routes(env, on)?;
        Ok(Self { routes: board.and(apps), tiles: tiles.serve(Routes::new()), is_site: Box::new(tiles.is_host_of_a_site()), boards, sharing, workspaces })
    }
}

/// What an operator can have done on the server. `net` is the way out to other machines.
pub(crate) fn commands(env: &Env, net: &Net) -> Commands {
    monitoring::commands()
        .and(itself::commands(env))
        .and(archive::commands())
        .and(tilee_entry::commands(net))
        .and(tilee_workspaces::commands())
        .and(tilee_boards::commands())
        .and(tilee_chat::commands())
        .and(tilee_gallery::commands())
        .and(tilee_tiles::commands())
        .and(tilee_sharing::commands())
        .and(tilee_model::commands())
        .and(tilee_mail::commands(net))
}

/// What the areas have in an account's archive.
pub(crate) fn archive() -> Archive {
    let of_people = tilee_channels::archive().and(tilee_boards::archive()).and(tilee_chat::archive());
    of_people.and(tilee_tiles::archive()).and(tilee_day::archive()).and(tilee_sharing::archive()).and(tilee_workbench::archive()).and(tilee_talk::archive())
}

/// What a tile of an account is called on its board, or the board itself when somebody gave it a title.
async fn title(boards: Boards, account: Arc<str>, tile: Option<String>, language: Language) -> Answer<Option<String>> {
    let board = boards.board(&account, View::Draft).await?;
    Ok(match tile {
        Some(tile) => board.tiles.get(&tile[..]).map(|tile| tile.manifest.title_in(language).to_owned()),
        None => Some(board.layout.title.clone()).filter(|title| *title != Layout::default().title),
    })
}

/// Whoever starts a hub, or looks after it, asks whether it answers and which build it is.
fn health(env: &Env) -> Result<Routes, Wrong> {
    let healthy = match env.get("REVISION") {
        Some(revision) if is_commit(revision) => json!({ "ok": true, "revision": revision }),
        Some(other) => return Err(Wrong(format!("REVISION must be the whole id of a commit (40 or 64 hexadecimal digits), got \"{other:.80}\""))),
        None => json!({ "ok": true }),
    };
    // The provisioners have a socket of their own.
    let elsewhere = || any(async |method: axum::http::Method, uri: axum::http::Uri| Refusal::missing("not_found", format!("no endpoint {method} {}", uri.path())));
    Ok(Routes::new().at("/api/health", Who::SERVICE, get(async move || axum::Json(healthy))).at("/api/provisioner", Who::SERVICE, elsewhere()).at(
        "/api/provisioner/{*rest}",
        Who::SERVICE,
        elsewhere(),
    ))
}

fn is_commit(text: &str) -> bool {
    matches!(text.len(), 40 | 64) && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}
