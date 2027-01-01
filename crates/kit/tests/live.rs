//! Live connections, as their readers see them.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::response::IntoResponse as _;
use http_body_util::BodyExt as _;
use serde_json::json;
use tilee_kit::live::{Event, Live, Stream, Topic};
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Kit, Log, Tuning};
use tokio::time::{Instant, timeout};

fn account(id: &str) -> Topic {
    Topic::Account(id.into())
}

/// What a browser has of a connection.
struct Reader(Body);

impl Reader {
    /// It has read the greeting.
    async fn of(stream: Stream) -> Self {
        let mut reader = Self(stream.into_response().into_body());
        let hello = reader.next().await.unwrap();
        let wait: u64 = hello.strip_prefix("retry: ").and_then(|rest| rest.strip_suffix("\n: connected\n\n")).unwrap().parse().unwrap();
        assert!((2000..=10_000).contains(&wait), "{hello}");
        reader
    }

    /// The next piece; `None` at the end, and also when the connection broke.
    async fn next(&mut self) -> Option<String> {
        let frame = self.0.frame().await?.ok()?;
        Some(String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap())
    }

    async fn is_quiet(&mut self) -> bool {
        timeout(Duration::from_millis(1), self.0.frame()).await.is_err()
    }
}

#[tokio::test(start_paused = true)]
async fn who_hears_a_topic_is_told_in_order() {
    let live = Live::new();
    let mut anna = Reader::of(live.open().hearing(account("anna")).hearing(account("anna")).hearing(Topic::Operators)).await;
    let mut ben = Reader::of(live.open().hearing(account("ben"))).await;
    live.tell(&account("anna"), &Event::new("data", &json!({ "tile": "todo" })));
    live.tell(&account("anna"), &Event::changed("now"));
    live.tell(&Topic::Operators, &Event::changed("notices"));
    assert_eq!(anna.next().await.unwrap(), "event: data\ndata: {\"tile\":\"todo\"}\n\n");
    assert_eq!(anna.next().await.unwrap(), "event: now\ndata: {}\n\n");
    assert_eq!(anna.next().await.unwrap(), "event: notices\ndata: {}\n\n");
    assert!(anna.is_quiet().await && ben.is_quiet().await);

    live.tell_everybody(&Event::changed("server"));
    assert_eq!((anna.next().await, ben.next().await), (Some("event: server\ndata: {}\n\n".into()), Some("event: server\ndata: {}\n\n".into())));

    // Whoever leaves hears nothing any more, and nothing is kept for them.
    assert_eq!((live.hearing(&account("anna")), live.hearing(&account("ben"))), (1, 1));
    drop(anna);
    assert_eq!((live.hearing(&account("anna")), live.hearing(&account("ben"))), (0, 1));
    assert_eq!(live.present(), ["ben".into()]);
}

#[tokio::test(start_paused = true)]
async fn something_comes_now_and_then_so_that_nobody_between_ends_it() {
    let live = Live::new();
    let mut reader = Reader::of(live.open()).await;
    let began = Instant::now();
    assert_eq!((reader.next().await.unwrap().as_str(), reader.next().await.unwrap().as_str()), (": keepalive\n\n", ": keepalive\n\n"));
    assert_eq!(began.elapsed().as_secs(), 50);
}

#[tokio::test(start_paused = true)]
async fn a_visitor_is_told_some_of_it_in_other_words() {
    let live = Live::new();
    let of_todo = |event: &Event| (event.about.as_deref() == Some("todo")).then(|| Event::changed("tile"));
    let mut visitor = Reader::of(live.open().hearing_as(account("anna"), of_todo)).await;
    live.tell(&account("anna"), &Event::changed("data").about("mail"));
    live.tell(&account("anna"), &Event::new("data", &json!({ "secret": 1 })).about("todo"));
    assert_eq!(visitor.next().await.unwrap(), "event: tile\ndata: {}\n\n");
    assert!(visitor.is_quiet().await);
}

#[tokio::test(start_paused = true)]
async fn an_event_can_tell_each_what_is_for_them_alone() {
    let live = Live::new();
    let of = |session: &str| Caller::new("anna", By::Session { person: "anna".into(), session: session.into() }, |_| Ok(true));
    let mut phone = Reader::of(live.open().of(&of("phone")).hearing(account("anna"))).await;
    let mut laptop = Reader::of(live.open().of(&of("laptop")).hearing(account("anna"))).await;
    let mut nobody = Reader::of(live.open().hearing(account("anna"))).await;
    let session = |caller: Option<&Caller>| caller.map(|caller| if let By::Session { session, .. } = &caller.by { session.to_string() } else { String::new() });
    live.tell(&account("anna"), &Event::for_each("file", move |caller| json!({ "for": session(caller) })));
    assert_eq!(phone.next().await.unwrap(), "event: file\ndata: {\"for\":\"phone\"}\n\n");
    assert_eq!(laptop.next().await.unwrap(), "event: file\ndata: {\"for\":\"laptop\"}\n\n");
    assert_eq!(nobody.next().await.unwrap(), "event: file\ndata: {\"for\":null}\n\n");
}

#[tokio::test(start_paused = true)]
async fn one_too_many_ends_the_oldest_which_waits_before_it_comes_back() {
    let live = Live::new();
    let open = || live.open().at_most(2, "anna").hearing(account("anna"));
    let mut first = Reader::of(open()).await;
    let mut second = Reader::of(open()).await;
    let _other = Reader::of(live.open().at_most(2, "ben")).await;
    assert!(first.is_quiet().await);
    let mut third = Reader::of(open()).await;
    assert_eq!((first.next().await, first.next().await), (Some("retry: 60000\n\n".into()), None));
    live.tell(&account("anna"), &Event::changed("now"));
    assert!(second.next().await.is_some() && third.next().await.is_some());
}

