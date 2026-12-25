//! What a tile's page asks for while it is drawn, fetched for a browser that reaches no network: its document, the
//! libraries that it names, the pictures that it was given, and the answers of its queries. The hub has them all.

use std::collections::BTreeMap;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_net::header::{CONTENT_TYPE, HeaderValue};
use tilee_net::{HeaderMap, Method, Url};
use tilee_rules::names::TileName;
use tilee_workspace::fenced::Loaded;
use tokio::time::{Instant, sleep};

use super::{BOARD, TILES};
use crate::hub::{Hub, HubFailure};

/// A library of code, and a picture of a tile: the hub keeps none that is larger.
const MOST: usize = 20 << 20;
const AGAIN: Duration = Duration::from_millis(400);
/// How long the hub has for a picture, and for a query, which it asks of the workspace's own database.
const PICTURE: Duration = Duration::from_secs(5);
const QUERY: Duration = Duration::from_secs(10);
/// So many of what is not there are told.
const TOLD: usize = 20;

/// Something that the page asked for and did not get.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Missing {
    /// What it is, as the page names it.
    pub what: String,
    pub why: String,
}

pub struct Loads<'a> {
    pub hub: &'a Hub,
    pub tile: &'a TileName,
    /// The addresses of the tile's document, in each language, and what is there.
    pub documents: BTreeMap<String, Loaded>,
    /// So long a library is waited for that the hub fetches for the first time.
    pub until: Instant,
    pub missing: Vec<Missing>,
}

/// The pictures that were given to a tile, by what it calls them: where the hub's page would find each.
pub async fn pictures(hub: &Hub, tile: &TileName) -> Result<BTreeMap<String, String>, HubFailure> {
    #[derive(Deserialize)]
    struct All {
        files: Vec<Picture>,
    }
    #[derive(Deserialize)]
    struct Picture {
        id: String,
        #[serde(rename = "widget")]
        tile: Option<String>,
        key: Option<String>,
    }
    let All { files } = hub.get("/api/workspace/files").await?;
    let own = files.into_iter().filter(|picture| picture.tile.as_deref() == Some(tile));
    Ok(own.filter_map(|Picture { id, key, .. }| Some((key?, format!("{TILES}/f/{}", id.strip_prefix("file:").unwrap_or(&id))))).collect())
}

impl Loads<'_> {
    /// What is at an address, or nothing, which is noted with why.
    pub async fn answer(&mut self, address: &str) -> Option<Loaded> {
        if let Some(document) = self.documents.get(address) {
            return Some(document.clone());
        }
        let url = Url::parse(address).ok()?;
        let origin = url.origin().ascii_serialization();
        let path = url.path();
        if origin == BOARD
            && let Some(name) = path.strip_prefix("/query/")
        {
            return Some(self.query(name, &url).await);
        }
        // A browser asks for this by itself.
        if path == "/favicon.ico" {
            return None;
        }
        let got = match path.split('/').nth(1) {
            _ if origin != TILES => Err("a tile reaches no other server; what it needs from one is fetched by its refresh script".to_owned()),
            Some("npm" | "gh" | "ajax") => self.library(path).await,
            Some("f") => self.picture(path).await,
            _ => Err("nothing is there: a tile is one file, and names no others".to_owned()),
        };
        got.map_err(|why| self.note(address.strip_prefix(TILES).unwrap_or(address), why)).ok()
    }

    fn note(&mut self, what: &str, why: String) {
        let missing = Missing { what: what.chars().take(300).collect(), why };
        if self.missing.len() < TOLD && !self.missing.contains(&missing) {
            self.missing.push(missing);
        }
    }

    /// The hub answers "busy", and a while later "not found", for one that it fetches just now.
    async fn library(&self, path: &str) -> Result<Loaded, String> {
        loop {
            match self.hub.get_bytes(&format!("/api/workspace/scripts{path}"), MOST).await {
                Ok(script) => {
                    let headers = [("content-type", "text/javascript; charset=utf-8"), ("access-control-allow-origin", "*"), ("cross-origin-resource-policy", "cross-origin")];
                    return Ok(loaded(&headers, &script));
                }
                Err(failure) if failure.may_pass() && Instant::now() + AGAIN < self.until => sleep(AGAIN).await,
                Err(failure) if failure.is_missing() => return Err("the hub has no such file, and could not fetch one from this code host".to_owned()),
                Err(failure) => return Err(failure.to_string()),
            }
        }
    }

    async fn picture(&self, path: &str) -> Result<Loaded, String> {
        let id = path.strip_prefix("/f/").unwrap_or_default();
        let headers = HeaderMap::from_iter([(tilee_net::header::ACCEPT, HeaderValue::from_static("*/*"))]);
        let answer = self.hub.pass_on(Method::GET, &format!("/api/workspace/files/{id}"), headers, Vec::new(), PICTURE).await.map_err(|failure| failure.to_string())?;
        match &answer.content_type {
            Some(kind) if answer.status.is_success() => {
                Ok(loaded(&[("content-type", kind.to_str().unwrap_or_default()), ("cross-origin-resource-policy", "cross-origin")], &answer.body))
            }
            _ => Err("this picture is not in the hub any more".to_owned()),
        }
    }

    /// What the board tells the tile of a query, or of why it has no answer.
    async fn query(&mut self, name: &str, url: &Url) -> Loaded {
        let params = url.query_pairs().find(|(name, _)| name == "params").and_then(|(_, params)| serde_json::from_str(&params).ok()).unwrap_or(Value::Null);
        let headers = HeaderMap::from_iter([(CONTENT_TYPE, HeaderValue::from_static("application/json"))]);
        let body = json!({ "params": params }).to_string().into_bytes();
        let answer = self.hub.pass_on(Method::POST, &format!("/api/queries/{}/{name}", self.tile), headers, body, QUERY).await;
        let said = match answer {
            Ok(answer) => {
                let said: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
                if answer.status.is_success() {
                    json!({ "ok": true, "result": said })
                } else {
                    json!({ "ok": false, "code": said["error"]["code"], "error": said["error"]["message"] })
                }
            }
            Err(failure) => json!({ "ok": false, "code": "unreachable", "error": failure.to_string() }),
        };
        if said["ok"] != true {
            self.note(&format!("query {name}"), said["error"].as_str().unwrap_or("it has no answer").to_owned());
        }
        loaded(&[("content-type", "application/json")], said.to_string().as_bytes())
    }
}

