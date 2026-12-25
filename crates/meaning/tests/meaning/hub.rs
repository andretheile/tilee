//! A hub that has the boards of Anna and Ben, a library, and the service at its side.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use futures_util::future::{BoxFuture, FutureExt as _, ready};
use serde_json::{Map, json};
use tempfile::TempDir;
use tilee_boards::Boards;
use tilee_kit::numbers::Value;
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Clock, Kit, Log, Refusal, Tuning, secrets};
use tilee_mail::Post;
use tilee_meaning::{Library, Meaning, Near, On, Text, Thing};
use tilee_net::{Net, Parts};
use tilee_rules::Language;
use tilee_stand_ins::EmbeddingStandIn;
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

/// What a request is about that [`WEATHER`] answers.
pub const RAIN: &str = "weather forecast with rain and wind";
pub const WEATHER: Tile = ("Weather", "Weather forecast: rain, wind and temperature", "<!doctype html><p>Weather forecast</p><script>// rain and wind\n</script>");
pub const TODO: Tile = ("Todo", "Tasks to tick off", "<!doctype html><p>Tasks</p><input placeholder=\"Add a task\">");

/// Its title, its description and its page.
pub type Tile = (&'static str, &'static str, &'static str);

pub struct Hub {
    pub kit: Arc<Kit>,
    pub meaning: Meaning,
    pub service: Arc<EmbeddingStandIn>,
    pub library: Shelf,
    router: Router,
    log: Arc<Mutex<Vec<String>>>,
    data: Arc<TempDir>,
}

/// A library that a test fills: the things by their ids and languages, with their marks.
#[derive(Clone, Default)]
pub struct Shelf {
    things: Arc<Mutex<Things>>,
    /// What was read of it.
    pub read: Arc<Mutex<Vec<String>>>,
}

type Things = BTreeMap<(String, Option<Language>), (String, Option<Tile>)>;

impl Library for Shelf {
    fn all(&self) -> BoxFuture<'_, Answer<Vec<Thing>>> {
        let things = self.things.lock().unwrap();
        let thing = |((id, language), (mark, _)): (&(String, _), &(String, _))| Thing { id: id.clone(), language: *language, mark: mark.clone() };
        ready(Ok(things.iter().map(thing).collect())).boxed()
    }

    fn read<'a>(&'a self, thing: &'a Thing) -> BoxFuture<'a, Answer<Option<Text>>> {
        self.read.lock().unwrap().push(thing.id.clone());
        let found = self.things.lock().unwrap().get(&(thing.id.clone(), thing.language)).cloned();
        ready(match found {
            None => Ok(None),
            Some((_, None)) => Err(Refusal::impossible("nobody can read it")),
            Some((_, Some((title, description, page)))) => Ok(Some(Text { title: title.into(), description: description.into(), page: Some(page.into()) })),
        })
        .boxed()
    }
}

