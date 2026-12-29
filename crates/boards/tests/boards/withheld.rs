//! A tile whose newest version is its owner's alone, until everybody gets it or it goes back.

use axum::response::Response;
use serde_json::{Value, json};
use tilee_boards::View;
use tilee_kit::Refusal;
use tilee_views::Views;

use crate::hub::{Hub, hears, session};
use crate::sent::{DRAFT, PUBLISHED, board, commits};

impl Hub {
    /// What Anna's workspace sends once something is committed: the same as draft and to everybody.
    async fn commits(&self, tiles: &[(&str, &str)]) {
        for path in [DRAFT, PUBLISHED] {
            assert_eq!(self.asks("bw_1", "PUT", path, board(tiles)).await.0, 200);
        }
    }

    /// The page of `todo` as Anna and as everybody else has it.
    async fn pages(&self) -> [String; 2] {
        [View::Draft, View::Published].map(|view| std::fs::read_to_string(self.data().join(format!("users/anna/snapshots/{view}/widgets/todo/index.html"))).unwrap_or_default())
    }

    /// What Anna's page is told of it.
    async fn withheld(&self) -> Value {
        self.asks("anna", "GET", "/api/board?view=draft", "").await.1["widgets"]["todo"]["withheld"].clone()
    }

    async fn withholds(&self) {
        self.boards.withhold(&session("anna"), &"todo".try_into().unwrap(), |_| Ok(())).await.unwrap();
    }

    async fn gives_out(&self, revision: &str) -> Result<(), Refusal> {
        self.boards.give_out(&session("anna"), &"todo".try_into().unwrap(), revision, |_| Ok(())).await
    }

    async fn goes_back(&self) -> Result<Option<String>, Refusal> {
        self.boards.goes_back(&session("anna"), &"todo".try_into().unwrap(), |_| Ok(())).await
    }

    /// The revision of `todo` that Anna sees.
    async fn seen(&self) -> String {
        self.boards.board("anna", View::Draft).await.unwrap().tiles["todo"].revision.to_string()
    }

    /// One with a history, whose `todo` is withheld in its first version and has a second one by now.
    async fn with_a_second_version() -> Self {
        let hub = Self::with_people().await;
        hub.commits(&[("todo", "<p>1"), ("plan", "<p>1")]).await;
        assert_eq!(hub.asks("bw_1", "PUT", "/api/workspace/history", commits()).await.0, 200);
        hub.withholds().await;
        hub.commits(&[("todo", "<p>2"), ("plan", "<p>2")]).await;
        hub
    }
}

/// What the workspace is asked next.
async fn asked(runner: &mut Response) -> Value {
    serde_json::from_str(hears(runner, "event: trigger").await.split_once("data: ").unwrap().1.trim()).unwrap()
}

fn refused<T>(answer: Result<T, Refusal>) -> String {
    answer.err().expect("is refused").code().to_owned()
}

#[tokio::test]
async fn only_its_owner_has_the_new_version() {
    let hub = Hub::with_people().await;
    hub.commits(&[("todo", "<p>1"), ("plan", "<p>1")]).await;
    assert_eq!(hub.withheld().await, Value::Null);
    let mut page = hub.answers("anna", "GET", "/api/events", "").await;
    hub.withholds().await;
    hears(&mut page, "event: board\ndata: {\"view\":\"draft\"}").await;
    let told = hub.withheld().await;
    assert_eq!((&told["differs"], &told["goesBack"], &told["canGoBack"]), (&json!(false), &json!(false), &json!(false)));

    // Whatever comes, and however often.
    for (version, both) in [("<p>2", ["<p>2", "<p>1"]), ("<p>3", ["<p>3", "<p>1"]), ("<p>1", ["<p>1", "<p>1"]), ("<p>4", ["<p>4", "<p>1"])] {
        hub.commits(&[("todo", version), ("plan", version)]).await;
        assert_eq!(hub.pages().await, both);
        assert_eq!(hub.withheld().await["differs"], json!(both[0] != both[1]));
    }
    // The other tiles are there for everybody at once.
    let plan = std::fs::read_to_string(hub.data().join("users/anna/snapshots/published/widgets/plan/index.html")).unwrap();
    assert_eq!(plan, "<p>4");
    // Nobody but the owner learns of it.
    let bens = hub.asks("ben", "GET", "/api/board?view=draft", "").await.1;
    assert!(!bens.to_string().contains("withheld"), "{bens}");
    let published = hub.asks("anna", "GET", "/api/board?view=published", "").await.1;
    assert_eq!(published["widgets"]["todo"]["withheld"]["differs"], json!(true));
}

