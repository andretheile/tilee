//! How a tile gets to somebody on another server: what its owner confirms, and what the other person does with it.

use serde_json::{Value, json};
use tilee_kit::Deleting;

use super::world::{Network, THERE, Two, at, budget, stands};
use crate::hub::{HERE, Hub, page};

const NOTHING: Value = Value::Null;
const CARD: &str = "GET /.well-known/tilee-server";

#[tokio::test]
async fn a_person_confirms_what_they_were_shown() {
    let two = Two::new().await;
    let (status, shown) = two.proposes("budget", &format!(" @Ben@{} ", THERE.to_uppercase())).await;
    let code = &shown["code"];
    let title = json!({ "title": "Budget", "de": { "title": "Haushalt" } });
    let ben = format!("ben@{THERE}");
    assert_eq!(
        (status, &shown),
        (201, &json!({ "code": code, "until": shown["until"], "widget": "budget", "title": title, "person": ben, "server": THERE, "standing": "unproven" }))
    );
    // The other server was asked who it is, and nothing was said to it.
    assert_eq!(two.network.asked(THERE), [CARD]);
    assert!(two.given().await.is_empty());

    let (status, given) = two.confirms(code).await;
    let mut expected = json!({
        "share": given["share"], "widget": "budget", "title": title, "person": ben, "name": null, "state": "offered", "why": null,
        "offeredAt": given["offeredAt"], "answeredAt": null, "endedAt": null, "onItsWay": true,
    });
    assert_eq!((status, &given), (201, &expected));
    two.settles().await;
    expected["onItsWay"] = false.into();
    assert_eq!(two.given().await, [expected]);
    assert_eq!(two.told(), [vec!["anna: shares"], vec!["ben: notices", "ben: shared"]]);
    // It confirms one share.
    assert_eq!(code_of(&two.confirms(code).await), "409 confirm_late");
    assert_eq!(code_of(&two.proposes("budget", &ben).await), "409 already_shared");
}

/// The status and the code of a refusal.
fn code_of((status, answer): &(u16, Value)) -> String {
    format!("{status} {}", answer["error"]["code"].as_str().unwrap_or("done"))
}

#[tokio::test]
async fn nothing_is_confirmed_that_they_were_not_shown() {
    let two = Two::new().await;
    let shown = two.proposes("budget", &format!("ben@{THERE}")).await.1;
    let confirm = json!({ "code": shown["code"] });
    // Not by somebody else, nor by the same person in another browser.
    two.here.sql("INSERT INTO sessions (hash, user_id, created_at, last_used_at) SELECT 'x', 'anna', created_at, last_used_at FROM sessions WHERE user_id = 'anna'").await;
    let phone = tilee_kit::secrets::hash("phone");
    two.here.sql(&format!("UPDATE sessions SET hash = '{phone}' WHERE hash = 'x'")).await;
    for who in ["ben", "phone"] {
        assert_eq!(two.here.refuses(who, "POST", "/api/other-servers/given/confirm", confirm.clone()).await, "409 confirm_late", "{who}");
    }
    // What is there now is called something else.
    let mut other = budget();
    other["title"] = "Salaries".into();
    two.here.publishes("anna", [("budget", other)]).await;
    assert_eq!(code_of(&two.confirms(&shown["code"]).await), "409 confirm_changed");
    let shown = two.proposes("budget", &format!("ben@{THERE}")).await.1;
    two.here.publishes("anna", [("plans", page("Plans"))]).await;
    assert_eq!(code_of(&two.confirms(&shown["code"]).await), "409 not_published");
    assert_eq!(code_of(&two.confirms(&json!("no code")).await), "400 invalid_body");
    assert!(two.given().await.is_empty());
}

#[tokio::test]
async fn some_tiles_stay_here_and_some_people_cannot_be_reached() {
    let two = Two::new().await;
    let web = json!({ "version": 1, "title": "Web", "kind": "embed", "embed": { "url": "https://example.org/" } });
    two.here.publishes("anna", [("budget", budget()), ("web", web)]).await;
    let (ben, here) = (format!("ben@{THERE}"), format!("ben@{HERE}"));
    for (tile, who, refusal) in [
        ("nothing", &*ben, "409 not_published"),
        ("web", &ben, "409 stays_here"),
        ("not a name", &ben, "400 invalid_body"),
        ("budget", "ben", "400 no_address"),
        ("budget", &here, "400 no_address"),
        ("budget", "not an address", "400 no_address"),
        ("budget", "ben@nobody.example", "404 server_unknown"),
    ] {
        assert_eq!(code_of(&two.proposes(tile, who).await), refusal, "{tile} {who}");
    }
    let (_, refused) = two.proposes("budget", "ben@nobody.example").await;
    assert_eq!(refused["error"]["message"], "nobody.example did not answer as a Tilee server that shares with others");
    // Whether anybody has that name there is not told.
    let share = two.offers("budget", "nobody").await;
    let given = two.given().await;
    assert_eq!((stands(&given[0]), &given[0]["share"], &given[0]["name"], &given[0]["onItsWay"]), ("offered".to_owned(), &json!(share), &NOTHING, &json!(false)));
}