impl Hub {
    /// Anna and Ben, whose boards are empty.
    pub async fn new() -> Self {
        let hub = Self::on(Arc::new(tempfile::tempdir().unwrap()), Arc::new(EmbeddingStandIn::start().await), Shelf::default());
        let tokens = ["anna", "ben"].map(|who| format!("('{who}', '{}', '2026-01-01T00:00:00.000Z', 0)", secrets::hash(&format!("bw_{who}")))).join(",");
        hub.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES
               ('anna', 'anna', 'Anna', '', '2026-01-01T00:00:00.000Z'), ('ben', 'ben', 'Ben', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES {tokens};"
        ))
        .await;
        hub
    }

    fn on(data: Arc<TempDir>, service: Arc<EmbeddingStandIn>, library: Shelf) -> Self {
        let env = env(&data, &[("MODE", "server"), ("PUBLIC_ORIGIN", "https://tilee.example"), ("EMBED_URL", &service.address())]);
        let log = Arc::new(Mutex::new(Vec::new()));
        let lines = Arc::clone(&log);
        let writes = Log::new(Box::new(move |line: String| lines.lock().unwrap().push(line.split_once(' ').unwrap().1.replacen("  ", " ", 1))));
        let (kit, boards, workspaces, net) = parts(&env, writes);
        let meaning = Meaning::new(&env, On { kit: &kit, net: &net, boards: &boards }, library.clone()).unwrap().unwrap();
        Self { router: boards.routes().and(workspaces.routes()).serve(&kit), kit, meaning, service, library, log, data }
    }

    /// Another process with the same data.
    pub async fn starts_again(self) -> Self {
        self.kit.work.end().await;
        Self::on(Arc::clone(&self.data), Arc::clone(&self.service), self.library.clone())
    }

    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |all| Ok(all.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// The first column of what is found, in its order.
    pub async fn finds(&self, sql: &str) -> Vec<String> {
        let sql = sql.to_owned();
        let found = self.kit.look_at_all(move |all| Ok(all.db().prepare(&sql)?.query_map([], |row| row.get(0))?.collect::<Result<_, _>>()?));
        found.await.unwrap()
    }

    /// Somebody's workspace sends their board, in one view.
    pub async fn sends(&self, who: &str, view: &str, tiles: &[(&str, Tile)]) {
        let mut files = Map::from_iter([("board.json".to_owned(), json!({ "version": 1, "title": "Board", "pinned": [] }).to_string().into())]);
        for (name, (title, description, page)) in tiles {
            files.insert(format!("widgets/{name}/widget.json"), json!({ "version": 1, "title": title, "description": description }).to_string().into());
            files.insert(format!("widgets/{name}/index.html"), (*page).into());
        }
        let request = Request::builder().method("PUT").uri(format!("/api/workspace/snapshot/{view}")).header(header::HOST, "tilee.example");
        let request = request.header(header::AUTHORIZATION, format!("Bearer bw_{who}")).body(Body::from(json!({ "commit": "abc1234", "files": files }).to_string()));
        let answer = self.router.clone().call(request.unwrap()).await.unwrap();
        let status = answer.status();
        assert_eq!(status, 200, "{:?}", to_bytes(answer.into_body(), 100_000).await);
    }

    /// The same, and all that comes of it is done.
    pub async fn publishes(&self, who: &str, tiles: &[(&str, Tile)]) {
        self.sends(who, "published", tiles).await;
        self.settles().await;
    }

    /// The library has this from now on, and says so.
    pub async fn offers(&self, id: &str, language: Option<Language>, mark: &str, tile: Option<Tile>) {
        self.library.things.lock().unwrap().insert((id.into(), language), (mark.into(), tile));
        self.meaning.library_changed();
        self.settles().await;
    }

    pub async fn withdraws(&self, id: &str) {
        self.library.things.lock().unwrap().retain(|(of, _), _| of != id);
        self.meaning.library_changed();
        self.settles().await;
    }

    /// The hub looks at everything that waits.
    pub async fn looks(&self) {
        assert!(self.kit.work.round("index").await);
        self.settles().await;
    }

    pub async fn settles(&self) {
        self.kit.work.settled().await;
        self.kit.look_at_all(|_| Ok(())).await.unwrap();
        self.kit.work.settled().await;
    }

    pub async fn near(&self, request: &str, own_of: Option<&str>) -> Option<Near> {
        self.meaning.near(request, own_of.map(Arc::from).as_ref()).await.unwrap()
    }

    /// The names of what is near, those of somebody's own first; `None` when it goes by the words.
    pub async fn names(&self, request: &str, own_of: Option<&str>) -> Option<Vec<String>> {
        let near = self.near(request, own_of).await?;
        Some(near.own.into_iter().map(|(tile, _)| (*tile).to_owned()).chain(near.library.into_iter().map(|(id, _)| id)).collect())
    }

    /// The tiles that have a vector, `anna/todo`.
    pub async fn vectors(&self) -> Vec<String> {
        self.finds("SELECT user_id || '/' || widget FROM widget_vectors ORDER BY 1").await
    }

    /// The titles of all texts that the service was asked for, but those of the reference.
    pub fn sent(&self) -> Vec<String> {
        let texts = self.service.asked().into_iter().filter(|(task, texts)| task == "document" && texts.len() == 1).flat_map(|(_, texts)| texts);
        texts.map(|text| text.strip_prefix("title: ").unwrap().split(" |").next().unwrap().to_owned()).collect()
    }

    /// How many accounts wait.
    pub fn waiting(&self) -> f64 {
        let all = self.kit.numbers.read();
        let waiting = all.iter().find(|number| number.name == "tilee_index_accounts_pending").unwrap();
        let (_, Value::Level(waiting)) = waiting.values[0] else { panic!("it is a level") };
        waiting
    }

    /// What the log says since it was asked last.
    pub fn said(&self) -> Vec<String> {
        std::mem::take(&mut self.log.lock().unwrap())
    }
}

/// Nothing goes wrong without a test knowing it.
impl Drop for Hub {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            assert_eq!(self.said(), Vec::<String>::new());
        }
    }
}

pub fn env(data: &TempDir, more: &[(&str, &str)]) -> Env {
    more.iter().copied().chain([("DATA_DIR", data.path().to_str().unwrap())]).collect()
}

pub fn parts(env: &Env, log: Log) -> (Arc<Kit>, Boards, Workspaces, Net) {
    let kit = Kit::open(env, Tuning::default(), Clock::new(), log).unwrap();
    let net = Net::new(Parts::default()).unwrap();
    let workspaces = Workspaces::new(&kit, env, &Post::open(&kit, env, &net).unwrap()).unwrap();
    let boards = Boards::new(&kit, env, &workspaces).unwrap();
    (kit, boards, workspaces, net)
}
