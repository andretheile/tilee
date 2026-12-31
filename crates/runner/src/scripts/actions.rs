//! The actions of tiles: what a button does at a service on the internet, or what a tile looks up there while its person
//! looks at it.
//!
//! An action is one short run of its tile's script. It gets the action's name and values as one line of JSON, and prints
//! the answer, which goes to the hub for the tile that asked and stays nowhere. It runs only while its tile asks for no
//! more than its person agreed to, as a user that nothing else runs as, and reaches the hosts of that agreement alone.
//!
//! One that cannot run now is refused: nothing that a person pressed happens later.

use std::convert::Infallible;
use std::fmt::Display;
use std::io;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::future::join_all;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_net::Net;
use tilee_rules::manifest::{Acting, NOT_AGREED};
use tilee_rules::text::trim;
use tilee_rules::triggers::ActionRun;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::unix::pipe::Receiver;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::{Instant, timeout, timeout_at};

use super::declared;
use super::runs::{Launch, Started, Starter, errors_of, last_lines, rest};
use crate::hub::{Hub, Id, Patience};
use crate::proxy::{Gate, Proxy, Whose};
use crate::settings::StandIns;
use crate::triggers::{Answer, Kinds};
use crate::users::{Running, Seat, User, signal};

/// Longer than this none takes, whatever the hub says.
const LONGEST: Duration = Duration::from_secs(20);
/// How long one waits for a seat: whoever pressed does not wait longer, either.
const WAITS: Duration = Duration::from_secs(3);
/// What an action may print, which is its answer.
const SAID: u64 = 1024 * 1024;
/// What one may move over the network, both ways together.
const MOVED: u64 = 32 << 20;
/// How long one has to end when its time is over.
const GRACE: Duration = Duration::from_millis(500);
const ANSWERING: Patience = Patience { least: Duration::from_millis(500), most: Duration::from_secs(2), tries: 3 };
const ANSWERS: &str = "/api/workspace/action-answers";

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Actions(Arc<Inner>);

struct Inner {
    starter: Arc<Starter>,
    /// The way out of each seat.
    ways: Vec<(Seat, Gate)>,
    /// The seats in which nothing runs, and as many turns.
    free: Mutex<Vec<Seat>>,
    turns: Arc<Semaphore>,
    net: Net,
    stand_ins: StandIns,
    hub: Hub,
    log: Log,
}

/// Why an action did not run, or came to nothing.
#[derive(Debug, Serialize)]
struct Failed {
    code: &'static str,
    /// For whoever builds the tile.
    message: String,
}

fn failed(code: &'static str, message: impl Display) -> Failed {
    Failed { code, message: message.to_string() }
}

/// A seat, for as long as this is held. What it reached is closed after that.
struct Seated<'a> {
    actions: &'a Inner,
    seat: Seat,
    gate: &'a Gate,
    _turn: OwnedSemaphorePermit,
}

impl Drop for Seated<'_> {
    fn drop(&mut self) {
        self.gate.as_agreed();
        self.actions.free.lock().unwrap_or_else(PoisonError::into_inner).push(self.seat);
    }
}

impl Actions {
    pub fn open(starter: Arc<Starter>, stand_ins: StandIns, hub: Hub, log: Log) -> io::Result<Self> {
        let ways: Vec<_> = Seat::all().map(|seat| (seat, Gate::default())).collect();
        let (free, turns) = (Seat::all().collect::<Vec<_>>(), Arc::new(Semaphore::new(ways.len())));
        let net = stand_ins.net().map_err(io::Error::other)?;
        Ok(Self(Arc::new(Inner { starter, ways, free: Mutex::new(free), turns, net, stand_ins, hub, log })))
    }

    pub fn answer(&self, kinds: &mut Kinds) {
        let this = self.clone();
        kinds.add_answering(move |id, asked: ActionRun| {
            let this = this.clone();
            async move { this.run_and_tell(&id, asked).await }
        });
    }

    /// Has the actions reach what they may, for as long as this is held.
    pub async fn keep(self) -> Infallible {
        let Inner { starter, ways, net, log, .. } = &*self.0;
        // Where everybody is the same user, as in tests, no filter leads anybody here.
        if starter.launcher.users.are_apart() {
            join_all(ways.iter().map(|(seat, gate)| Proxy::new(Whose::Tile(*seat), gate.clone(), net.clone(), log.clone()).keep())).await;
        }
        std::future::pending().await
    }

    async fn run_and_tell(&self, id: &Id, asked: ActionRun) -> Answer {
        let Inner { hub, log, .. } = &*self.0;
        let begun = Instant::now();
        let ran = self.run(&asked).await;
        let how = ran.as_ref().map_or_else(|failed| failed.code, |_| "done");
        // Nothing of what the tile gave, or got.
        log.info("action.ran", &[("widget", &asked.widget), ("name", &asked.action), ("how", &how), ("ms", &begun.elapsed().as_millis())]);
        let (body, answer) = match ran {
            Ok(answer) => (json!({ "answer": answer }), Answer::yes()),
            Err(failed) => (json!({ "error": failed }), Answer::failed(failed.code.to_owned())),
        };
        let path = format!("{ANSWERS}/{id}");
        if let Err(failure) = ANSWERING.with(|| hub.post(&path, &body), |_, _| {}).await {
            log.warn("action.answer-failed", &[("id", id), ("error", &failure)]);
        }
        answer
    }

