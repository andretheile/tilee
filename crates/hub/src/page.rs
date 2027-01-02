//! The page: one document for every address that is no file and nothing of the API, filled for whoever opens it.
//!
//! The browser is told with it what the page may load, and that is different for each: beside the tiles' own address it is
//! exactly the hosts that the tiles on it embed. The page finds them in the document too (`board-frame-hosts`), so it knows
//! when it needs another one, and loads itself again.
//!
//! On a server without boards every document but somebody's page or link is the plain chat's, the settings and the sign-in
//! too, and says so (`boards`).

mod search_engines;

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Query, Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde_json::json;
use tilee_boards::{Boards, Part};
use tilee_kit::clients::Client;
use tilee_kit::live::{Event, Stream};
use tilee_kit::settings::{Env, Settings, Wrong};
use tilee_kit::{Answer, Caller, Kit, Routes, Who};
use tilee_rules::addresses::Handle;
use tilee_rules::hash::sha256;
use tilee_sharing::{Document as Shown, Sharing};
use tilee_web::{Build, Document};

use search_engines::{Leave, SITEMAP};

const ROBOTS: HeaderName = HeaderName::from_static("x-robots-tag");
/// Where the plain chat begins.
const CHAT: &str = "/chat";

pub(crate) struct Page {
    build: Build,
    settings: Settings,
    /// For search engines to show the hub's own pages.
    leave: Option<Leave>,
}

