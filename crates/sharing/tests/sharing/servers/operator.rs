//! What an operator does about other servers, and how this one knows which release another one runs.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tilee_stand_ins::Reply;

use super::world::{Network, THERE, Two, answers, budget, stands};
use crate::hub::{HERE, Hub};

#[tokio::test]
async fn an_operator_sees_the_other_servers_and_shuts_one_out() {
    let two = Two::new().await;
    let (code, lines) = two.there.admin(&["servers"]).await;
    assert_eq!((code, lines.len()), (0, 1));
    assert!(lines[0].starts_with(&format!("This server is {THERE}, its key ")) && lines[0].ends_with(". It knows no other one yet."), "{lines:?}");
    let key = lines[0].split(' ').nth(6).unwrap().trim_end_matches('.').to_owned();

    two.gives("budget").await;
    let (code, lines) = two.here.admin(&["servers", "list"]).await;
    // By its key's id two operators can compare.
    let known = format!("{THERE:<30} unproven  1 share  key {key}  met 20");
    assert!(code == 0 && lines.len() == 2 && lines[1].starts_with(&known), "{lines:?}");

    let (code, lines) = two.here.admin(&["servers", "block", THERE]).await;
    assert_eq!((code, &*lines[0]), (0, &*format!("{THERE} is shut out: every share with it ended, and nothing it says is heard. `servers unblock {THERE}` lets it in again.")));
    // The hub that runs meanwhile goes by it, and tells its people.
    two.later(Duration::from_secs(60)).await;
    assert_eq!(stands(&two.given().await[0]), "ended blocked");
    assert!(two.here.admin(&["servers"]).await.1[1].contains(" shut out  0 shares "));
    assert_eq!(two.proposes("budget", &format!("ben@{THERE}")).await.1["error"]["code"], "server_blocked");

    assert_eq!(two.here.admin(&["servers", "unblock", THERE]).await, (0, vec![format!("{THERE} may take part again. What was shared before stays ended.")]));
    assert_eq!(two.here.admin(&["servers", "unblock", THERE]).await, (0, vec![format!("{THERE} was not shut out.")]));
    two.offers("budget", "ben").await;
}

#[tokio::test]
async fn a_server_with_another_key_is_in_doubt_until_an_operator_trusts_it() {
    let two = Two::new().await;
    two.gives("budget").await;
    assert_eq!(two.here.admin(&["servers", "trust", THERE]).await, (1, vec![format!("Failed: {THERE} shows no other key than the one it had")]));
    // Somebody else is at that name now.
    let other = two.network.hub(THERE, &[]).await;
    two.here.later(Duration::from_secs(24 * 60 * 60));
    let (_, refused) = two.proposes("plans", &format!("ben@{THERE}")).await;
    let message = format!("{THERE} shows another key than before; the administrator has to look at it (hub admin servers)");
    assert_eq!(refused["error"], json!({ "code": "server_doubted", "message": message }));
    let key = other.admin(&["servers"]).await.1[0].split(' ').nth(6).unwrap().trim_end_matches('.').to_owned();
    assert!(two.here.admin(&["servers"]).await.1[1].contains(&format!("IN DOUBT: it shows the key {key}  ")));
    assert_eq!(two.here.admin(&["servers", "trust", THERE]).await, (0, vec![format!("The key that {THERE} shows now is its key from here on.")]));
    assert_eq!(two.proposes("plans", &format!("ben@{THERE}")).await.0, 201);
}

#[tokio::test]
async fn an_operator_makes_a_new_key_and_is_told_what_was_misgiven() {
    let two = Two::new().await;
    let (code, lines) = two.here.admin(&["servers", "new-key"]).await;
    assert_eq!((code, lines[0].len(), &*lines[1]), (0, 22, "This is the id of the new key. Restart the hub: it speaks with the old one until then."));
    for words in
        [&["servers", "trust"][..], &["servers", "block", "not a name"], &["servers", "unblock", "a.example", "b.example"], &["servers", "new-key", "now"], &["servers", "what"]]
    {
        assert_eq!(two.here.admin(words).await.0, 2, "{words:?}");
    }
    let alone = two.network.hub(HERE, &[("SERVERS", "off")]).await;
    assert_eq!(alone.admin(&["servers"]).await, (1, vec!["This server shares nothing with other ones: SERVERS is off.".to_owned()]));
}

const CHECKSUM: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/// How a server says that it runs an official release.
fn official() -> [(&'static str, String); 3] {
    [("BUILD_SOURCE", "https://github.com/andretheile/tilee".into()), ("BUILD_RELEASE", "v0.6.0".into()), ("HUB_IMAGE", format!("ghcr.io/andretheile/tilee-hub@{CHECKSUM}"))]
}

/// What is known of the build of the server that Ben is on.
async fn standing(here: &Hub) -> Value {
    here.does("anna", "POST", "/api/other-servers/given", json!({ "widget": "budget", "person": format!("ben@{THERE}") })).await["standing"].clone()
}

#[tokio::test]
async fn an_official_build_is_known_by_the_list_at_github() {
    let network = Network::new().await;
    let list = json!({ "version": 1, "releases": [{ "release": "v0.6.0", "published": "2099-01-01T00:00:00Z", "images": { "hub": { "digest": CHECKSUM, "platforms": {} } } }] });
    let read = Arc::new(AtomicUsize::new(0));
    // The file is where the release's address leads.
    let leads = answers(|asked| match &*asked.path {
        "/andretheile/tilee/releases/latest/download/releases.json" => Reply::status(302).with("location", "/andretheile/tilee/releases/download/v0.6.0/releases.json"),
        "/andretheile/tilee/releases/download/v0.6.0/releases.json" => Reply::status(302).with("location", "https://objects.githubusercontent.com/releases.json"),
        _ => Reply::status(404),
    });
    network.set("github.com", Some(leads));
    let (list, reads) = (list.to_string(), Arc::clone(&read));
    network.set(
        "objects.githubusercontent.com",
        Some(answers(move |_| {
            reads.fetch_add(1, Ordering::Relaxed);
            Reply::ok(list.clone())
        })),
    );
    let official = official();
    let _there = network.hub(THERE, &official.each_ref().map(|(name, value)| (*name, &**value))).await;
    let here = network.hub(HERE, &[]).await;
    here.publishes("anna", [("budget", budget())]).await;
    here.settles().await;
    assert_eq!(standing(&here).await, "official");

    // It is read once a day.
    let hour = async || {
        here.later(Duration::from_secs(60 * 60));
        assert!(here.kit.work.round("servers.hourly").await);
    };
    let before = read.load(Ordering::Relaxed);
    for _ in 0..23 {
        hour().await;
    }
    assert_eq!(read.load(Ordering::Relaxed), before);
    hour().await;
    assert_eq!(read.load(Ordering::Relaxed), before + 1);

    // Another place is not believed, and what was read last stands.
    let away = answers(|_| Reply::status(302).with("location", "https://eve.example/releases.json"));
    network.set("github.com", Some(away));
    for _ in 0..24 {
        hour().await;
    }
    let warned = std::mem::take(&mut *here.warned.lock().unwrap());
    assert!(warned.len() == 1 && warned[0].contains("servers.releases-failed") && warned[0].contains("leads away from GitHub"), "{warned:?}");
    assert!(network.asked("eve.example").is_empty());
    assert_eq!(standing(&here).await, "official");
}
