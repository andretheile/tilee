//! Workspaces that sleep while nobody needs them, and wake when somebody does.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::limits::Wait;
use tilee_rules::agents::Agent;
use tilee_rules::triggers::{Resume, Sync};
use tilee_workspaces::{PageOpen, Reachable, Trigger, When, Why};
use tokio::task::JoinHandle;
use tokio::time::timeout;

use crate::hub::{TIME, hub, ok, refused};
use crate::place::{LONG, MINUTE, Place, not_awake, started, stopped};
use crate::provisioner::{Provisioner, failed};

#[tokio::test]
async fn a_workspace_that_nobody_needs_is_stopped_and_one_that_is_needed_started() {
    let mut place = Place::with(&["anna"]).await;
    let mut page = place.hub.page("anna").await;
    place.hub.passes(0).await;
    place.hub.passes(LONG - 1).await;
    assert!(place.is_not_asked("anna").await);
    place.hub.passes(1).await;
    let question = place.is_asked("anna").await;
    assert_eq!((place.is("anna").await, page.hears("workspace").await["sleep"]["state"].take()), ("falling_asleep".to_owned(), json!("falling_asleep")));
    assert!(place.main.is_idle().await, "its runner has not said yet that it can stop");
    place.says("anna", &question, json!({ "ok": true, "message": "" })).await;
    let job = place.main.job().await;
    place.main.accepts(&job).await;
    place.leaves("anna").await;
    place.main.reports(&job, stopped()).await;
    let since = place.hub.kit.clock.now();
    let sleeps = json!({ "state": "asleep", "since": since, "failed": null, "possible": true, "on": true });
    assert_eq!(place.hub.status("anna").await, json!({ "online": false, "lastSeen": since, "sleep": sleeps }));
    assert_eq!(page.hears("workspace").await["online"], false);
    assert_eq!(page.hears("workspace").await["sleep"], sleeps);
    let numbers = place.hub.kit.numbers.read();
    let states = &numbers.iter().find(|number| number.name == "tilee_workspaces_state").unwrap().values;
    assert_eq!(states.iter().map(|(_, count)| *count).collect::<Vec<_>>(), [0.0, 0.0, 1.0, 0.0].map(tilee_kit::numbers::Value::Level));

    // Two who need it wait for the same start, and are heard in their order.
    let [workspaces, others] = [(); 2].map(|()| place.hub.workspaces.clone());
    let run = tokio::spawn(async move { workspaces.ask("anna", Trigger::new(Sync {}).wakes(Why::Chat)).await });
    let start = place.is_to_start("anna").await;
    let sign_in = tokio::spawn(async move { others.ask("anna", Trigger::new(Resume { agent: Agent::Claude }).wakes(Why::SignIn)).await });
    assert_eq!(page.hears("workspace").await["sleep"]["state"], "waking");
    place.main.accepts(&start).await;
    place.main.reports(&start, started()).await;
    assert!(place.main.is_idle().await);
    assert_eq!(place.is("anna").await, "waking", "until its runner is there");
    place.comes("anna").await;
    assert!(run.await.unwrap().is_ok() && sign_in.await.unwrap().is_ok());
    let runner = place.runners.get_mut("anna").unwrap();
    assert_eq!([runner.hears("trigger").await["type"].take(), runner.hears("trigger").await["type"].take()], ["sync", "resume"]);
    assert_eq!(page.hears("workspace").await["sleep"]["state"], "awake");
    assert_eq!(place.woke_for("anna").await, ["chat"]);
    assert!(place.hub.mails().await.is_empty());
}

#[tokio::test]
async fn it_does_not_sleep_while_its_account_needs_it() {
    let mut place = Place::with(&["anna", "carl"]).await;
    let due = place.in_minutes(35);
    for when in [When::Now, When::Waits(Why::Chat), When::Due(due, Why::Routine)] {
        place.needs("anna", when, "something");
    }
    place.idles().await;
    assert!(place.is_not_asked("anna").await);
    place.is_stopped("carl").await;

    let page = place.opens("anna").await;
    place.needs_no_more();
    let second = place.opens("anna").await;
    assert!(place.wakes("anna", Why::Chat).await.unwrap(), "it is there");
    place.idles().await;
    place.closes(page).await;
    place.idles().await;
    assert!(place.is_not_asked("anna").await);
    // From now on nobody does.
    place.closes(second).await;
    place.hub.passes(LONG - 1).await;
    assert!(place.is_not_asked("anna").await);
    place.hub.passes(1).await;
    place.is_asked("anna").await;
}

#[tokio::test]
async fn a_runner_that_is_busy_is_left_alone_for_a_while() {
    let mut place = Place::with(&["anna"]).await;
    place.idles().await;
    let question = place.is_asked("anna").await;
    place.says("anna", &question, json!({ "ok": false, "message": "an \u{1b}[31magent\u{202e} works" })).await;
    place.hub.logs("sleep.not-now account=@anna why=\"the runner is busy (an  [31magent  works)\"").await;
    assert_eq!(place.is("anna").await, "awake");
    place.hub.passes(5 * MINUTE - 1).await;
    assert!(place.is_not_asked("anna").await);
    place.hub.passes(1).await;
    // Gone before it answered, and there again: what it was asked is asked again.
    let question = place.is_asked("anna").await;
    place.comes("anna").await;
    assert_eq!(place.is("anna").await, "awake");
    place.says("anna", &question, json!({ "ok": true })).await;
    assert!(place.main.is_idle().await, "it was not asked since it connected");
    place.hub.passes(2 * MINUTE - 1).await;
    assert!(place.is_not_asked("anna").await);
    place.hub.passes(1).await;
    place.is_stopped("anna").await;
}