    async fn run(&self, ActionRun { widget: tile, action, input, agreed, ms }: &ActionRun) -> Result<Value, Failed> {
        let starter = &self.0.starter;
        let limit = Duration::from_millis((*ms).into()).min(LONGEST);
        let ends = Instant::now() + limit;
        let seated = timeout(limit.min(WAITS), self.seat()).await.map_err(|_| failed("busy", "other actions are running; try again"))?;
        let acting = declared::acting(&starter.repository, tile, action, agreed).await;
        // Its own words come behind the tile's name.
        let Acting { script, hosts } = acting.map_err(|why| failed(if why.ends_with(NOT_AGREED) { "not_agreed" } else { "not_startable" }, why))?;
        seated.gate.only(hosts.to_vec(), MOVED);
        let user = User::Action(seated.seat);
        let launch = Launch {
            tile,
            does: None,
            user,
            script: &script,
            secrets: script.secrets.clone(),
            folder: starter.repository.tile(tile),
            settings: [].into(),
            more: if starter.launcher.users.are_apart() { Whose::Tile(seated.seat).variables(self.0.stand_ins.authority.as_deref()) } else { [].into() },
        };
        let Started { running: Running { input: mut to, out, errors, mut program }, mut given, .. } =
            starter.launcher.start(launch).await.map_err(|why| failed("not_startable", why))?;
        let errors = errors_of(errors);
        let says = tokio::spawn(all_of(out));
        let mut asks = serde_json::to_vec(&json!({ "action": action, "input": input })).unwrap_or_default();
        asks.push(b'\n');
        let ended = timeout_at(ends, async {
            // It may end before it has read that.
            let _ = to.write_all(&asks).await;
            drop(to);
            program.end().await
        });
        let ended = ended.await;
        let is_over_time = ended.is_err();
        let exit = match ended {
            Ok(exit) => exit,
            Err(_) => program.stop_within(GRACE).await,
        };
        // Also from one that failed: what a service gave it in the place of a token holds all the same.
        given.keep(true, tile);
        let errors = last_lines(&given.taken_out_of(&String::from_utf8_lossy(&rest(errors).await)));
        let told = |how: String| if errors.is_empty() { how } else { format!("{errors} ({how})") };
        match exit {
            _ if is_over_time => return Err(failed("too_slow", told(format!("it did not end within {} seconds", ms / 1000)))),
            Err(error) => return Err(failed("failed", error)),
            Ok(0) => {}
            Ok(exit @ ..0) => return Err(failed("failed", told(format!("ended by {}", signal(exit))))),
            Ok(exit) => return Err(failed("failed", told(format!("exited with code {exit}")))),
        }
        let said = rest(says).await;
        if said.len() as u64 > SAID {
            return Err(failed("too_large", "it printed more than 1 MB"));
        }
        let said = given.taken_out_of(&String::from_utf8_lossy(&said));
        match trim(&said) {
            "" => Ok(Value::Null),
            said => serde_json::from_str(said).map_err(|error| failed("bad_answer", format!("what it printed is not one JSON value ({error})"))),
        }
    }

    /// Waits for a seat that is free.
    async fn seat(&self) -> Seated<'_> {
        let inner = &*self.0;
        let turn = Arc::clone(&inner.turns).acquire_owned().await;
        let seat = inner.free.lock().unwrap_or_else(PoisonError::into_inner).pop();
        match (turn, seat.and_then(|seat| inner.ways.iter().find(|way| way.0 == seat))) {
            (Ok(turn), Some((seat, gate))) => Seated { actions: inner, seat: *seat, gate, _turn: turn },
            // There are as many turns as seats, and nobody closes them.
            _ => std::future::pending().await,
        }
    }
}

/// What a script prints, and one byte more of one that prints too much.
async fn all_of(out: Receiver) -> Vec<u8> {
    let mut all = Vec::new();
    let mut out = out;
    let _ = (&mut out).take(SAID + 1).read_to_end(&mut all).await;
    // Whatever it says beyond that, it is not to wait for anybody to read it.
    let _ = tokio::io::copy(&mut out, &mut tokio::io::sink()).await;
    all
}

#[cfg(test)]
mod tests {
    use super::super::tests::Stand;
    use super::*;
    use crate::secrets::tests::set;

    /// A tile with the action `do`, whose script this is.
    async fn with(script: &str) -> Stand {
        let actions = json!({ "command": "./a.sh", "hosts": ["api.example.com"], "secrets": ["TOKEN"], "can": { "do": { "title": "Do it" } } });
        Stand::with(&[("lamp", json!({ "actions": actions }), &format!("#!/bin/sh\n{script}\n"))], json!({})).await
    }

