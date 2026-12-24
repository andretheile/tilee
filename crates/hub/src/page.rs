//! The page: one document for every address that is no file and nothing of the API, filled for whoever opens it.
//!
//! The browser is told with it what the page may load, and that is different for each: beside the tiles' own address it is
//! exactly the hosts that the tiles on it embed. The page finds them in the document too (`board-frame-hosts`), so it knows
//! when it needs another one, and loads itself again.

use std::sync::Arc;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde_json::json;
use tilee_boards::{Boards, Part};
use tilee_kit::live::{Event, Stream};
use tilee_kit::settings::{Env, Settings, Wrong};
use tilee_kit::{Answer, Caller, Kit, Routes, Who};
use tilee_rules::addresses::Handle;
use tilee_web::{Build, Document};

const ROBOTS: HeaderName = HeaderName::from_static("x-robots-tag");

pub(crate) struct Page {
    build: Build,
    settings: Settings,
}

/// What a document shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shows {
    /// Something of one person's to anyone: their page, or what a link of theirs leads to. On a phone's home screen it
    /// opens that again, under its own name.
    OneOf,
    /// The board, and all else that is for who is signed in.
    App,
}

impl Shows {
    fn at(path: &str) -> Self {
        let place = path.strip_prefix('/').unwrap_or_default();
        let place = place.strip_suffix('/').unwrap_or(place);
        let is_link = place
            .strip_prefix("p/")
            .is_some_and(|secret| (1..=100).contains(&secret.len()) && secret.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')));
        let is_page = Handle::try_from(place).is_ok_and(|handle| !handle.is_reserved());
        if is_link || is_page { Self::OneOf } else { Self::App }
    }
}

impl Page {
    pub fn read(env: &Env, settings: &Settings) -> Result<Arc<Self>, Wrong> {
        let build = Build::new(env.folder("SHELL_DIST_DIR", "shell/dist")?).and("/manifest.webmanifest", "application/manifest+json", manifest(&settings.name));
        Ok(Arc::new(Self { build, settings: settings.clone() }))
    }

    /// The hub's own routes with the page around them. A file of the build is answered before anything asks who somebody
    /// is: it is the same for everybody.
    pub fn around(self: &Arc<Self>, routes: Routes, boards: &Boards, kit: &Arc<Kit>) -> Router {
        let filled = State((Arc::clone(self), boards.clone()));
        // What a link leads to is found by trying secrets, so strangers ask for it only so often.
        let page = Routes::new()
            .at("/p/{*rest}", Who::STRANGERS, get(document).with_state(filled.0.clone()))
            .otherwise(Who::ANYBODY, move |caller: Option<Caller>, uri: Uri| document(filled, caller, uri));
        routes.and(page).serve(kit).layer(from_fn_with_state(Arc::clone(self), file))
    }

    /// The headers of all that is the page's.
    fn headers(&self, frames: &[String]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        if let Ok(policy) = HeaderValue::try_from(self.policy(frames)) {
            headers.insert(header::CONTENT_SECURITY_POLICY, policy);
        }
        headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
        headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
        // No page of a board is for search engines, unless its owner says so.
        headers.insert(ROBOTS, HeaderValue::from_static("noindex, nofollow"));
        headers
    }