#[tokio::test(start_paused = true)]
async fn a_reader_who_falls_behind_is_cut_off_and_holds_nobody_up() {
    let live = Live::new();
    let kept = Arc::new(());
    let mut slow = Reader::of(live.open().hearing(account("anna")).keeping(Arc::clone(&kept))).await;
    let mut quick = Reader::of(live.open().hearing(account("anna"))).await;
    let large = Event::new("data", &"x".repeat(1024 * 1024));
    for _ in 0..2 {
        live.tell(&account("anna"), &large);
        assert!(quick.next().await.is_some());
    }
    assert_eq!(live.hearing(&account("anna")), 2);
    live.tell(&account("anna"), &large);
    assert_eq!((live.hearing(&account("anna")), Arc::strong_count(&kept)), (1, 1));
    assert!(quick.next().await.is_some());
    assert!(slow.0.frame().await.unwrap().is_err(), "the connection breaks, so that the page knows that it missed something");
}

#[tokio::test(start_paused = true)]
async fn the_hub_can_speak_to_one_and_end_it() {
    let live = Live::new();
    let stream = live.open().hearing(Topic::Page("anna".into()));
    let line = stream.line();
    let mut reader = Reader::of(stream).await;
    line.tell(&Event::changed("hello"));
    assert_eq!(reader.next().await.unwrap(), "event: hello\ndata: {}\n\n");
    let over = tokio::spawn({
        let line = line.clone();
        async move { line.over().await }
    });
    line.tell(&Event::changed("bye"));
    live.end(&Topic::Page("anna".into()));
    over.await.unwrap();
    // What was told before still comes.
    assert_eq!((reader.next().await, reader.next().await), (Some("event: bye\ndata: {}\n\n".into()), None));
    line.tell(&Event::changed("late"));
    line.over().await;
}

#[tokio::test(start_paused = true)]
async fn when_the_hub_ends_all_come_back_spread_over_a_time() {
    let live = Live::new();
    let mut readers = Vec::new();
    for _ in 0..200 {
        readers.push(Reader::of(live.open()).await);
    }
    let ends = tokio::spawn({
        let live = live.clone();
        async move { live.end_all(Duration::from_secs(1)).await }
    });
    let mut waits = Vec::new();
    for mut reader in readers {
        let wait = reader.next().await.unwrap();
        waits.push(wait.strip_prefix("retry: ").unwrap().trim_end().parse::<u64>().unwrap());
        assert_eq!(reader.next().await, None);
    }
    ends.await.unwrap();
    // 25 milliseconds for each.
    assert!(waits.iter().all(|wait| (2000..=5000).contains(wait)) && waits.iter().max() > waits.iter().min(), "{waits:?}");
    assert_eq!(live.open().into_response().into_body().collect().await.unwrap().to_bytes().split(|byte| *byte == b'\n').count(), 4, "one that comes late is over at once");
}

#[tokio::test]
async fn it_ends_with_the_right_that_opened_it() {
    let data = tempfile::tempdir().unwrap();
    let env: Env = [("DATA_DIR", data.path().to_str().unwrap())].into_iter().collect();
    let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
    let caller = |person: &str, holds: &Arc<AtomicBool>| {
        let holds = Arc::clone(holds);
        Caller::new("club", By::Session { person: person.into(), session: person.into() }, move |_| Ok(holds.load(Ordering::SeqCst)))
    };
    let (annas, bens) = (Arc::new(AtomicBool::new(true)), Arc::new(AtomicBool::new(true)));
    let mut anna = Reader::of(kit.live.open().of(&caller("anna", &annas))).await;
    let mut ben = Reader::of(kit.live.open().of(&caller("ben", &bens))).await;
    kit.end_those_who_may_not(None).await;
    assert!(anna.is_quiet().await && ben.is_quiet().await);
    annas.store(false, Ordering::SeqCst);
    kit.end_those_who_may_not(Some("ben")).await;
    assert!(anna.is_quiet().await, "only Ben's were asked about");
    kit.end_those_who_may_not(Some("anna")).await;
    assert_eq!(anna.next().await, None);
    bens.store(false, Ordering::SeqCst);
    kit.end_those_who_may_not(Some("club")).await;
    assert_eq!(ben.next().await, None);
}

/// Time passes here while nobody has anything to do, and a look into the files does not count as that: so it is real.
#[tokio::test]
async fn a_session_with_a_new_secret_comes_back_a_moment_later() {
    let data = tempfile::tempdir().unwrap();
    let env: Env = [("DATA_DIR", data.path().to_str().unwrap())].into_iter().collect();
    let kit = Arc::new(Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap());
    let of = |session: &str| Caller::new("anna", By::Session { person: "anna".into(), session: session.into() }, |_| Ok(false));
    let mut here = Reader::of(kit.live.open().of(&of("here"))).await;
    let mut elsewhere = Reader::of(kit.live.open().of(&of("elsewhere"))).await;
    kit.end_those_before_renewal(&"anna".into(), "here").await;
    assert_eq!(elsewhere.next().await, None);
    assert!(here.is_quiet().await, "its answer with the new secret is on the way");
    assert_eq!(here.next().await, None);
}

#[test]
fn a_part_of_the_hub_can_hear_everything() {
    let live = Live::new();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let hears = Arc::clone(&heard);
    live.watch(move |topic, event| hears.lock().unwrap().push((topic.clone(), event.name, event.about.clone())));
    live.tell(&account("anna"), &Event::changed("data").about("todo"));
    assert_eq!(*heard.lock().unwrap(), [(account("anna"), "data", Some("todo".into()))]);
}