    async fn runs(stand: &Stand, id: &str, more: Value) -> Value {
        let agreed = json!({ "hosts": ["api.example.com"], "secrets": ["TOKEN"], "actions": { "do": false } });
        let mut asked = json!({ "id": id, "widget": "lamp", "action": "do", "input": { "on": true }, "agreed": agreed, "ms": 10_000 });
        asked.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        stand.asks("action-run", asked).await;
        stand.sent(&format!("{ANSWERS}/{id}"), |_| true).await
    }

    #[tokio::test]
    async fn an_action_answers_and_never_with_a_secret() {
        let stand = with(r#"read asked; echo TOKEN=second-value > $BOARD_SECRETS_OUT; echo "{\"asked\": $asked, \"token\": \"$TOKEN\", \"next\": \"second-value\"}""#).await;
        set(&stand.secrets, "TOKEN", "first-value");
        let answer = runs(&stand, "a1", json!({})).await;
        assert_eq!(answer, json!({ "answer": { "asked": { "action": "do", "input": { "on": true } }, "token": "[secret TOKEN]", "next": "[secret TOKEN]" } }));
        // What it got in the place of its token is what the next one has.
        stand.workspace.write("widgets/lamp/a.sh", "#!/bin/sh\n[ $TOKEN = second-value ] && echo 5\n");
        assert_eq!(runs(&stand, "a2", json!({})).await, json!({ "answer": 5 }));
        assert_eq!(std::fs::read_dir(stand.workspace.path("../action1-out")).unwrap().count() + std::fs::read_dir(stand.workspace.path("../action2-out")).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn how_it_failed_is_said() {
        let stand = with("true").await;
        set(&stand.secrets, "TOKEN", "first-value");
        let mut ids = 0;
        let mut ran = async |script: &str, more: Value| {
            ids += 1;
            stand.workspace.write("widgets/lamp/a.sh", &format!("#!/bin/sh\n{script}\n"));
            let mut answer = runs(&stand, &format!("a{ids}"), more).await;
            let mut text = |name: &str| answer["error"][name].take().as_str().unwrap_or_default().to_owned();
            (text("code"), text("message"))
        };
        let said = |code: &str, message: &str| (code.to_owned(), message.to_owned());
        assert_eq!(ran("true", json!({})).await, said("", ""));
        assert_eq!(ran("echo \"no such lamp, $TOKEN\" >&2; exit 3", json!({})).await, said("failed", "no such lamp, [secret TOKEN] (exited with code 3)"));
        assert_eq!(ran("kill -9 $$", json!({})).await, said("failed", "ended by SIGKILL"));
        assert_eq!(ran("echo not json", json!({})).await.0, "bad_answer");
        assert_eq!(ran("echo 1; echo 2", json!({})).await.0, "bad_answer");
        assert_eq!(ran("yes | head -c 1100000", json!({})).await, said("too_large", "it printed more than 1 MB"));
        assert_eq!(ran("echo waits >&2; exec sleep 30", json!({ "ms": 1000 })).await, said("too_slow", "waits (it did not end within 1 seconds)"));
        assert_eq!(ran("true", json!({ "action": "undo" })).await, said("not_startable", "Widget \"lamp\" has no action \"undo\"."));
        let less = json!({ "hosts": ["api.example.com"], "secrets": [], "actions": { "do": false } });
        assert_eq!(ran("true", json!({ "agreed": less })).await, said("not_agreed", "Widget \"lamp\": the tile asks for more now than was agreed to"));
        std::fs::remove_file(stand.workspace.path("widgets/lamp/a.sh")).unwrap();
        assert_eq!(runs(&stand, "gone", json!({})).await["error"], json!({ "code": "not_startable", "message": "Widget \"lamp\": action script ./a.sh does not exist" }));
    }

    #[tokio::test]
    async fn one_that_finds_no_seat_in_time_is_not_done_later() {
        let stand = with("echo x >> began; until [ -e go ]; do sleep 0.02; done; echo 1").await;
        let goes = |id: &'static str| runs(&stand, id, json!({}));
        let third = async {
            while std::fs::read(stand.workspace.path("widgets/lamp/began")).is_ok_and(|began| began.len() < 4) || !stand.workspace.path("widgets/lamp/began").exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let third = runs(&stand, "a3", json!({ "ms": 100 })).await;
            stand.workspace.write("widgets/lamp/go", "");
            third
        };
        let (first, second, third) = tokio::join!(goes("a1"), goes("a2"), third);
        assert_eq!((first, second, &third["error"]["code"]), (json!({ "answer": 1 }), json!({ "answer": 1 }), &json!("busy")));
        assert_eq!(runs(&stand, "a4", json!({})).await, json!({ "answer": 1 }));
        assert_eq!(stand.workspace.read("widgets/lamp/began"), "x\nx\nx\n");
    }
}