#[tokio::test]
async fn it_takes_a_person_with_a_session() {
    let two = Two::new().await;
    let share = two.offers("budget", "ben").await;
    let received = format!("/api/other-servers/received/{HERE}/{share}");
    let ways = [
        ("GET", "/api/other-servers".to_owned()),
        ("POST", "/api/other-servers/given".to_owned()),
        ("POST", "/api/other-servers/given/confirm".to_owned()),
        ("DELETE", format!("/api/other-servers/given/{share}")),
        ("POST", format!("{received}/accept")),
        ("DELETE", received),
    ];
    for (method, path) in &ways {
        for (who, status) in [("", 401), ("bw_ben", 403), ("br_ben_1", 403)] {
            assert_eq!(two.there.asks(who, method, path, NOTHING).await.0, status, "{who} {method} {path}");
        }
    }
}

#[tokio::test]
async fn so_many_people_may_be_named_in_an_hour() {
    let two = Two::new().await;
    for _ in 0..60 {
        assert_eq!(two.proposes("budget", "ben@nobody.example").await.0, 404);
    }
    assert_eq!(code_of(&two.proposes("budget", &format!("ben@{THERE}")).await), "429 too_many_requests");
}

#[tokio::test]
async fn an_offer_waits_for_an_answer_and_changes_nothing() {
    let two = Two::new().await;
    let share = two.offers("budget", "ben").await;
    let offered = two.received("ben").await;
    let expected = json!({
        "share": share, "ref": at("budget"), "title": { "title": "Budget", "de": { "title": "Haushalt" } }, "owner": { "handle": format!("anna@{HERE}"), "name": "Anna" },
        "server": { "name": HERE, "standing": "unproven" }, "state": "offered", "why": null, "offeredAt": offered[0]["offeredAt"], "answeredAt": null, "endedAt": null,
    });
    assert_eq!(offered, std::slice::from_ref(&expected));
    let bell = two.there.does("ben", "GET", "/api/notices", NOTHING).await;
    let notice =
        json!({ "key": format!("offer:{HERE}:{share}"), "group": "waiting", "at": offered[0]["offeredAt"], "dismissable": false, "kind": "tile-offer", "offer": expected });
    assert_eq!(bell["notices"], json!([notice]));

    // Written on the board it is not there either, and nothing of it was fetched.
    two.there.works_on("ben", [], &[&at("budget")]).await;
    let board = two.there.board("ben").await;
    assert_eq!((&board["widgets"], &board["ended"]), (&json!({}), &NOTHING));
    two.settles().await;
    assert_eq!(two.network.asked(HERE), [CARD]);
    // It is Ben's alone.
    assert!(two.received("carl").await.is_empty());
    assert_eq!(two.answers("carl", &share, true).await.0, 404);
}

#[tokio::test]
async fn an_offer_is_declined_or_taken_back() {
    let two = Two::new().await;
    let first = two.offers("budget", "ben").await;
    let second = two.offers("plans", "ben").await;
    assert_eq!(stands(&two.answers("ben", &first, false).await.1), "ended declined");
    // Nobody but its owner takes one back.
    let path = format!("/api/other-servers/given/{second}");
    assert_eq!(two.here.refuses("ben", "DELETE", &path, NOTHING).await, "404 not_found");
    let stopped = two.here.does("anna", "DELETE", &path, NOTHING).await;
    assert_eq!((stands(&stopped), &stopped["onItsWay"]), ("ended stopped".to_owned(), &json!(true)));
    two.settles().await;
    let given: Vec<_> = two.given().await.iter().map(|given| (given["widget"].as_str().unwrap().to_owned(), stands(given))).collect();
    assert_eq!(given, [("plans".to_owned(), "ended stopped".to_owned()), ("budget".to_owned(), "ended declined".to_owned())]);
    let received: Vec<_> = two.received("ben").await.iter().map(stands).collect();
    assert_eq!(received, ["ended stopped", "ended declined"]);
    assert!(two.there.does("ben", "GET", "/api/notices", NOTHING).await["notices"].as_array().unwrap().is_empty());
    for share in [first, second] {
        assert_eq!(two.answers("ben", &share, true).await, (404, json!({ "error": { "code": "not_found", "message": "there is no such share any more" } })));
    }
    for path in ["/api/other-servers/given/x", "/api/other-servers/received/x/x"] {
        assert_eq!(two.here.refuses("anna", "DELETE", path, NOTHING).await, "404 not_found");
    }
}