/// What a document shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shows<'a> {
    /// An account's page, by its handle.
    Page(&'a str),
    /// What a public link leads to, by its secret.
    Link(&'a str),
    /// A person's conversations with the server's model, which have nothing of their board.
    Chat,
    /// The board, and all else that is for who is signed in.
    App,
}

impl<'a> Shows<'a> {
    fn at(path: &'a str) -> Self {
        let place = path.strip_prefix('/').unwrap_or_default();
        let place = place.strip_suffix('/').unwrap_or(place);
        let is_secret = |text: &&str| (1..=100).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
        match place.strip_prefix("p/").filter(is_secret) {
            Some(secret) => Self::Link(secret),
            None if place == "chat" || place.starts_with("chat/") => Self::Chat,
            None if Handle::try_from(place).is_ok_and(|handle| !handle.is_reserved()) => Self::Page(place),
            None => Self::App,
        }
    }
}

impl Page {
    pub fn read(env: &Env, settings: &Settings) -> Result<Arc<Self>, Wrong> {
        let folder = env.folder("SHELL_DIST_DIR", "shell/dist")?;
        let manifests = [manifest(&settings.name, &folder), chat_manifest(settings, &folder)];
        let mut build = Build::new(folder);
        for (path, manifest) in ["/manifest.webmanifest", "/chat.webmanifest"].into_iter().zip(manifests) {
            build = build.and(path, "application/manifest+json", manifest);
        }
        let leave = Leave::read(env, settings)?;
        if let Some(leave) = &leave {
            build = build.and("/robots.txt", "text/plain; charset=utf-8", leave.robots()).and(SITEMAP, "application/xml", leave.sitemap());
        }
        Ok(Arc::new(Self { build, settings: settings.clone(), leave }))
    }

    /// The hub's own routes with the page around them. A file of the build is answered before anything asks who somebody
    /// is: it is the same for everybody.
    pub fn around(self: &Arc<Self>, routes: Routes, boards: &Boards, sharing: &Arc<Sharing>, kit: &Arc<Kit>) -> Router {
        let filled = State(Filled { page: Arc::clone(self), boards: boards.clone(), sharing: Arc::clone(sharing), kit: Arc::clone(kit) });
        // What a link leads to is found by trying secrets, so strangers ask for it only so often.
        let page = Routes::new()
            .at("/p/{*rest}", Who::STRANGERS, get(document).with_state(filled.0.clone()))
            .otherwise(Who::ANYBODY, move |caller: Option<Caller>, client: Client, asked: Asked, uri: Uri| document(filled, caller, client, asked, uri));
        routes.and(page).serve(kit).layer(from_fn_with_state(Arc::clone(self), file))
    }

    /// The headers of all that is the page's, which is not for search engines but where somebody says so.
    fn headers(&self, frames: &BTreeSet<String>) -> HeaderMap {
        let mut headers = HeaderMap::new();
        if let Ok(policy) = HeaderValue::try_from(self.policy(frames)) {
            headers.insert(header::CONTENT_SECURITY_POLICY, policy);
        }
        headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
        headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
        headers.insert(ROBOTS, HeaderValue::from_static("noindex, nofollow"));
        headers
    }

    /// The page loads nothing from anybody else, and the browser sees to that.
    fn policy(&self, frames: &BTreeSet<String>) -> String {
        let tiles = &self.settings.tiles;
        let frames: String = frames.iter().map(|host| format!(" https://{host}")).collect();
        [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            // The picture behind a board is at the tiles' address.
            &format!("img-src 'self' data: {tiles}"),
            "font-src 'self' data:",
            "connect-src 'self'",
            &format!("frame-src {tiles}{frames}"),
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-ancestors 'none'",
        ]
        .join("; ")
    }
}

async fn file(State(page): State<Arc<Page>>, request: Request, next: Next) -> Response {
    let (head, body) = request.into_parts();
    match page.build.file(&head, &page.headers(&BTreeSet::new())).await {
        Some(file) => file,
        None => next.run(Request::from_parts(head, body)).await,
    }
}

/// Says to every page that connects which page is served now. One that was loaded from another build asks its person to load
/// it again.
pub(crate) struct SaysBuild {
    page: Arc<Page>,
    kit: Arc<Kit>,
}

impl SaysBuild {
    pub fn new(page: &Arc<Page>, kit: &Arc<Kit>) -> Self {
        Self { page: Arc::clone(page), kit: Arc::clone(kit) }
    }

    pub fn greets(&self, stream: Stream) -> Stream {
        let (page, line) = (Arc::clone(&self.page), stream.line());
        self.kit.work.begin(async move {
            // While there is no page there is nothing to say.
            if let Ok(Some(Document { build, .. })) = page.build.document().await {
                line.tell(&Event::new("build", &json!({ "id": build })));
            }
        });
        stream
    }
}

impl Part for SaysBuild {
    fn opens(&self, _: &Caller, stream: Stream) -> Stream {
        self.greets(stream)
    }
}

/// What a document is filled with.
#[derive(Clone)]
struct Filled {
    page: Arc<Page>,
    boards: Boards,
    sharing: Arc<Sharing>,
    kit: Arc<Kit>,
}

type Asked = Query<HashMap<String, String>>;

async fn document(State(Filled { page, boards, sharing, kit }): State<Filled>, caller: Option<Caller>, client: Client, Query(asked): Asked, uri: Uri) -> Answer<Response> {
    // Signed in, the addresses of the hub's own pages are a person's board and their gallery.
    let is_visitor = caller.as_ref().is_none_or(|caller| caller.person().is_none());
    let own = page.leave.as_ref().filter(|_| is_visitor).and_then(|leave| leave.page(uri.path()));
    let kept_by_nobody = [(header::CACHE_CONTROL, "no-store")];
    let name = uri.path().trim_end_matches('/').rsplit('/').next().unwrap_or_default();
    // What has a file's name and is none is not found: a page that was built anew has other files.
    if name.rfind('.').is_some_and(|at| at > 0) {
        return Ok((StatusCode::NOT_FOUND, page.headers(&BTreeSet::new()), kept_by_nobody, "Not found").into_response());
    }
    // With a question in it somebody comes back from another service, and the page has to read that.
    if !page.settings.boards && uri.path() == "/" && uri.query().is_none_or(str::is_empty) {
        return Ok((StatusCode::SEE_OTHER, page.headers(&BTreeSet::new()), kept_by_nobody, [(header::LOCATION, CHAT)]).into_response());
    }
    let shows = match Shows::at(uri.path()) {
        Shows::App if !page.settings.boards => Shows::Chat,
        shows => shows,
    };
    if matches!(shows, Shows::Page(_)) {
        kit.count_stranger(client)?;
    }
    let Some(document) = page.build.document().await? else {
        let missing = format!("The page is not built yet ({}). Run \"pnpm build\".", page.build.folder().display());
        return Ok((StatusCode::SERVICE_UNAVAILABLE, page.headers(&BTreeSet::new()), kept_by_nobody, missing).into_response());
    };
    let Shown { frames, is_findable } = match (shows, caller) {
        (Shows::Page(handle), caller) => sharing.page_document(handle, caller.as_ref(), asked.get("as").map(String::as_str)).await?,
        (Shows::Link(secret), _) => sharing.link_document(secret).await?,
        (Shows::App, Some(caller)) if caller.person().is_some() => Shown { frames: boards.frames(caller).await?, is_findable: false },
        (Shows::App | Shows::Chat, _) => Shown { is_findable: own.is_some(), ..Shown::default() },
    };
    let mut headers = page.headers(&frames);
    if is_findable {
        headers.remove(ROBOTS);
    }
    let mut html = fill(&document, &page.settings, shows, &frames, is_findable);
    if let Some(own) = own {
        html = own.written_into(&html);
    }
    Ok((headers, kept_by_nobody, axum::response::Html(html)).into_response())
}

/// The document as `shell/index.html` has it, with what only the hub knows.
fn fill(Document { html, build }: &Document, settings: &Settings, shows: Shows<'_>, frames: &BTreeSet<String>, is_findable: bool) -> String {
    let name = &settings.name;
    let frames: Vec<&str> = frames.iter().map(String::as_str).collect();
    let mut metas = format!("<head>\n    <meta name=\"board-frame-hosts\" content=\"{}\" />\n    <meta name=\"page-build\" content=\"{build}\" />", frames.join(" "));
    if !settings.boards {
        metas.push_str("\n    <meta name=\"boards\" content=\"off\" />");
    }
    let html = html.replacen("<head>", &metas, 1);
    let html = if is_findable { change_tag(&html, r#"<meta name="robots" "#, r#"<meta name="robots" content="all" />"#) } else { html };
    let title = r#"<meta name="apple-mobile-web-app-title" "#;
    let (manifest, called) = (r#"<link rel="manifest" "#, |name: &str| format!("{title}content=\"{}\" />", escaped(name)));
    match shows {
        // Something of one person's for anyone: on a phone's home screen it opens that again, under its own name.
        Shows::Page(_) | Shows::Link(_) => change_tag(&change_tag(&html, title, ""), manifest, ""),
        Shows::App => change_tag(&html, title, &called(name)),
        // It is an app of its own on a phone's home screen.
        Shows::Chat => [
            (title, &called(&chat_name(settings))[..]),
            (manifest, r#"<link rel="manifest" href="/chat.webmanifest" />"#),
            (r#"<link rel="icon" "#, r#"<link rel="icon" type="image/svg+xml" href="/chat.svg" />"#),
            (r#"<link rel="apple-touch-icon" "#, r#"<link rel="apple-touch-icon" href="/chat-touch-icon.png" />"#),
        ]
        .into_iter()
        .fold(html, |html, (begins, with)| change_tag(&html, begins, with)),
    }
}

/// Puts `with` in the place of the tag that begins so.
fn change_tag(html: &str, begins: &str, with: &str) -> String {
    replace(html, begins, ">", with)
}

/// Puts `with` in the place of what begins and ends so. If that is nothing, the line goes too.
fn replace(html: &str, begins: &str, ends: &str, with: &str) -> String {
    let Some(from) = html.find(begins) else { return html.to_owned() };
    let Some(length) = html[from..].find(ends) else { return html.to_owned() };
    let (mut before, after) = (&html[..from], &html[from + length + ends.len()..]);
    if with.is_empty() {
        before = before.trim_end();
    }
    [before, with, after].concat()
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

/// What the plain chat is called on a home screen, which may have the board too.
fn chat_name(Settings { name, boards, .. }: &Settings) -> String {
    if *boards { format!("{name} Chat") } else { name.clone() }
}

/// What a phone or a browser needs to install the page as an app, the same for everybody. It begins at the board and not
/// where it was installed, which may be a link that works once.
fn manifest(name: &str, build: &Path) -> String {
    app(name, "/", "/", "icon", build)
}

/// The same for the plain chat. Whatever is not a conversation is outside of it, such as the board. Without boards there is
/// nothing beside it, and its settings are its own.
fn chat_manifest(settings: &Settings, build: &Path) -> String {
    app(&chat_name(settings), CHAT, if settings.boards { CHAT } else { "/" }, "chat-icon", build)
}

/// An app that begins at `at` and has all that is below `scope`, with its icons in the two sizes.
///
/// Each icon's address changes with what it shows: by that alone a browser sees that an app it installed has a new one.
fn app(name: &str, at: &str, scope: &str, icons: &str, build: &Path) -> String {
    let icon = |size: u32, purpose: &str| {
        let file = format!("{icons}-{size}.png");
        let shows = std::fs::read(build.join(&file)).map(|picture| format!("?{}", &sha256(picture)[..8])).unwrap_or_default();
        json!({ "src": format!("/{file}{shows}"), "sizes": format!("{size}x{size}"), "type": "image/png", "purpose": purpose })
    };
    // The light ground of the page, as in shell/index.html.
    let ground = "#e4e8eb";
    json!({
        "name": name,
        "short_name": name,
        // Which app it is, whatever its first address may be one day: a device's notifications hang on it.
        "id": at,
        "start_url": at,
        "scope": scope,
        "display": "standalone",
        "background_color": ground,
        "theme_color": ground,
        "icons": [icon(192, "any"), icon(192, "maskable"), icon(512, "any"), icon(512, "maskable")],
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(name: &str) -> Settings {
        Settings::read(&[("APP_NAME", name)].into_iter().collect()).unwrap()
    }

    #[test]
    fn a_page_and_a_link_are_somebodys_and_the_rest_is_the_app() {
        for (path, shows) in [("/ann", Shows::Page("ann")), ("/ann/", Shows::Page("ann")), ("/p/aB_-1", Shows::Link("aB_-1")), ("/p/a/", Shows::Link("a"))] {
            assert_eq!(Shows::at(path), shows);
        }
        for path in ["/chat", "/chat/", "/chat/0a1b2c3d"] {
            assert_eq!(Shows::at(path), Shows::Chat, "{path}");
        }
        for path in ["/", "/settings", "/ab", "/Ann", "/ann/x", "/p/", "/p/a/b", "/p/a%20b", "/invite/aB1", "/chats/x"] {
            assert_eq!(Shows::at(path), Shows::App, "{path}");
        }
    }

    #[test]
    fn a_document_says_what_only_the_hub_knows() {
        let html = concat!(
            "<html>\n  <head>\n    <meta charset=\"utf-8\" />\n    <meta name=\"robots\" content=\"noindex, nofollow\" />\n    <link rel=\"manifest\" href=\"/manifest.webmanifest\" />\n",
            "    <meta name=\"apple-mobile-web-app-title\" content=\"Tilee\" />\n    <title>Tilee</title>\n  </head>\n"
        );
        let document = Document { html: html.into(), build: "aB1".into() };
        let frames = ["a.example", "b.example:8443"].map(str::to_owned).into();
        assert_eq!(
            fill(&document, &settings("Ann's \"<board>\""), Shows::App, &frames, false),
            concat!(
                "<html>\n  <head>\n    <meta name=\"board-frame-hosts\" content=\"a.example b.example:8443\" />\n    <meta name=\"page-build\" content=\"aB1\" />\n",
                "    <meta charset=\"utf-8\" />\n    <meta name=\"robots\" content=\"noindex, nofollow\" />\n    <link rel=\"manifest\" href=\"/manifest.webmanifest\" />\n",
                "    <meta name=\"apple-mobile-web-app-title\" content=\"Ann's &quot;&lt;board&gt;&quot;\" />\n    <title>Tilee</title>\n  </head>\n"
            )
        );
        assert_eq!(
            fill(&document, &settings("Tilee"), Shows::Page("ann"), &BTreeSet::new(), true),
            concat!(
                "<html>\n  <head>\n    <meta name=\"board-frame-hosts\" content=\"\" />\n    <meta name=\"page-build\" content=\"aB1\" />\n",
                "    <meta charset=\"utf-8\" />\n    <meta name=\"robots\" content=\"all\" />\n    <title>Tilee</title>\n  </head>\n"
            )
        );
    }

    #[test]
    fn the_page_itself_has_what_is_filled() {
        let html = include_str!("../../../shell/index.html");
        let document = Document { html: html.into(), build: "aB1".into() };
        let boards = settings("Boards");
        let (app, one) = (fill(&document, &boards, Shows::App, &BTreeSet::new(), false), fill(&document, &boards, Shows::Link("a"), &BTreeSet::new(), true));
        assert!(app.contains(r#"<meta name="apple-mobile-web-app-title" content="Boards" />"#) && app.contains(r#"rel="manifest""#));
        assert!(!one.contains("apple-mobile-web-app-title\" content") && !one.contains(r#"rel="manifest""#));
        assert!(app.contains(r#"<meta name="robots" content="noindex, nofollow" />"#) && one.contains(r#"<meta name="robots" content="all" />"#));
        assert!(app.contains(r#"name="page-build" content="aB1""#));
        let chat = fill(&document, &boards, Shows::Chat, &BTreeSet::new(), false);
        for has in [r#"title" content="Boards Chat""#, r#"rel="manifest" href="/chat.webmanifest""#, r#"href="/chat.svg""#, r#"href="/chat-touch-icon.png""#] {
            assert!(chat.contains(has), "{has}");
        }
        assert!(!chat.contains("/favicon.svg") && !chat.contains("/manifest.webmanifest") && !chat.contains("/apple-touch-icon.png"));
        assert!(!chat.contains(r#"name="boards""#));
        // Without boards it is all there is, and has the server's own name.
        let alone = Settings { boards: false, ..boards };
        let chat = fill(&document, &alone, Shows::Chat, &BTreeSet::new(), false);
        assert!(chat.contains(r#"title" content="Boards""#) && chat.contains(r#"<meta name="boards" content="off" />"#));
    }

    #[test]
    fn the_chat_is_an_app_of_its_own() {
        let of = |settings: &Settings| {
            let app: serde_json::Value = serde_json::from_str(&chat_manifest(settings, Path::new("none"))).unwrap();
            ["name", "id", "start_url", "scope"].map(|field| app[field].as_str().unwrap().to_owned())
        };
        let both = settings("Ours");
        assert_eq!(of(&both), ["Ours Chat", "/chat", "/chat", "/chat"]);
        // It stays the same app for a device that has it when the boards come.
        assert_eq!(of(&Settings { boards: false, ..both }), ["Ours", "/chat", "/chat", "/"]);
    }
}