    /// The page loads nothing from anybody else, and the browser sees to that.
    fn policy(&self, frames: &[String]) -> String {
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
    match page.build.file(&head, &page.headers(&[])).await {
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
}

impl Part for SaysBuild {
    fn opens(&self, _: &Caller, stream: Stream) -> Stream {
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

async fn document(State((page, boards)): State<(Arc<Page>, Boards)>, caller: Option<Caller>, uri: Uri) -> Answer<Response> {
    let kept_by_nobody = [(header::CACHE_CONTROL, "no-store")];
    let name = uri.path().trim_end_matches('/').rsplit('/').next().unwrap_or_default();
    // What has a file's name and is none is not found: a page that was built anew has other files.
    if name.rfind('.').is_some_and(|at| at > 0) {
        return Ok((StatusCode::NOT_FOUND, page.headers(&[]), kept_by_nobody, "Not found").into_response());
    }
    let Some(document) = page.build.document().await? else {
        let missing = format!("The page is not built yet ({}). Run \"pnpm build\".", page.build.folder().display());
        return Ok((StatusCode::SERVICE_UNAVAILABLE, page.headers(&[]), kept_by_nobody, missing).into_response());
    };
    let shows = Shows::at(uri.path());
    let frames = match caller.filter(|caller| shows == Shows::App && caller.person().is_some()) {
        Some(caller) => boards.frames(caller).await?.into_iter().collect(),
        None => Vec::new(),
    };
    let html = fill(&document, &page.settings.name, shows, &frames);
    Ok((page.headers(&frames), kept_by_nobody, axum::response::Html(html)).into_response())
}

/// The document as `shell/index.html` has it, with what only the hub knows.
fn fill(Document { html, build }: &Document, name: &str, shows: Shows, frames: &[String]) -> String {
    let metas = format!("<head>\n    <meta name=\"board-frame-hosts\" content=\"{}\" />\n    <meta name=\"page-build\" content=\"{build}\" />", frames.join(" "));
    let html = html.replacen("<head>", &metas, 1);
    let title = r#"<meta name="apple-mobile-web-app-title" "#;
    match shows {
        Shows::App => change_tag(&html, title, &format!("{title}content=\"{}\" />", escaped(name))),
        Shows::OneOf => change_tag(&change_tag(&html, title, ""), r#"<link rel="manifest" "#, ""),
    }
}

/// Puts `with` in the place of the tag that begins so. Without one, the line goes too.
fn change_tag(html: &str, begins: &str, with: &str) -> String {
    let Some(from) = html.find(begins) else { return html.to_owned() };
    let Some(length) = html[from..].find('>') else { return html.to_owned() };
    let (mut before, after) = (&html[..from], &html[from + length + 1..]);
    if with.is_empty() {
        before = before.trim_end();
    }
    [before, with, after].concat()
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

/// What a phone or a browser needs to install the page as an app, the same for everybody. It begins at the board and not
/// where it was installed, which may be a link that works once.
fn manifest(name: &str) -> String {
    let icon = |size: u32, purpose: &str| json!({ "src": format!("/icon-{size}.png"), "sizes": format!("{size}x{size}"), "type": "image/png", "purpose": purpose });
    // The light ground of the page, as in shell/index.html.
    let ground = "#f4f5f7";
    json!({
        "name": name,
        "short_name": name,
        // Which app it is, whatever its first address may be one day: a device's notifications hang on it.
        "id": "/",
        "start_url": "/",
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

    #[test]
    fn a_page_and_a_link_are_somebodys_and_the_rest_is_the_app() {
        for path in ["/ann", "/ann/", "/p/aB_-1", "/p/a/"] {
            assert_eq!(Shows::at(path), Shows::OneOf, "{path}");
        }
        for path in ["/", "/settings", "/ab", "/Ann", "/ann/x", "/p/", "/p/a/b", "/p/a%20b", "/invite/aB1"] {
            assert_eq!(Shows::at(path), Shows::App, "{path}");
        }
    }

    #[test]
    fn a_document_says_what_only_the_hub_knows() {
        let html = concat!(
            "<html>\n  <head>\n    <meta charset=\"utf-8\" />\n    <link rel=\"manifest\" href=\"/manifest.webmanifest\" />\n",
            "    <meta name=\"apple-mobile-web-app-title\" content=\"Tilee\" />\n    <title>Tilee</title>\n  </head>\n"
        );
        let document = Document { html: html.into(), build: "aB1".into() };
        let frames = ["a.example".to_owned(), "b.example:8443".to_owned()];
        assert_eq!(
            fill(&document, "Ann's \"<board>\"", Shows::App, &frames),
            concat!(
                "<html>\n  <head>\n    <meta name=\"board-frame-hosts\" content=\"a.example b.example:8443\" />\n    <meta name=\"page-build\" content=\"aB1\" />\n",
                "    <meta charset=\"utf-8\" />\n    <link rel=\"manifest\" href=\"/manifest.webmanifest\" />\n",
                "    <meta name=\"apple-mobile-web-app-title\" content=\"Ann's &quot;&lt;board&gt;&quot;\" />\n    <title>Tilee</title>\n  </head>\n"
            )
        );
        assert_eq!(
            fill(&document, "Tilee", Shows::OneOf, &[]),
            concat!(
                "<html>\n  <head>\n    <meta name=\"board-frame-hosts\" content=\"\" />\n    <meta name=\"page-build\" content=\"aB1\" />\n",
                "    <meta charset=\"utf-8\" />\n    <title>Tilee</title>\n  </head>\n"
            )
        );
    }

    #[test]
    fn the_page_itself_has_what_is_filled() {
        let html = include_str!("../../../shell/index.html");
        let document = Document { html: html.into(), build: "aB1".into() };
        let (app, one) = (fill(&document, "Boards", Shows::App, &[]), fill(&document, "Boards", Shows::OneOf, &[]));
        assert!(app.contains(r#"<meta name="apple-mobile-web-app-title" content="Boards" />"#) && app.contains(r#"rel="manifest""#));
        assert!(!one.contains("apple-mobile-web-app-title\" content") && !one.contains(r#"rel="manifest""#));
        assert!(app.contains(r#"name="page-build" content="aB1""#));
    }
}