#[tokio::test]
async fn a_share_ends_with_the_tile_and_with_either_account() {
    let two = Two::new().await;
    two.gives("budget").await;
    two.gives("plans").await;
    // It is an embedded page now, which does not leave its server.
    let web = json!({ "version": 1, "title": "Budget", "kind": "embed", "embed": { "url": "https://example.org/" } });
    two.here.publishes("anna", [("budget", web), ("plans", page("Plans"))]).await;
    two.settles().await;
    let ends = |shares: Vec<Value>| shares.iter().map(stands).collect::<Vec<_>>();
    assert_eq!(ends(two.given().await), ["accepted", "ended tile"]);
    assert_eq!(ends(two.received("ben").await), ["accepted", "ended stopped"]);

    two.there.kit.tell(&Deleting { account: "ben".into() });
    two.settles().await;
    assert_eq!((ends(two.given().await), two.received("ben").await), (vec!["ended left", "ended tile"].into_iter().map(str::to_owned).collect(), Vec::new()));

    let share = two.offers("plans", "carl").await;
    two.answers("carl", &share, true).await;
    two.here.kit.tell(&Deleting { account: "anna".into() });
    two.settles().await;
    assert_eq!((ends(two.received("carl").await), two.given().await), (vec!["ended stopped".to_owned()], Vec::new()));
}

#[tokio::test]
async fn the_monitoring_hears_of_servers_and_shares_and_no_names() {
    let two = Two::new().await;
    let share = two.gives("budget").await;
    two.here.does("anna", "DELETE", &format!("/api/other-servers/given/{share}"), NOTHING).await;
    two.settles().await;
    // An account goes by a name that only the monitoring has for it.
    let noticed = |hub: &Hub| {
        let events = hub.kit.events().unwrap();
        events.keep(true).unwrap();
        let all = events.after(None).unwrap().events;
        let said = all.iter().filter_map(|event| {
            let fields = serde_json::to_value(&event.fields).unwrap();
            assert!(fields["account"].as_str().is_none_or(|account| account.starts_with("acc_")), "{fields}");
            Some(format!("{} {} {}", event.kind, fields["server"].as_str()?, fields.get("now").unwrap_or(&fields["standing"]).as_str().unwrap()))
        });
        said.collect::<Vec<_>>()
    };
    let expected = |server: &str, share: &str| {
        let shares = ["offered", "accepted", "ended"].map(|now| format!("{share} {server} {now}"));
        [vec![format!("server.met {server} unproven")], shares.into()].concat()
    };
    assert_eq!(noticed(&two.here), expected(THERE, "tile.given"));
    assert_eq!(noticed(&two.there), expected(HERE, "tile.received"));
}

#[tokio::test]
async fn a_server_takes_part_when_it_is_told_to_and_unchanged() {
    let network = Network::new().await;
    let here = network.hub(HERE, &[]).await;
    let alone = network.hub(THERE, &[("SERVERS", "off")]).await;
    here.publishes("anna", [("budget", budget())]).await;
    for (method, path, who, status) in [("GET", "/.well-known/tilee-server", "", 404), ("POST", "/api/servers/inbox", "", 401), ("GET", "/api/other-servers", "ben", 404)] {
        assert_eq!(alone.asks(who, method, path, NOTHING).await.0, status, "{path}");
    }
    let shares = |who: &str| json!({ "widget": "budget", "person": who });
    let ben = shares(&format!("ben@{THERE}"));
    assert_eq!(here.refuses("anna", "POST", "/api/other-servers/given", ben).await, "404 server_unknown");

    let changed = network.hub(THERE, &[("BUILD_SOURCE", "https://github.com/ann/tilee")]).await;
    changed.publishes("anna", [("budget", budget())]).await;
    let asked = network.asked(HERE).len();
    let anna = shares(&format!("anna@{HERE}"));
    assert_eq!(changed.refuses("anna", "POST", "/api/other-servers/given", anna).await, "403 own_build_changed");
    assert_eq!(network.asked(HERE).len(), asked);
    here.later(std::time::Duration::from_secs(3600));
    let ben = shares(&format!("ben@{THERE}"));
    assert_eq!(here.refuses("anna", "POST", "/api/other-servers/given", ben).await, "403 server_changed");
}