#[tokio::test]
async fn everybody_gets_the_version_that_the_owner_saw() {
    let hub = Hub::with_a_second_version().await;
    let first = hub.seen().await;
    hub.commits(&[("todo", "<p>3")]).await;
    assert_eq!(refused(hub.gives_out(&first).await), "tile_changed");
    assert_eq!(hub.pages().await, ["<p>3", "<p>1"]);
    let mut page = hub.answers("anna", "GET", "/api/events", "").await;
    hub.gives_out(&hub.seen().await).await.unwrap();
    hears(&mut page, "event: board\ndata: {\"view\":\"draft\"}").await;
    assert_eq!(hub.pages().await, ["<p>3", "<p>3"]);
    assert_eq!(hub.withheld().await, Value::Null);
    // What was said of the board when it was sent is still there.
    assert_eq!(Views::new(hub.data()).read("anna", View::Published).unwrap().unwrap().commit.as_deref(), Some("abc123"));

    // From now on it is there for everybody at once, and there is nothing to give.
    hub.commits(&[("todo", "<p>4")]).await;
    assert_eq!(hub.pages().await, ["<p>4", "<p>4"]);
    assert_eq!(refused(hub.gives_out(&hub.seen().await).await), "not_withheld");
    assert_eq!(refused(hub.goes_back().await), "not_withheld");
}

#[tokio::test]
async fn what_belongs_to_it_happens_with_it_or_neither_does() {
    let hub = Hub::with_a_second_version().await;
    let (anna, todo) = (session("anna"), "todo".try_into().unwrap());
    let no = hub.boards.give_out(&anna, &todo, &hub.seen().await, |_| Err::<(), _>(Refusal::conflict("not_now", "no"))).await;
    assert_eq!(refused(no), "not_now");
    assert_eq!(hub.pages().await, ["<p>2", "<p>1"]);
    assert_eq!(hub.withheld().await["differs"], json!(true));
}

#[tokio::test]
async fn it_becomes_again_what_the_others_have() {
    let hub = Hub::with_a_second_version().await;
    // Nobody is there to do it.
    assert!(hub.goes_back().await.is_err());
    assert_eq!(hub.withheld().await["goesBack"], json!(false));

    let mut runner = hub.connects("").await;
    let trigger = hub.goes_back().await.unwrap().unwrap();
    let edit = asked(&mut runner).await;
    assert_eq!((&edit["id"], &edit["sha"], &edit["widget"]), (&json!(trigger), &json!("abc123"), &json!("todo")));
    let told = hub.withheld().await;
    assert_eq!((&told["goesBack"], &told["canGoBack"]), (&json!(true), &json!(true)));
    // Another change that comes before is not it.
    hub.commits(&[("todo", "<p>3")]).await;
    assert_eq!(hub.pages().await, ["<p>3", "<p>1"]);
    hub.commits(&[("todo", "<p>1")]).await;
    assert_eq!(hub.withheld().await, Value::Null);
    hub.commits(&[("todo", "<p>4")]).await;
    assert_eq!(hub.pages().await, ["<p>4", "<p>4"]);
}

#[tokio::test]
async fn a_workspace_that_could_not_go_back_leaves_it_as_it_is() {
    let hub = Hub::with_a_second_version().await;
    let mut runner = hub.connects("").await;
    let trigger = hub.goes_back().await.unwrap().unwrap();
    asked(&mut runner).await;
    let mut page = hub.answers("anna", "GET", "/api/events", "").await;
    let result = format!("/api/workspace/triggers/{trigger}/result");
    assert_eq!(hub.asks("bw_1", "POST", &result, r#"{ "ok": false, "message": "it is in the way" }"#).await.0, 200);
    hears(&mut page, "event: board").await;
    let told = hub.withheld().await;
    assert_eq!((&told["goesBack"], &told["differs"]), (&json!(false), &json!(true)));
}

#[tokio::test]
async fn where_nothing_changed_there_is_nothing_to_take_back() {
    let hub = Hub::with_people().await;
    hub.commits(&[("todo", "<p>1")]).await;
    hub.withholds().await;
    assert_eq!(hub.goes_back().await.unwrap(), None);
    assert_eq!(hub.withheld().await, Value::Null);

    // No version is known to go back to.
    hub.withholds().await;
    hub.commits(&[("todo", "<p>2")]).await;
    assert_eq!(refused(hub.goes_back().await), "no_way_back");
}

#[tokio::test]
async fn it_ends_with_the_tile() {
    let hub = Hub::with_a_second_version().await;
    hub.commits(&[("plan", "<p>")]).await;
    assert_eq!(hub.pages().await, ["", ""]);
    // Another one of that name is there for everybody.
    hub.commits(&[("todo", "<p>new")]).await;
    assert_eq!(hub.pages().await, ["<p>new", "<p>new"]);
    assert_eq!(hub.withheld().await, Value::Null);
}

#[tokio::test]
async fn a_board_on_the_hub_withholds_nothing() {
    let hub = Hub::with_people().await;
    hub.has_tiles("cara", &["todo"]);
    let withheld = hub.boards.withhold(&session("cara"), &"todo".try_into().unwrap(), |_| Ok(())).await;
    assert_eq!(refused(withheld), "no_workspace");
}
