//! What becomes of the hub's mails, at a stand-in relay: whom they reach, when they are tried again, how many may go,
//! and what is left when the hub ends.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tempfile::TempDir;
use tilee_kit::limits::Wait;
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Clock, Console, Everyone, Kit, Log, Refusal, Time, Tuning, numbers};
use tilee_mail::{CodeFor, Post, Posted};
use tilee_net::{Net, Parts};
use tilee_rules::Language;
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::{Mail, Purpose, Report, Workspace};
use tilee_stand_ins::{Certificate, Fault, RELAY_PASSWORD, RELAY_USER, Received, RelayStandIn};

const NOW: Time = Time(1_798_099_200_000);
const CODE: Mail<'_> = Mail::Code { purpose: Purpose::SignUp, code: "12345678" };
const ADDED: Mail<'_> = Mail::PasskeyAdded { handle: "anna" };
const TOLD: Mail<'_> = Mail::Told { about: None, text: "The bins go out today." };
const MINUTE: i64 = 60_000;
const NO_MAIL: [(&str, &str); 5] = [("MAIL_FROM", ""), ("SMTP_HOST", ""), ("SMTP_USER", ""), ("SMTP_PASSWORD_FILE", ""), ("SMTP_PORT", "")];

/// A hub that has nothing but its mail.
struct Hub {
    kit: Arc<Kit>,
    post: Post,
    log: Arc<Mutex<Vec<String>>>,
}

/// What stays when a hub ends.
struct World {
    relay: RelayStandIn,
    certificate: Certificate,
    data: TempDir,
}

impl World {
    async fn new() -> Self {
        let certificate = Certificate::of(&["127.0.0.1"]);
        let data = tempfile::tempdir().unwrap();
        fs::write(data.path().join("password"), RELAY_PASSWORD).unwrap();
        Self { relay: RelayStandIn::start(&certificate).await, certificate, data }
    }

    fn env(&self) -> Vec<(&'static str, String)> {
        vec![
            ("MODE", "server".into()),
            ("PUBLIC_ORIGIN", "https://board.example.org".into()),
            ("DATA_DIR", self.data.path().display().to_string()),
            ("MAIL_FROM", "Tilee <no-reply@example.org>".into()),
            ("SMTP_HOST", "127.0.0.1".into()),
            ("SMTP_PORT", self.relay.address.port().to_string()),
            ("SMTP_USER", RELAY_USER.into()),
            ("SMTP_PASSWORD_FILE", self.data.path().join("password").display().to_string()),
        ]
    }