#[tokio::test]
async fn whether_it_may_sleep_at_all() {
    // Whoever has their workspace at home.
    let mut place = Place::with(&["anna", "ben"]).await;
    place.idles().await;
    assert!(place.is_not_asked("ben").await);
    assert_eq!((place.hub.workspaces.may_sleep("ben"), place.hub.workspaces.may_sleep("anna")), (false, true));
    let question = place.is_asked("anna").await;
    place.says("anna", &question, json!({ "ok": false })).await;
    place.hub.logs("(no reason given)").await;

    // An account that does not want it.
    assert_eq!(place.hub.person("anna", "PATCH", "/api/account", r#"{"sleep":1}"#).await, refused(400, "invalid_body"));
    let (status, said) = place.hub.person("anna", "PATCH", "/api/account", r#"{"sleep":false}"#).await;
    let said: Value = serde_json::from_str(&said).unwrap();
    assert_eq!((status, &said["sleep"], &said["workspace"]["sleep"]["on"]), (200, &json!(false), &json!(false)));
    place.idles().await;
    assert!(place.is_not_asked("anna").await);
    place.hub.person("anna", "PATCH", "/api/account", r#"{"sleep":true}"#).await;

    // A machine that does not stop it, or that is not there.
    place.main.lists(&[("anna", true, false)]).await;
    place.idles().await;
    assert!(place.is_not_asked("anna").await && !place.hub.workspaces.may_sleep("anna"));
    place.main.lists(&[("anna", true, true)]).await;
    place.main.leaves(&place.hub).await;
    place.idles().await;
    assert!(place.is_not_asked("anna").await);
    place.main.connects(&place.hub).await;
    place.hub.passes(0).await;
    place.is_stopped("anna").await;

    // A server that lets none sleep any more wakes those that do.
    let mut place = place.starts_again(&[("SLEEP_AFTER", "0")]).await;
    place.main.connects(&place.hub).await;
    place.hub.passes(0).await;
    place.is_started("anna").await;
    assert_eq!(place.woke_for("anna").await, ["setting"]);
    place.idles().await;
    assert!(place.is_not_asked("anna").await && !place.hub.workspaces.may_sleep("anna"));
}

#[tokio::test]
async fn without_a_machine_none_sleeps() {
    let hub = hub().await.again_with(&[("PROVISIONER_SOCKET", "")]).await;
    assert_eq!(hub.status("anna").await, json!({ "online": false, "lastSeen": null }));
    assert!(hub.workspaces.page(&"anna".into()).is_none());
    assert!(!hub.workspaces.wake("anna", Why::Chat).await);
    let _runner = hub.connects("bw_anna", "").await.unwrap();
    assert!(hub.workspaces.wake("anna", Why::Chat).await && !hub.workspaces.may_sleep("anna"));
}

#[tokio::test]
async fn something_is_needed_while_it_falls_asleep() {
    let mut place = Place::with(&["anna"]).await;
    // Its runner has not answered yet: it stays, and what the runner says makes no difference.
    place.idles().await;
    let question = place.is_asked("anna").await;
    assert!(place.wakes("anna", Why::Chat).await.unwrap());
    assert_eq!(place.is("anna").await, "awake");
    place.says("anna", &question, json!({ "ok": true })).await;
    assert!(place.main.is_idle().await);

    // Its machine has not accepted the job yet: that is taken back.
    place.idles().await;
    let stop = place.may_stop("anna").await;
    assert!(place.wakes("anna", Why::Chat).await.unwrap());
    assert_eq!((place.is("anna").await, place.main.accepts(&stop).await), ("awake".to_owned(), refused(409, "job_ended")));

    // Something else came up between the question and the yes.
    place.idles().await;
    let question = place.is_asked("anna").await;
    place.needs("anna", When::Now, "a job runs");
    place.says("anna", &question, json!({ "ok": true })).await;
    place.hub.logs("why=\"a job runs\"").await;
    assert_eq!(place.is("anna").await, "awake");
    place.needs_no_more();

    // It is being stopped: it is started right after that, for whoever waits.
    place.idles().await;
    let stop = place.may_stop("anna").await;
    place.main.accepts(&stop).await;
    let needed = place.wakes("anna", Why::Chat);
    place.leaves("anna").await;
    assert!(place.main.is_idle().await);
    place.main.reports(&stop, stopped()).await;
    place.is_started("anna").await;
    assert!(needed.await.unwrap());
    assert_eq!(place.woke_for("anna").await, ["chat"]);
}

#[tokio::test]
async fn whoever_does_not_wait_hears_at_once_whether_it_is_there() {
    let mut place = Place::with(&["anna"]).await;
    let is_awake = async |place: &Place| place.hub.workspaces.is_awake_for("anna", Why::Routine).await;
    assert!(is_awake(&place).await);
    place.idles().await;
    place.may_stop("anna").await;
    assert!(is_awake(&place).await, "the stop is taken back");
    place.falls_asleep("anna").await;
    assert!(!is_awake(&place).await);
    place.is_started("anna").await;
    assert!(is_awake(&place).await);
    assert_eq!(place.woke_for("anna").await, ["routine"]);
}

#[tokio::test]
async fn a_page_of_its_account_wakes_it() {
    let mut place = Place::asleep().await;
    let page = place.opens("anna").await;
    place.is_started("anna").await;
    place.closes(page).await;
    // One that opens while it is being stopped.
    place.idles().await;
    let stop = place.may_stop("anna").await;
    place.main.accepts(&stop).await;
    let page = place.opens("anna").await;
    place.leaves("anna").await;
    place.main.reports(&stop, stopped()).await;
    place.is_started("anna").await;
    place.closes(page).await;
    // One that closed again before that.
    place.idles().await;
    let stop = place.may_stop("anna").await;
    place.main.accepts(&stop).await;
    place.looks_in("anna").await;
    place.leaves("anna").await;
    place.main.reports(&stop, stopped()).await;
    place.is_started("anna").await;
    assert_eq!(place.woke_for("anna").await, ["page", "page", "page"]);
}

#[tokio::test]
async fn whoever_gives_up_has_it_wake_all_the_same() {
    let mut place = Place::asleep().await;
    let workspaces = place.hub.workspaces.clone();
    assert!(timeout(Duration::from_millis(50), workspaces.wake("anna", Why::Chat)).await.is_err());
    assert_eq!(place.is("anna").await, "waking");
    place.is_started("anna").await;
}

#[tokio::test]
async fn a_workspace_that_does_not_wake() {
    let mut place = Place::asleep().await;
    let mut hears = place.hub.page("anna").await;
    let page = place.opens("anna").await;
    let needed = place.wakes("anna", Why::Chat);
    place.is_not_started("anna", "start_failed").await;
    assert!(!needed.await.unwrap());
    assert_eq!(place.is("anna").await, "asleep, start");
    assert_eq!((hears.hears("workspace").await["sleep"]["failed"].take(), hears.hears("workspace").await["sleep"]["failed"].take()), (Value::Null, json!("start")));
    assert_eq!(place.mails().await, [not_awake("start_failed")]);

    // Nothing starts it again by itself, but its person does. Nobody is written to twice for the same trouble.
    place.hub.passes(LONG).await;
    assert!(place.main.is_idle().await);
    let (status, said) = place.hub.person("anna", "POST", "/api/wake", "").await;
    let said: Value = serde_json::from_str(&said).unwrap();
    assert_eq!((status, &said["workspace"]["sleep"]["state"], &said["workspace"]["sleep"]["failed"]), (202, &json!("waking"), &Value::Null));
    let start = place.is_to_start("anna").await;
    place.main.accepts(&start).await;
    place.main.reports(&start, started()).await;
    place.hub.passes(MINUTE - 1).await;
    assert_eq!(place.is("anna").await, "waking");
    place.hub.passes(1).await;
    assert_eq!(place.is("anna").await, "asleep, start", "its runner did not come");

    // It does later, by itself.
    place.comes("anna").await;
    assert_eq!(place.is("anna").await, "awake");
    assert!(place.mails().await.is_empty());
    place.closes(page).await;
    place.falls_asleep("anna").await;
    let _page = place.opens("anna").await;
    place.is_not_started("anna", "start_failed").await;
    assert_eq!(place.mails().await, [not_awake("start_failed")], "it is another trouble");
}

#[tokio::test]
async fn whoever_waited_finds_it_as_they_heard() {
    let mut place = Place::asleep().await;
    let waits = |place: &Place| {
        let workspaces = place.hub.workspaces.clone();
        tokio::spawn(async move { (workspaces.wake("anna", Why::Chat).await, workspaces.is_waking("anna"), workspaces.sleeps("anna")) })
    };
    let waiting = waits(&place);
    place.is_not_started("anna", "start_failed").await;
    assert_eq!(waiting.await.unwrap(), (false, false, true));
    let waiting = waits(&place);
    place.is_started("anna").await;
    assert_eq!(waiting.await.unwrap(), (true, false, false));
}

#[tokio::test]
async fn a_start_that_takes_too_long_goes_on() {
    let mut place = Place::asleep().await;
    // Its machine is away.
    place.main.leaves(&place.hub).await;
    let _page = place.opens("anna").await;
    place.hub.passes(MINUTE).await;
    assert_eq!((place.is("anna").await, place.hub.person("anna", "POST", "/api/wake", "").await.0), ("waking, start".to_owned(), 202));
    assert_eq!(place.is("anna").await, "waking");
    place.hub.passes(MINUTE).await;
    assert_eq!(place.is("anna").await, "waking, start");
    place.main.connects(&place.hub).await;
    place.is_started("anna").await;
    assert_eq!(place.mails().await, [not_awake("start_failed")]);
}

#[tokio::test]
async fn a_start_for_somebody_else_that_goes_on_is_as_good_for_its_person() {
    let mut place = Place::asleep().await;
    place.main.leaves(&place.hub).await;
    let needed = place.wakes("anna", Why::Viewer);
    place.hub.logs("sleep.waking account=@anna").await;
    place.hub.passes(MINUTE).await;
    assert!(!needed.await.unwrap());
    assert_eq!(place.is("anna").await, "asleep");
    let needed = place.wakes("anna", Why::Chat);
    place.main.connects(&place.hub).await;
    place.is_started("anna").await;
    assert!(needed.await.unwrap() && place.main.is_idle().await);
}

#[tokio::test]
async fn what_is_due_wakes_it_in_time() {
    let mut place = Place::asleep().await;
    place.needs("anna", When::Due(place.in_minutes(40), Why::Routine), "a routine is due");
    place.hub.passes(39 * MINUTE - 1).await;
    assert!(place.main.is_idle().await);
    place.hub.passes(1).await;
    place.is_not_started("anna", "start_failed").await;
    assert_eq!(place.is("anna").await, "asleep, start");
    // It is tried again after a while, for as long as it is due.
    place.hub.passes(5 * MINUTE - 1).await;
    assert!(place.main.is_idle().await);
    place.hub.passes(1).await;
    place.is_started("anna").await;
    place.needs_no_more();
    place.falls_asleep("anna").await;
    // What waits already does so at once.
    place.needs("anna", When::Waits(Why::Chat), "a run waits");
    place.hub.passes(0).await;
    place.is_started("anna").await;
    assert_eq!(place.woke_for("anna").await, ["routine", "routine", "chat"]);
}

#[tokio::test]
async fn what_came_due_after_it_did_not_wake_waits_until_it_is_tried_again() {
    let mut place = Place::asleep().await;
    place.needs("anna", When::Due(place.in_minutes(10), Why::Routine), "a routine is due");
    place.hub.passes(9 * MINUTE).await;
    place.is_not_started("anna", "start_failed").await;
    // Its time came, and its run waits.
    place.hub.passes(MINUTE).await;
    place.needs_no_more();
    place.needs("anna", When::Waits(Why::Routine), "a routine's run waits");
    assert!(!place.hub.workspaces.is_awake_for("anna", Why::Routine).await);
    place.hub.passes(4 * MINUTE - 1).await;
    assert_eq!((place.main.is_idle().await, place.is("anna").await), (true, "asleep, start".to_owned()));
    place.hub.passes(1).await;
    place.is_not_started("anna", "start_failed").await;
    // Its person does not wait for that.
    let needed = place.wakes("anna", Why::Chat);
    place.is_started("anna").await;
    assert!(needed.await.unwrap());
    assert_eq!(place.woke_for("anna").await, ["routine", "routine", "chat"]);
}

#[tokio::test]
async fn a_tile_is_refreshed_while_it_sleeps_though_not_often() {
    let mut place = Place::asleep().await;
    place.needs("anna", When::Refresh(place.in_minutes(10)), "a tile is refreshed");
    place.hub.passes(59 * MINUTE).await;
    assert!(place.main.is_idle().await);
    place.hub.passes(MINUTE).await;
    place.is_started("anna").await;
    // It is no use of the workspace, which had slept: it does again as soon as that is over.
    place.needs_no_more();
    place.needs("anna", When::Refresh(place.in_minutes(4)), "a tile is refreshed");
    place.hub.passes(2 * MINUTE).await;
    place.is_stopped("anna").await;

    // From a time on it is refreshed so often that the workspace does not sleep, however short it slept.
    place.needs_no_more();
    place.needs("anna", When::Window(place.in_minutes(10)), "a tile is refreshed often until 14:00");
    place.hub.passes(10 * MINUTE - 1).await;
    assert!(place.main.is_idle().await);
    place.hub.passes(1).await;
    place.is_started("anna").await;
    place.idles().await;
    assert!(place.is_not_asked("anna").await);
    assert_eq!(place.hub.admin(&["sleep", "anna"]).await.out, ["not asleep: a tile is refreshed often until 14:00"]);
    place.needs_no_more();
    place.hub.passes(0).await;
    place.is_stopped("anna").await;
    assert_eq!(place.woke_for("anna").await, ["scheduled-refresh", "scheduled-refresh"]);
}

#[tokio::test]
async fn for_others_it_wakes_seldom_and_only_for_a_moment() {
    let mut place = Place::asleep().await;
    let slept = place.since("anna").await;
    assert_eq!(place.reachable("anna", Why::Viewer).await, Reachable::Woken);
    let needed = place.wakes("anna", Why::Viewer);
    place.is_started("anna").await;
    assert!(needed.await.unwrap());
    assert_eq!(place.reachable("anna", Why::Viewer).await, Reachable::Now);
    place.hub.passes(2 * MINUTE).await;
    place.is_stopped("anna").await;
    // Once in ten minutes, and what is published as often beside that.
    place.hub.passes(8 * MINUTE - 1).await;
    assert!(!place.wakes("anna", Why::Viewer).await.unwrap());
    let others = [Why::Viewer, Why::Publish, Why::Page];
    let reachable = async |place: &Place| [place.reachable("anna", others[0]).await, place.reachable("anna", others[1]).await, place.reachable("anna", others[2]).await];
    assert_eq!(reachable(&place).await, [Reachable::After(Wait(Duration::from_secs(60))), Reachable::Woken, Reachable::Woken]);
    let needed = place.wakes("anna", Why::Publish);
    place.is_not_started("anna", "start_failed").await;
    assert!(!needed.await.unwrap());
    assert!(!place.wakes("anna", Why::Publish).await.unwrap());
    assert!(slept < place.since("anna").await);
    assert_eq!(place.is("anna").await, "asleep", "its person has no trouble with that");
    let since = place.since("anna").await;
    place.hub.passes(1).await;
    let needed = place.wakes("anna", Why::Viewer);
    place.is_not_started("anna", "start_failed").await;
    assert!(!needed.await.unwrap());
    assert_eq!((place.is("anna").await, place.since("anna").await), ("asleep".to_owned(), since), "as if nothing had been");
    assert_eq!(place.mails().await, [not_awake("start_failed")]);
    assert_eq!(place.woke_for("anna").await, ["viewer", "publish", "viewer"]);
}

#[tokio::test]
async fn what_its_person_was_told_stays_until_they_need_it_again() {
    let mut place = Place::asleep().await;
    let page = place.opens("anna").await;
    place.is_not_started("anna", "start_failed").await;
    place.hub.passes(3 * MINUTE).await;
    let needed = place.wakes("anna", Why::Viewer);
    let start = place.is_to_start("anna").await;
    assert_eq!(place.is("anna").await, "waking, start");
    place.main.reports(&start, failed("start_failed")).await;
    assert!(!needed.await.unwrap());
    assert_eq!(place.is("anna").await, "asleep, start");
    // What is due waits until five minutes after their own try, not that of others.
    place.needs("anna", When::Waits(Why::Chat), "a run waits");
    place.hub.passes(2 * MINUTE - 1).await;
    assert!(place.main.is_idle().await);
    place.hub.passes(1).await;
    place.is_started("anna").await;
    place.needs_no_more();
    place.closes(page).await;

    // They need it while it is woken for others: from then on it is woken for them.
    place.falls_asleep("anna").await;
    place.hub.passes(10 * MINUTE).await;
    let needed = place.wakes("anna", Why::Viewer);
    let start = place.is_to_start("anna").await;
    let _page = place.opens("anna").await;
    place.main.reports(&start, failed("start_failed")).await;
    assert!(!needed.await.unwrap());
    assert_eq!(place.is("anna").await, "asleep, start");
}

#[tokio::test]
async fn somebody_else_sleeps_when_the_machine_is_full() {
    let mut place = Place::with(&["anna", "carl", "dora", "ben"]).await;
    let (carls, doras) = (place.opens("carl").await, place.opens("dora").await);
    place.falls_asleep("anna").await;
    // Carl's last page closed before Dora's.
    place.closes(carls).await;
    place.hub.passes(1).await;
    place.closes(doras).await;
    let needed = place.wakes("anna", Why::Chat);
    place.is_not_started("anna", "memory_budget").await;
    place.is_stopped("carl").await;
    place.is_started("anna").await;
    assert!(needed.await.unwrap() && place.is_not_asked("dora").await);
    let page = place.opens("anna").await;

    // Of those who are left, nobody can.
    let needed = place.wakes("carl", Why::Chat);
    place.is_not_started("carl", "memory_budget").await;
    let question = place.is_asked("dora").await;
    assert_eq!(place.is("carl").await, "waking");
    place.says("dora", &question, json!({ "ok": false, "message": "an agent works" })).await;
    assert!(!needed.await.unwrap());
    assert_eq!(place.is("carl").await, "asleep, full");
    let _dora = place.opens("dora").await;
    assert!(place.hub.workspaces.wake("dora", Why::Chat).await);
    let needed = place.wakes("carl", Why::Chat);
    place.is_not_started("carl", "memory_budget").await;
    assert!(!needed.await.unwrap());
    assert!(place.is_not_asked("anna").await && place.is_not_asked("dora").await && place.is_not_asked("ben").await);
    let mails = place.mails().await;
    assert_eq!(mails.iter().map(|[_, subject, _]| subject.as_str()).collect::<Vec<_>>(), ["Tilee: the workspace of @carl could not be woken"]);

    // One that is woken for others has nobody make room, and neither has one whose account does not want that.
    place.closes(page).await;
    assert!(!place.wakes("anna", Why::Chat).await.is_err());
    let needed = place.wakes("carl", Why::Viewer);
    place.is_not_started("carl", "memory_budget").await;
    assert!(!needed.await.unwrap() && place.is_not_asked("anna").await);
    place.hub.person("anna", "PATCH", "/api/account", r#"{"sleep":false}"#).await;
    let needed = place.wakes("carl", Why::Chat);
    place.is_not_started("carl", "memory_budget").await;
    assert!(!needed.await.unwrap() && place.is_not_asked("anna").await);
}

#[tokio::test]
async fn whoever_is_away_sleeps_sooner_while_a_new_workspace_waits_for_room() {
    let mut place = Place::with(&["anna", "carl"]).await;
    place.hub.sql(&format!("INSERT INTO users (id, handle, name, password, created_at, workspace_mode) VALUES ('emil', 'emil', '', '', '{TIME}', 'provisioned')")).await;
    let (annas, carls) = (place.opens("anna").await, place.opens("carl").await);
    place.hub.passes(3 * MINUTE).await;
    place.closes(carls).await;
    place.hub.passes(3 * MINUTE).await;
    assert!(place.is_not_asked("carl").await, "nobody waits yet");
    place.hub.change("emil", |workspaces, everyone, account| workspaces.make(everyone, account)).await.unwrap();
    place.main.does(failed("memory_budget")).await;
    place.hub.passes(0).await;
    place.is_stopped("carl").await;
    assert!(place.is_not_asked("anna").await, "Anna is there");
    place.main.lists(&[("anna", true, true), ("carl", false, true)]).await;
    assert_eq!(place.main.job().await["handle"], "emil");
    // Nobody waits any more.
    place.closes(annas).await;
    place.hub.passes(3 * MINUTE).await;
    assert!(place.is_not_asked("anna").await);
}

#[tokio::test]
async fn only_whoever_is_on_the_same_machine_makes_room() {
    let mut place = Place::with(&["anna", "carl"]).await;
    let carls = place.opens("carl").await;
    place.falls_asleep("anna").await;
    let other = Provisioner::at(&place.hub, "other").await;
    place.main.lists(&[("anna", false, true)]).await;
    other.lists(&[("carl", true, true)]).await;
    place.closes(carls).await;
    let needed = place.wakes("anna", Why::Chat);
    place.is_not_started("anna", "memory_budget").await;
    assert!(!needed.await.unwrap() && place.is_not_asked("carl").await);
    assert_eq!(place.is("anna").await, "asleep, full");
}

#[tokio::test]
async fn switching_it_off_wakes_it() {
    let mut place = Place::asleep().await;
    assert_eq!(place.hub.person("anna", "PATCH", "/api/account", r#"{"sleep":false}"#).await.0, 200);
    place.is_started("anna").await;
    assert_eq!(place.woke_for("anna").await, ["setting"]);
}

#[tokio::test]
async fn a_machine_does_not_take_the_job_that_stops_it() {
    let mut place = Place::with(&["anna"]).await;
    place.idles().await;
    let stop = place.may_stop("anna").await;
    assert_eq!(place.main.reports(&stop, json!({ "held": true })).await, ok());
    place.hub.passes(89).await;
    assert_eq!(place.is("anna").await, "falling_asleep");
    place.hub.passes(1).await;
    assert_eq!(place.is("anna").await, "awake");
    // Nobody is asked while it holds what it is given, and an operator hears that.
    place.idles().await;
    assert!(place.is_not_asked("anna").await);
    assert_eq!(place.hub.admin(&["sleep", "anna"]).await.out, ["not asleep: the provisioner holds what it is given for its pause"]);
    // It accepts the job that it held, though too late, or connects anew: it goes on.
    assert_eq!(place.main.accepts(&stop).await, refused(409, "job_ended"));
    place.hub.passes(0).await;
    let stop = place.may_stop("anna").await;
    place.main.reports(&stop, json!({ "held": true })).await;
    place.hub.passes(90).await;
    place.main.connects(&place.hub).await;
    assert!(place.main.is_idle().await);
    place.hub.passes(5 * MINUTE).await;
    let stop = place.may_stop("anna").await;
    // It refuses this one.
    assert_eq!(place.main.reports(&stop, failed("busy")).await, ok());
    assert_eq!(place.is("anna").await, "awake");
    // It went away with it.
    place.hub.passes(5 * MINUTE).await;
    place.may_stop("anna").await;
    place.main.leaves(&place.hub).await;
    place.hub.passes(90).await;
    assert_eq!(place.is("anna").await, "awake");
    place.main.connects(&place.hub).await;
    assert!(place.main.is_idle().await);
}

#[tokio::test]
async fn it_is_stopped_six_times_an_hour_at_most() {
    let mut place = Place::with(&["anna"]).await;
    let stops: Vec<_> = (0..5).map(|n| format!("('pj_{n}', 'anna', 'stop', 'done', '{TIME}', '2026-06-01T12:20:00.000Z')")).collect();
    place.hub.sql(&format!("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES {}", stops.join(","))).await;
    place.falls_asleep("anna").await;
    let needed = place.wakes("anna", Why::Viewer);
    place.is_started("anna").await;
    assert!(needed.await.unwrap());
    place.hub.passes(49 * MINUTE).await;
    assert!(place.is_not_asked("anna").await);
    place.hub.passes(MINUTE).await;
    place.is_asked("anna").await;
}

#[tokio::test]
async fn what_the_machine_says_is_believed_when_nothing_goes_on() {
    let mut place = Place::asleep().await;
    // Said before it was stopped.
    place.main.lists(&[("anna", true, true)]).await;
    assert_eq!(place.is("anna").await, "asleep");
    place.hub.passes(MINUTE).await;
    place.main.lists(&[("anna", true, true)]).await;
    assert_eq!(place.is("anna").await, "awake", "somebody started it on the machine, and its runner is on its way");
    place.main.lists(&[("anna", false, true)]).await;
    assert_eq!(place.is("anna").await, "awake");
    place.hub.passes(MINUTE).await;
    place.main.lists(&[("anna", false, true)]).await;
    assert_eq!(place.is("anna").await, "asleep");
    // Its runner says it best.
    place.comes("anna").await;
    assert_eq!(place.is("anna").await, "awake");
    place.hub.passes(MINUTE).await;
    place.main.lists(&[("anna", false, true)]).await;
    assert_eq!(place.is("anna").await, "awake");
}

#[tokio::test]
async fn a_machine_that_does_not_start_it() {
    let mut place = Place::asleep().await;
    place.main.lists(&[("anna", false, false)]).await;
    let page = place.opens("anna").await;
    place.hub.passes(MINUTE - 1).await;
    assert_eq!((place.is("anna").await, place.main.is_idle().await), ("asleep".to_owned(), true));
    place.hub.passes(1).await;
    assert_eq!(place.is("anna").await, "asleep, start");
    assert_eq!(place.mails().await.len(), 1);
    assert_eq!(place.hub.admin(&["wake", "anna"]).await.out, ["not awake: the provisioner does not start this workspace (PROVISION_SLEEP, allow-sleep)"]);
    // It does again while somebody waits.
    place.hub.person("anna", "POST", "/api/wake", "").await;
    assert_eq!(place.is("anna").await, "asleep");
    place.main.lists(&[("anna", false, true)]).await;
    place.is_started("anna").await;
    place.closes(page).await;
}

#[tokio::test]
async fn a_restart_ends_nothing_that_goes_on() {
    // It wakes: its runner comes to the hub that started.
    let mut place = Place::asleep().await;
    place.looks_in("anna").await;
    let start = place.is_to_start("anna").await;
    place.main.accepts(&start).await;
    let mut place = place.starts_again(&[]).await;
    assert_eq!(place.is("anna").await, "waking");
    place.main.connects(&place.hub).await;
    assert_eq!(place.main.reports(&start, started()).await, ok());
    place.comes("anna").await;
    assert_eq!(place.is("anna").await, "awake");

    // It is being stopped, which goes on.
    place.idles().await;
    let stop = place.may_stop("anna").await;
    place.main.accepts(&stop).await;
    let mut place = place.starts_again(&[]).await;
    assert_eq!(place.is("anna").await, "falling_asleep");
    place.main.connects(&place.hub).await;
    assert!(place.main.is_idle().await);
    assert_eq!(place.main.reports(&stop, stopped()).await, ok());
    assert_eq!(place.is("anna").await, "asleep");

    // A machine that had not taken the job does not get it any more: the runner's yes may be over.
    place.looks_in("anna").await;
    place.is_started("anna").await;
    place.idles().await;
    let stop = place.may_stop("anna").await;
    let mut place = place.starts_again(&[]).await;
    assert_eq!(place.is("anna").await, "awake");
    place.main.connects(&place.hub).await;
    assert!(place.main.is_idle().await);
    assert_eq!(place.main.accepts(&stop).await, refused(409, "job_ended"));
}

#[tokio::test]
async fn a_trouble_is_mailed_once_across_restarts() {
    let mut place = Place::asleep().await;
    place.looks_in("anna").await;
    place.is_not_started("anna", "start_failed").await;
    assert_eq!(place.mails().await.len(), 1);
    let mut place = place.starts_again(&[]).await;
    place.main.connects(&place.hub).await;
    assert_eq!(place.is("anna").await, "asleep, start");
    place.looks_in("anna").await;
    place.is_not_started("anna", "memory_budget").await;
    place.hub.kit.work.settled().await;
    assert_eq!(place.is("anna").await, "asleep, full");
    assert!(place.mails().await.is_empty());
}

/// Numbers that look like chance, the same ones each time.
struct Dice(u64);

impl Dice {
    fn throw(&mut self, sides: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % sides
    }
}

/// Anna's workspace on its machine, both of which do what they are told, or what the dice say.
struct Storm {
    place: Place,
    dice: Dice,
    pages: Vec<PageOpen>,
    /// The container runs.
    runs: bool,
    /// What the machine was given and has not begun.
    jobs: Vec<Value>,
    /// What it accepted and does now.
    does: Option<Value>,
    /// Who needed the workspace and waited for it.
    waiting: Vec<JoinHandle<bool>>,
}

impl Storm {
    /// The runner answers what it is asked. `calm`: it can always be stopped.
    async fn answers(&mut self, calm: bool) {
        while let Some(runner) = self.place.runners.get_mut("anna")
            && let Some(asked) = runner.has_heard("trigger", Duration::ZERO).await
        {
            if asked["type"] == "sleep" && (calm || self.dice.throw(4) > 0) {
                let can = calm || self.dice.throw(3) > 0;
                self.place.says("anna", asked["id"].as_str().unwrap(), json!({ "ok": can })).await;
            }
        }
    }

    async fn takes_a_job(&mut self) {
        if let Some(line) = &mut self.place.main.line {
            self.jobs.extend(line.has_heard("job", Duration::from_millis(3)).await);
        }
    }

    /// The machine begins the oldest job that it has, unless the hub does not want that any more, or ends what it does.
    async fn works(&mut self) {
        if let Some(job) = self.does.take() {
            self.runs = job["type"] == "start";
            if !self.runs && self.place.runners.contains_key("anna") {
                self.place.leaves("anna").await;
            }
            self.place.main.reports(&job, if self.runs { started() } else { stopped() }).await;
        } else if !self.jobs.is_empty() {
            let job = self.jobs.remove(0);
            self.does = (self.place.main.accepts(&job).await == ok()).then_some(job);
        }
    }

    async fn something_happens(&mut self) {
        // Little time passes while its machine has something to do, and that is when it matters what happens.
        let is_quick = self.does.is_some() || !self.jobs.is_empty();
        match self.dice.throw(if is_quick { 12 } else { 24 }) {
            0 | 1 => self.pages.push(self.place.opens("anna").await),
            2..5 => {
                if let Some(page) = self.pages.pop() {
                    self.place.closes(page).await;
                }
            }
            5 if self.runs => self.place.comes("anna").await,
            6 if self.place.runners.contains_key("anna") => self.place.leaves("anna").await,
            7 if self.place.main.line.is_some() => self.place.main.leaves(&self.place.hub).await,
            8 | 9 => self.is_connected().await,
            10 | 11 if !self.jobs.is_empty() => {
                let job = self.jobs.remove(0);
                let what = [json!({ "held": true }), failed("memory_budget"), failed("start_failed")][self.dice.throw(3) as usize].take();
                self.place.main.reports(&job, what).await;
            }
            12 => {
                let what = [When::Now, When::Waits(Why::Chat), When::Refresh(self.place.in_minutes(1))][self.dice.throw(3) as usize];
                self.place.needs("anna", what, "something");
            }
            13..16 => self.place.needs_no_more(),
            _ => {
                let minutes = [1, 6, 30][self.dice.throw(3) as usize];
                self.place.hub.passes(minutes * MINUTE).await;
            }
        }
        if self.dice.throw(2) == 0 {
            self.takes_a_job().await;
            self.works().await;
        }
        if self.dice.throw(6) == 0 {
            let why = [Why::Chat, Why::Viewer, Why::Publish][self.dice.throw(3) as usize];
            self.waiting.push(self.place.wakes("anna", why));
        }
        self.answers(false).await;
    }

    async fn is_connected(&mut self) {
        if self.place.main.line.is_none() {
            self.jobs.clear();
            self.place.main.connects(&self.place.hub).await;
        }
    }

    /// Everybody does what they should, for a minute.
    async fn is_calm(&mut self) {
        self.is_connected().await;
        self.place.main.lists(&[("anna", self.runs, true)]).await;
        for _ in 0..4 {
            self.takes_a_job().await;
            self.works().await;
            if self.runs && !self.place.runners.contains_key("anna") {
                self.place.comes("anna").await;
            }
            self.answers(true).await;
        }
        self.place.hub.passes(MINUTE).await;
    }
}

async fn storm(seed: u64) {
    let place = Place::with(&["anna"]).await;
    let mut storm = Storm { place, dice: Dice(seed * 0x9e37_79b9), pages: Vec::new(), runs: true, jobs: Vec::new(), does: None, waiting: Vec::new() };
    for round in 0..30 {
        for step in 0..10 {
            storm.something_happens().await;
            let stops = "SELECT COUNT(*) FROM workspace_jobs WHERE type = 'stop' AND state IN ('queued', 'sent', 'held')";
            let stops: u32 = storm.place.hub.ask(|everyone| everyone.db().query_one(stops, [], |row| row.get(0)).unwrap()).await;
            assert!(storm.pages.is_empty() || stops == 0, "{seed}, {round}, {step}: it is stopped while a page is open");
        }
        for _ in 0..3 {
            storm.is_calm().await;
        }
        let is = storm.place.is("anna").await;
        // A page is open: it is there, or its person can try again.
        assert!(storm.pages.is_empty() || ["awake", "asleep, start", "asleep, full"].contains(&is.as_str()), "{seed}, {round}: {is}");
        for waits in storm.waiting.drain(..) {
            timeout(Duration::from_secs(5), waits).await.unwrap_or_else(|_| panic!("{seed}, {round}: somebody waits for ever")).unwrap();
        }
    }

    // Its person tries again, and nobody needs it after that.
    storm.place.needs_no_more();
    storm.pages.clear();
    storm.place.hub.person("anna", "POST", "/api/wake", "").await;
    for _ in 0..3 {
        storm.is_calm().await;
    }
    assert_eq!((storm.place.is("anna").await, storm.place.hub.workspaces.is_there("anna")), ("awake".to_owned(), true), "{seed}");
    for _ in 0..40 {
        storm.is_calm().await;
    }
    assert_eq!((storm.place.is("anna").await, storm.runs), ("asleep".to_owned(), false), "{seed}");
}

#[test]
fn whatever_happens_it_wakes_and_sleeps_in_the_end() {
    std::thread::scope(|storms| {
        for seed in 1..=10 {
            storms.spawn(move || tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(storm(seed)));
        }
    });
}