pub fn loaded<N: ToString, V: ToString>(headers: &[(N, V)], body: &[u8]) -> Loaded {
    let headers = headers.iter().map(|(name, value)| (name.to_string(), value.to_string()));
    Loaded { headers: headers.chain([("x-content-type-options".to_owned(), "nosniff".to_owned())]).collect(), body: STANDARD.encode(body) }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use tilee_stand_ins::{Asked, Reply};

    use super::*;
    use crate::hub::tests::hub;

    fn text(loaded: &Loaded) -> String {
        String::from_utf8(STANDARD.decode(&loaded.body).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn what_a_tile_may_have_comes_from_the_hub_and_the_rest_is_told() {
        let tried = AtomicUsize::new(0);
        let answer = move |asked: Asked| {
            let not = |status, code: &str, message: &str| Reply::Answer {
                status,
                headers: Vec::new(),
                body: json!({ "error": { "code": code, "message": message } }).to_string().into(),
            };
            let reply = match &*asked.path {
                "/api/workspace/scripts/npm/slow@1.0.0/slow.js" if tried.fetch_add(1, Ordering::Relaxed) == 0 => not(503, "busy", "it is being fetched"),
                "/api/workspace/scripts/npm/slow@1.0.0/slow.js" => Reply::ok("slow()"),
                "/api/workspace/files" => Reply::ok(
                    json!({ "files": [{ "id": "a1", "widget": "seen", "key": "cat" }, { "id": "b2", "widget": "other", "key": "dog" }, { "id": "c3", "widget": null, "key": null }] }).to_string(),
                ),
                "/api/workspace/files/a1" => Reply::ok("a cat").with("content-type", "image/webp"),
                "/api/queries/seen/all" => Reply::ok(json!({ "rows": [[String::from_utf8(asked.body).unwrap()]] }).to_string()),
                "/api/queries/seen/wrong" => not(400, "invalid_params", "too many params"),
                _ => not(404, "not_found", "nothing"),
            };
            std::future::ready(reply)
        };
        let (_web, hub) = hub(answer).await;
        let tile = TileName::try_from("seen").unwrap();
        let given = pictures(&hub, &tile).await.unwrap();
        assert_eq!(given, BTreeMap::from([("cat".to_owned(), format!("{TILES}/f/a1"))]));

        let documents = [(format!("{TILES}/w/seen/?locale=en-GB"), loaded(&[("content-type", "text/html")], b"<p>"))].into();
        let mut loads = Loads { hub: &hub, tile: &tile, documents, until: Instant::now() + Duration::from_secs(5), missing: Vec::new() };
        let mut answers = async |address: &str| loads.answer(address).await.map(|loaded| (loaded.headers[0].1.clone(), text(&loaded)));
        let of = |kind: &str, body: &str| Some((kind.to_owned(), body.to_owned()));
        assert_eq!(answers(&format!("{TILES}/w/seen/?locale=en-GB")).await, of("text/html", "<p>"));
        assert_eq!(answers(&format!("{TILES}/npm/slow@1.0.0/slow.js")).await, of("text/javascript; charset=utf-8", "slow()"));
        assert_eq!(answers(&given["cat"]).await, of("image/webp", "a cat"));
        assert_eq!(answers(&format!("{BOARD}/query/all?params=%5B1%5D")).await, of("application/json", r#"{"ok":true,"result":{"rows":[["{\"params\":[1]}"]]}}"#));
        assert_eq!(answers(&format!("{BOARD}/query/wrong?params=%5B%5D")).await, of("application/json", r#"{"ok":false,"code":"invalid_params","error":"too many params"}"#));
        for nothing in ["/npm/none@1.0.0/none.js", "/f/b2", "/style.css", "/favicon.ico"] {
            assert_eq!(answers(&format!("{TILES}{nothing}")).await, None, "{nothing}");
        }
        assert_eq!(answers("https://elsewhere.example/x.png").await, None);
        assert_eq!(answers(&format!("{TILES}/style.css")).await, None);
        let missing: Vec<_> = loads.missing.iter().map(|missing| &*missing.what).collect();
        assert_eq!(missing, ["query wrong", "/npm/none@1.0.0/none.js", "/f/b2", "/style.css", "https://elsewhere.example/x.png"]);
    }
}