    /// A hub on this data, whose relay was looked for.
    async fn hub(&self, more: &[(&'static str, &str)]) -> Hub {
        let hub = self.open(more).unwrap();
        hub.kit.work.settled().await;
        hub
    }

    fn open(&self, more: &[(&'static str, &str)]) -> Result<Hub, String> {
        let env = self.env();
        let env: Env = env.iter().map(|(name, value)| (*name, &value[..])).chain(more.iter().copied()).collect();
        let log = Arc::new(Mutex::new(Vec::new()));
        let lines = Arc::clone(&log);
        // Without the time of each line.
        let log_to = Log::new(Box::new(move |line| lines.lock().unwrap().push(line[25..].replacen("info  ", "", 1).replacen("warn  ", "", 1))));
        let clock = Clock::new();
        clock.set(Some(NOW));
        let waits = HashMap::from([("mail-down".to_owned(), Duration::from_millis(50))]);
        let kit = Kit::open(&env, Tuning::trial(HashMap::new(), waits, HashMap::new()), clock, log_to).map_err(|wrong| wrong.to_string())?;
        let net = Net::new(Parts { authorities: vec![self.certificate.pem()], ..Parts::default() }).unwrap();
        let post = Post::open(&kit, &env, &net).map_err(|wrong| wrong.to_string())?;
        Ok(Hub { kit, post, log })
    }

    fn status(&self) -> Value {
        serde_json::from_slice(&fs::read(self.data.path().join("mail-status.json")).unwrap()).unwrap()
    }

    /// Gives an operator's command, and has its exit code and what it says.
    async fn commands(&self, words: &[&str], more: &[(&'static str, &str)]) -> (u8, String) {
        let env = self.env();
        let env: Env = env.iter().map(|(name, value)| (*name, &value[..])).chain(more.iter().copied()).collect();
        let net = Net::new(Parts { authorities: vec![self.certificate.pem()], ..Parts::default() }).unwrap();
        let (said, words): (_, Vec<_>) = (Arc::new(Said::default()), words.iter().map(|&word| word.to_owned()).collect());
        let console: Arc<dyn Console> = Arc::<Said>::clone(&said);
        let open = || Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ())));
        let code = tilee_mail::commands(&net).run(&words, &env, console, open).await;
        let said = said.0.lock().unwrap().join("\n").replace(&self.relay.address.port().to_string(), "587");
        (code, said)
    }
}

#[derive(Default)]
struct Said(Mutex<Vec<String>>);

impl Console for Said {
    fn out(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }

    fn say(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }

    fn read(&self, _: u64) -> io::Result<Vec<u8>> {
        Ok(Vec::new())
    }
}

impl Hub {
    /// Does something in one step.
    async fn step<T: Send + 'static>(&self, step: impl FnOnce(&Post, &Everyone<'_>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let post = self.post.clone();
        let done = self.kit.change_all(move |everyone| step(&post, everyone)).await;
        self.kit.work.settled().await;
        done
    }

    async fn tell(&self, person: &'static str, mail: Mail<'static>) -> Posted {
        self.step(move |post, everyone| Ok(post.tell(everyone, person, &mail)?)).await.unwrap()
    }

    async fn answer(&self, to: &str, what: CodeFor, mail: Option<Mail<'static>>) -> Posted {
        let to = address(to);
        self.step(move |post, everyone| Ok(post.answer(everyone, &to, Language::En, what, mail.as_ref())?)).await.unwrap()
    }

    /// Somebody whose board speaks German.
    async fn with(self, person: &'static str, address: Option<&'static str>) -> Self {
        self.sql(format!(
            "INSERT INTO users (id, handle, name, password, created_at, language) VALUES ('{person}', '{person}', '{person}', 'x', '2026-01-01T00:00:00.000Z', 'de')"
        ))
        .await;
        if let Some(address) = address {
            self.sql(format!(
                "INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES ('{person}', '{}', '{address}', '2026-01-01T00:00:00.000Z')",
                address.to_lowercase()
            ))
            .await;
        }
        self
    }

    async fn sql(&self, sql: String) {
        self.step(move |_, everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// How many mails wait. Whoever runs the server can read that too, if it sends mail at all.
    async fn waiting(&self) -> i64 {
        let waiting = self.step(|_, everyone| Ok(everyone.db().query_one("SELECT COUNT(*) FROM mail_waiting", [], |row| row.get(0))?)).await.unwrap();
        let shown: Vec<_> = self.kit.numbers.read().into_iter().filter(|number| number.name == "tilee_mail_waiting").flat_map(|number| number.values).collect();
        assert_eq!(shown, if self.post.is_set_up() { vec![(Vec::new(), numbers::Value::Level(waiting as f64))] } else { Vec::new() });
        waiting
    }

    /// Lets time go by, and what is due then happen.
    async fn later(&self, ms: i64) {
        self.kit.clock.move_by(ms);
        self.kit.work.round("mail").await;
        self.kit.work.settled().await;
    }

    /// What the log says since it was asked last.
    fn log(&self) -> Vec<String> {
        std::mem::take(&mut *self.log.lock().unwrap())
    }

    async fn says(&self, line: &str) {
        while !self.log.lock().unwrap().iter().any(|said| said.starts_with(line)) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}

fn address(of: &str) -> EmailAddress {
    EmailAddress::read(of).unwrap()
}

/// The lines with their references hidden, which all have eight digits.
fn without_references(log: Vec<String>) -> Vec<String> {
    let hidden = |line: String| match line.split_once("ref=") {
        Some((before, after)) => {
            assert!(after[..8].bytes().all(|digit| digit.is_ascii_hexdigit()), "{line}");
            format!("{before}ref=…{}", &after[8..])
        }
        None => line,
    };
    log.into_iter().map(hidden).collect()
}

fn subjects(mails: &[Received]) -> Vec<(&str, &str)> {
    mails.iter().map(|mail| (&mail.to[..], &mail.subject[..])).collect()
}

#[tokio::test]
async fn a_person_is_told_in_their_language_at_their_address() {
    let world = World::new().await;
    let hub = world.hub(&[]).await.with("anna", Some("Anna@example.org")).await.with("ben", None).await;
    assert!(hub.post.is_set_up());
    assert_eq!(hub.log(), [format!("mail.ready relay=\"127.0.0.1:{} starttls\"", world.relay.address.port())]);
    assert_eq!((world.relay.logins(), world.relay.mails().len()), (1, 0));

    assert_eq!(hub.tell("anna", ADDED).await, Posted::Yes);
    assert_eq!(hub.tell("ben", ADDED).await, Posted::NoAddress);
    let mails = world.relay.mails();
    assert_eq!(subjects(&mails), [("Anna@example.org", &ADDED.letter("Tilee", Language::De).subject[..])]);
    assert_eq!(mails[0].client_name, "board.example.org");
    assert_eq!(without_references(hub.log()), ["mail.sent kind=passkey-added ref=… reply=\"250 2.0.0\"", "mail.no-address kind=passkey-added"]);

    // Somebody who may not use their board hears what concerns the ways into it, and nothing else.
    hub.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'anna'".into()).await;
    assert_eq!(hub.tell("anna", TOLD).await, Posted::NoAddress);
    assert_eq!(hub.tell("anna", Mail::WorkspaceReady { origin: "https://board.example.org" }).await, Posted::NoAddress);
    assert_eq!(hub.tell("anna", ADDED).await, Posted::Yes);
    assert_eq!((world.relay.mails().len(), hub.waiting().await), (2, 0));
}

#[tokio::test]
async fn nothing_goes_out_of_a_step_that_is_not_kept() {
    let world = World::new().await;
    let hub = world.hub(&[("MAIL_PER_HOUR", "1")]).await;
    let refused = hub
        .step(|post, everyone| -> Answer<()> {
            assert_eq!(post.answer(everyone, &address("anna@example.org"), Language::En, CodeFor::Known, Some(&CODE))?, Posted::Yes);
            Err(Refusal::unknown("not_found", "no"))
        })
        .await;
    assert!(refused.is_err());
    hub.later(MINUTE).await;
    assert_eq!((world.relay.connections(), hub.waiting().await), (1, 0));
    // Nor did it take the hour's one place.
    assert_eq!(hub.answer("anna@example.org", CodeFor::Known, Some(CODE)).await, Posted::Yes);
    assert_eq!(hub.answer("anna@example.org", CodeFor::Known, Some(CODE)).await, Posted::Full(Wait(Duration::from_secs(60 * 60))));
}

#[tokio::test]
async fn a_mail_is_tried_three_times_within_a_minute() {
    let world = World::new().await;
    let hub = world.hub(&[]).await.with("anna", Some("anna@example.org")).await;
    hub.log();
    world.relay.fail(Fault::MessageLater);
    hub.tell("anna", ADDED).await;
    hub.later(9_999).await;
    assert_eq!(world.relay.connections(), 2);
    hub.later(1).await;
    world.relay.fail(None);
    hub.later(49_999).await;
    assert_eq!((world.relay.mails().len(), hub.waiting().await), (0, 1));
    hub.later(1).await;
    // When it was asked for, not when it went.
    assert_eq!(world.relay.mails()[0].headers["date"], "Thu, 24 Dec 2026 08:00:00 +0000");
    let failed = "mail.failed kind=passkey-added ref=… reply=\"message 451 4.3.0\"";
    assert_eq!(
        without_references(hub.log()),
        [format!("{failed} try=1 then=again"), format!("{failed} try=2 then=again"), "mail.sent kind=passkey-added ref=… reply=\"250 2.0.0\"".into()]
    );

    world.relay.fail(Fault::MessageLater);
    hub.tell("anna", ADDED).await;
    hub.later(MINUTE).await;
    // What was due twice is tried once.
    hub.later(1).await;
    assert_eq!(without_references(hub.log()).last().unwrap(), &format!("{failed} try=3 then=\"given up\""));
    assert_eq!((world.relay.connections(), hub.waiting().await), (7, 0));

    // One that found nobody to send it for five minutes is of no use.
    hub.tell("anna", ADDED).await;
    hub.log();
    hub.later(5 * MINUTE).await;
    assert_eq!(without_references(hub.log()), ["mail.dropped kind=passkey-added ref=… after_s=300"]);
    assert_eq!((world.relay.connections(), hub.waiting().await), (8, 0));
}

#[tokio::test]
async fn a_relay_that_refuses_a_mail_refuses_nobody_else() {
    let world = World::new().await;
    let hub = world.hub(&[]).await.with("anna", Some("anna@example.org")).await;
    hub.log();
    world.relay.fail(Fault::Rcpt);
    hub.tell("anna", ADDED).await;
    assert_eq!(without_references(hub.log()), ["mail.failed kind=passkey-added ref=… reply=\"rcpt 550 5.1.1\" try=1 then=\"recipient refused\""]);
    assert_eq!(hub.waiting().await, 0);
    for fault in [Fault::RcptLater, Fault::Mail, Fault::Message, Fault::MessageLater] {
        world.relay.fail(fault);
        hub.tell("anna", ADDED).await;
        hub.later(10_000).await;
        hub.later(50_000).await;
        assert_eq!((hub.log().len(), hub.waiting().await), (3, 0), "{fault:?}");
        assert_eq!(hub.answer("ben@example.org", CodeFor::Known, None).await, Posted::Yes, "{fault:?}");
        hub.log();
    }
}

#[tokio::test]
async fn mail_is_down_while_the_relay_is_away() {
    let world = World::new().await;
    let hub = world.hub(&[]).await.with("anna", Some("anna@example.org")).await;
    // It is there after all.
    world.relay.fail_once(Fault::Greeting);
    hub.log();
    hub.tell("anna", ADDED).await;
    let log = without_references(hub.log());
    assert_eq!(log[0], "mail.failed kind=passkey-added ref=… reply=\"greeting 554 5.3.2\" try=1 then=again");
    assert!(log[1].starts_with("mail.ready"), "{log:?}");

    world.relay.fail(Fault::Auth);
    hub.tell("anna", ADDED).await;
    let log = hub.log();
    assert!(log[1].starts_with("mail.unreachable") && log[1].ends_with("why=\"auth 535 5.7.8\""), "{log:?}");
    assert_eq!(log[2], "mail.down until=2026-12-24T08:00:00.050Z checked_every_s=0");
    assert_eq!(world.status()["downUntil"], "2026-12-24T08:00:00.050Z");
    // Nobody is promised a mail then. What has to be said waits.
    assert_eq!(hub.answer("anna@example.org", CodeFor::Known, Some(CODE)).await, Posted::NotNow);
    assert_eq!(hub.tell("anna", TOLD).await, Posted::NotNow);
    assert_eq!(hub.waiting().await, 2);
    // It is looked for again and again, which is said, but not that it is still away.
    hub.log();
    hub.says("mail.unreachable").await;
    world.relay.fail(None);
    hub.says("mail.ready").await;
    assert!(hub.log().iter().all(|line| !line.starts_with("mail.down")));
    hub.kit.work.settled().await;
    assert_eq!(world.status()["downUntil"], Value::Null);
    assert_eq!(hub.answer("anna@example.org", CodeFor::Known, Some(CODE)).await, Posted::Yes);
    hub.later(10_000).await;
    assert_eq!((world.relay.mails().len(), hub.waiting().await), (3, 0));
}

#[tokio::test]
async fn each_mail_has_a_connection_and_twenty_go_at_once() {
    let world = World::new().await;
    let hub = world.hub(&[]).await;
    world.relay.slow(Duration::from_millis(100));
    hub.step(|post, everyone| {
        for number in 0..45 {
            post.send(everyone, &address(&format!("p{number}@example.org")), Language::En, &ADDED)?;
        }
        Ok(())
    })
    .await
    .unwrap();
    let mut to: Vec<_> = world.relay.mails().into_iter().map(|mail| mail.to).collect();
    to.sort();
    to.dedup();
    assert_eq!((to.len(), world.relay.connections(), world.relay.most_at_once()), (45, 46, 20));

    // The newest first, and no address.
    let status = world.status();
    assert_eq!(status["check"], serde_json::json!({ "at": "2026-12-24T08:00:00.000Z", "ok": true, "result": "ready" }));
    let ended: Vec<_> = hub.log().iter().rev().map_while(|line| Some(line.split_once("ref=")?.1[..8].to_owned())).take(20).collect();
    assert_eq!(status["sends"].as_array().unwrap().iter().map(|send| send["ref"].as_str().unwrap()).collect::<Vec<_>>(), ended);
    assert_eq!(status["sends"][0], serde_json::json!({ "at": "2026-12-24T08:00:00.000Z", "kind": "passkey-added", "ref": ended[0], "try": 1, "ok": true, "result": "250 2.0.0" }));
    let mode = fs::metadata(world.data.path().join("mail-status.json")).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[tokio::test]
async fn nobody_can_tell_a_code_that_goes_to_nobody_from_another() {
    let world = World::new().await;
    let hub = world.hub(&[]).await;
    hub.log();
    let mut said = Vec::new();
    for mail in [Some(CODE), Some(Mail::AddressTaken { by_invitation: false }), None] {
        for fault in [None, Some(Fault::Close)] {
            world.relay.fail(fault);
            assert_eq!(hub.answer("anna@example.org", CodeFor::OpenSignUp, mail).await, Posted::Yes);
            world.relay.fail(None);
            hub.later(10_000).await;
        }
        said.push(hub.log().into_iter().filter(|line| line.starts_with("mail.code")).collect::<Vec<_>>());
    }
    let reference = said[0][0].split_once("ref=").unwrap().1[..8].to_owned();
    assert_eq!(said[0][0], format!("mail.code kind=code ref={reference} reply=ok"));
    assert!(said[0].len() == 3 && said[0] == said[1] && said[1] == said[2], "{said:?}");
    // What only a mail can meet is said without the reference.
    world.relay.fail(Fault::Rcpt);
    hub.answer("Anna@Example.org", CodeFor::OpenSignUp, Some(CODE)).await;
    assert_eq!(hub.log(), ["mail.refused kind=code reply=\"rcpt 550 5.1.1\" try=1 then=\"recipient refused\""]);
    assert_eq!(world.relay.mails().len(), 4);
    let kept = fs::read_to_string(world.data.path().join("mail-status.json")).unwrap();
    assert!(!kept.contains("example.org") && !kept.contains("1234"), "{kept}");
}

#[tokio::test]
async fn a_quarter_of_the_hour_is_for_what_anybody_can_ask_for() {
    let world = World::new().await;
    let hub = world.hub(&[("MAIL_PER_HOUR", "8")]).await.with("anna", Some("anna@example.org")).await;
    let full = Posted::Full(Wait(Duration::from_secs(60 * 60)));
    hub.log();
    for what in [CodeFor::NewPassword, CodeFor::OpenSignUp] {
        // A code that goes to nobody counts too.
        let asked = [hub.answer("a@example.org", what, None).await, hub.answer("b@example.org", what, Some(CODE)).await, hub.answer("c@example.org", what, None).await];
        assert_eq!(asked, [Posted::Yes, Posted::Yes, full]);
    }
    assert_eq!([hub.tell("anna", TOLD).await, hub.tell("anna", TOLD).await, hub.tell("anna", TOLD).await], [Posted::Yes, Posted::Yes, full]);
    assert_eq!(hub.answer("a@example.org", CodeFor::Known, Some(CODE)).await, Posted::Yes);
    // What has to be said goes out in any case, and counts.
    assert_eq!([hub.tell("anna", ADDED).await, hub.tell("anna", ADDED).await], [Posted::Yes, Posted::Yes]);
    assert_eq!(hub.answer("a@example.org", CodeFor::Known, Some(CODE)).await, full);
    // Whoever runs the server hears it, but no more than once a minute.
    let log: Vec<_> = hub.log().into_iter().filter(|line| line.starts_with("mail.hour-full")).collect();
    assert_eq!(log, ["mail.hour-full for=new-passwords MAIL_PER_HOUR=8 minutes=60"]);
    hub.later(60 * MINUTE).await;
    assert_eq!(hub.answer("a@example.org", CodeFor::NewPassword, Some(CODE)).await, Posted::Yes);
}

fn failed(post: &Post, everyone: &Everyone<'_>) -> Answer<Posted> {
    Ok(post.report(everyone, &Report::WorkspaceFailed { handle: "anna", code: "no_space", message: "The disk is full." })?)
}

#[tokio::test]
async fn whoever_runs_the_server_gets_the_reports() {
    let world = World::new().await;
    let hub = world.hub(&[]).await;
    hub.log();
    assert_eq!(hub.step(failed).await.unwrap(), Posted::NoAddress);
    assert_eq!(hub.log(), ["mail.no-admin-mail kind=workspace-failed account=@anna"]);
    hub.kit.close().await;

    let hub = world.hub(&[("ADMIN_MAIL", "ruth@example.org")]).await;
    assert_eq!(hub.step(failed).await.unwrap(), Posted::Yes);
    assert_eq!(subjects(&world.relay.mails()), [("ruth@example.org", "Tilee: the workspace of @anna could not be made")]);
}

#[tokio::test]
async fn what_waits_for_a_deleted_account_goes_with_it() {
    let world = World::new().await;
    let hub = world.hub(&[("ADMIN_MAIL", "anna@example.org")]).await;
    world.relay.fail(Fault::MessageLater);
    hub.step(|post, everyone| {
        for to in ["Anna@example.org", "ben@example.org"] {
            post.send(everyone, &address(to), Language::En, &ADDED)?;
        }
        Ok(post.report(everyone, &Report::Test)?)
    })
    .await
    .unwrap();
    hub.step(|post, everyone| Ok(post.forget(everyone, &address("ANNA@example.org"))?)).await.unwrap();
    world.relay.fail(None);
    hub.later(10_000).await;
    let mut to: Vec<_> = world.relay.mails().into_iter().map(|mail| (mail.to, mail.subject)).collect();
    to.sort();
    assert_eq!(to.iter().map(|(to, _)| &to[..]).collect::<Vec<_>>(), ["anna@example.org", "ben@example.org"]);
    assert_eq!(to[0].1, Report::Test.letter("Tilee").subject);
}

#[tokio::test]
async fn the_mail_that_tells_of_a_deletion_goes_out_whatever_the_relay_has_of_the_account_then() {
    let world = World::new().await;
    let hub = world.hub(&[]).await;
    world.relay.slow(Duration::from_millis(100));
    let post = hub.post.clone();
    hub.kit.change_all(move |everyone| Ok(post.send(everyone, &address("anna@example.org"), Language::En, &ADDED)?)).await.unwrap();
    world.relay.mails_once(1).await;
    // The first is still at the relay, and the second gets its number.
    hub.step(|post, everyone| {
        let anna = address("anna@example.org");
        post.forget(everyone, &anna)?;
        Ok(post.send(everyone, &anna, Language::En, &Mail::AccountDeleted { handle: "anna", by_admin: false, workspace: Workspace::None })?)
    })
    .await
    .unwrap();
    assert_eq!(world.relay.mails().iter().map(|mail| &mail.subject[..]).collect::<Vec<_>>()[1..], ["Your Tilee account was deleted"]);
    assert_eq!(hub.waiting().await, 0);
}

#[tokio::test]
async fn what_waits_when_the_hub_ends_goes_out_once() {
    let world = World::new().await;
    let hub = world.hub(&[]).await;
    // One waits for its next try, and the relay may have the other.
    world.relay.fail(Fault::MessageLater);
    hub.step(|post, everyone| Ok(post.send(everyone, &address("anna@example.org"), Language::En, &ADDED)?)).await.unwrap();
    world.relay.fail(Fault::MessageSilence);
    let post = hub.post.clone();
    hub.kit.change_all(move |everyone| Ok(post.send(everyone, &address("ben@example.org"), Language::En, &ADDED)?)).await.unwrap();
    world.relay.mails_once(1).await;
    hub.kit.work.end().await;
    drop(hub);
    world.relay.fail(None);

    let hub = world.hub(&[]).await;
    let log = without_references(hub.log());
    assert!(log.contains(&"mail.failed kind=passkey-added ref=… reply=\"message unknown\" try=1 then=\"given up\"".to_owned()), "{log:?}");
    hub.later(10_000).await;
    assert_eq!(world.relay.mails().into_iter().map(|mail| mail.to).collect::<Vec<_>>(), ["ben@example.org", "anna@example.org"]);
    assert_eq!(hub.waiting().await, 0);
}

#[tokio::test]
async fn a_server_without_mail_says_what_it_would_have_sent() {
    let world = World::new().await;
    let hub = world.hub(&NO_MAIL).await.with("anna", Some("anna@example.org")).await;
    assert!(!hub.post.is_set_up());
    assert_eq!(hub.tell("anna", ADDED).await, Posted::NotNow);
    assert_eq!(hub.step(|post, everyone| Ok(post.report(everyone, &Report::Test)?)).await.unwrap(), Posted::NotNow);
    assert_eq!(hub.step(failed).await.unwrap(), Posted::NotNow);
    assert_eq!(hub.answer("anna@example.org", CodeFor::Known, Some(CODE)).await, Posted::NotNow);
    assert_eq!(hub.log(), ["mail.not-set-up kind=passkey-added", "mail.not-set-up kind=test", "mail.not-set-up kind=workspace-failed account=@anna"]);
    assert_eq!((hub.waiting().await, world.relay.connections()), (0, 0));
}

#[tokio::test]
async fn a_server_does_not_start_with_half_of_its_mail() {
    let world = World::new().await;
    let empty = world.data.path().join("empty");
    fs::write(&empty, "\n").unwrap();
    let empty = empty.to_str().unwrap();
    let nowhere = Path::new("/nonexistent/password").to_str().unwrap();
    for (name, value, why) in [
        ("MAIL_FROM", "", "MAIL_FROM is not set"),
        ("SMTP_HOST", "", "SMTP_HOST is not set"),
        ("SMTP_USER", "", "SMTP_USER is not set"),
        ("SMTP_PASSWORD_FILE", "", "SMTP_PASSWORD_FILE is not set"),
        ("SMTP_PASSWORD_FILE", nowhere, "cannot be read by the hub's user (ENOENT)"),
        ("SMTP_PASSWORD_FILE", empty, "cannot be read by the hub's user (empty)"),
        ("SMTP_TLS", "none", "plain connections are never used"),
        ("MAIL_FROM", "Tilee", "MAIL_FROM must be"),
        ("SMTP_PORT", "0", "SMTP_PORT must be"),
        ("MAIL_PER_HOUR", "0", "MAIL_PER_HOUR"),
        ("ADMIN_MAIL", "root", "ADMIN_MAIL must be"),
        ("SMTP_HOST", "smtp example", "SMTP_HOST must be"),
    ] {
        let wrong = world.open(&[(name, value)]).err().unwrap_or_default();
        assert!(wrong.contains(why), "{name}={value}: {wrong}");
    }
}

#[tokio::test]
async fn an_operator_sends_a_test_mail() {
    let world = World::new().await;
    let sending = format!("Sending a test mail through 127.0.0.1:587 (starttls) as {RELAY_USER}, from no-reply@example.org…");
    let (code, said) = world.commands(&["mail-test", "Anna@example.org"], &[]).await;
    assert_eq!((code, &said[..]), (0, &format!("{sending}\nSent. The relay answered: 250 2.0.0 Ok: queued as 4F1A")[..]));
    let [mail] = &world.relay.mails()[..] else { panic!("one mail") };
    assert_eq!((&mail.to[..], &mail.subject[..]), ("Anna@example.org", "Tilee: a test mail"));

    world.relay.fail(Fault::Rcpt);
    let (code, said) = world.commands(&["mail-test", "anna@example.org"], &[]).await;
    assert!(code == 1 && said.starts_with(&format!("{sending}\nNot sent: the rcpt step failed. The relay answered: 550")), "{said}");
    world.relay.fail(Fault::Close);
    let (code, said) = world.commands(&["mail-test", "anna@example.org"], &[]).await;
    assert!(code == 1 && said.contains("\nNot sent: the ") && said.contains(" step failed. Reason: "), "{said}");

    assert_eq!(world.commands(&["mail-test", "anna"], &[]).await.0, 2);
    let (code, said) = world.commands(&["mail-test", "anna@example.org"], &NO_MAIL).await;
    assert!(code == 1 && said.starts_with("Failed: mail is not set up on this hub"), "{said}");
}

#[tokio::test]
async fn an_operator_sees_how_mail_does() {
    let world = World::new().await;
    let relay = format!("Relay 127.0.0.1:587 (starttls) as {RELAY_USER}, from no-reply@example.org; at most 60 mails an hour.");
    let nothing = "The hub has not checked the relay or sent a mail since it was started with mail set up.";
    assert_eq!(world.commands(&["mail-status"], &[]).await, (0, format!("{relay}\n{nothing}")));
    let hub = world.hub(&[]).await.with("anna", Some("anna@example.org")).await;
    let ready = "Last check: 2026-12-24 08:00:00Z, ready";
    assert_eq!(world.commands(&["mail-status"], &[]).await.1, format!("{relay}\n{ready}\nMail is up.\nNo mail sent yet."));
    hub.tell("anna", ADDED).await;
    let said = without_references(world.commands(&["mail-status"], &[]).await.1.lines().map(str::to_owned).collect());
    assert_eq!(said[3..], ["The last 1 sends, newest first:", "  2026-12-24 08:00:00Z  passkey-added      ref=…  try 1  sent  250 2.0.0"]);

    world.relay.fail(Fault::Auth);
    hub.tell("anna", ADDED).await;
    let said = world.commands(&["mail-status"], &[]).await.1;
    assert!(said.contains("Last check: 2026-12-24 08:00:00Z, unreachable (") && said.contains("\nMail counts as down until 2026-12-24 08:"), "{said}");
    assert!(world.commands(&["mail-status"], &NO_MAIL).await.1.starts_with("Mail is not set up on this hub (MAIL_FROM, "));
}
