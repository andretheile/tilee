//! What an account's archive has of its sharing: what is in it, and what comes back of it, and where.

use serde_json::{Map, Value, json};
use tilee_kit::archive::{About, How, Read, Says, With};
use tilee_sharing::archive;

use crate::hub::{Hub, page};

const ENCRYPTED: With = With { tokens: true, logins: false };
const PLAIN: With = With { tokens: false, logins: false };

/// Anna, who shares with Eva and Finn, whose accounts have numbers as those of a server.
struct World {
    hub: Hub,
}

impl World {
    async fn new() -> Self {
        let hub = Hub::empty().await;
        hub.publishes("anna", [("todo", page("TODO")), ("plan", page("PLAN"))]).await;
        let world = Self { hub };
        world.arrives("100000000000001", "eva").await;
        world.arrives("100000000000002", "finn").await;
        let anna = |method, path: String, body| world.hub.does("anna", method, Box::leak(path.into_boxed_str()), body);
        let family = world.hub.list("Family", &["eva", "finn"]).await;
        anna("PUT", "/api/shares/todo".into(), json!({ "lists": [{ "id": family, "access": "edit" }], "instance": "view", "page": true })).await;
        anna("PUT", "/api/shares/plan/people/finn".into(), json!({ "access": "view" })).await;
        anna("POST", "/api/shares/todo/public-link".into(), Value::Null).await;
        anna("PUT", "/api/me/page".into(), json!({ "enabled": true, "about": "Annas Tafel", "indexing": true, "background": true, "listed": true })).await;
        anna("PUT", "/api/me/embed-hosts".into(), json!({ "hosts": ["radio.example"] })).await;
        world.hub.told();
        world
    }

    async fn arrives(&self, id: &str, handle: &str) {
        self.hub.sql(&format!("INSERT INTO users (id, handle, name, password, created_at) VALUES ('{id}', '{handle}', '{handle}', '', '2026-01-01T00:00:00.000Z')")).await;
    }

    async fn taken(&self, with: With) -> Read {
        archive().take(&self.hub.kit, "anna", with).await.unwrap()
    }

    /// The archive's own text.
    async fn file(&self, with: With) -> Value {
        Value::Object(self.taken(with).await.write().unwrap())
    }

    async fn about(&self) -> About {
        self.taken(PLAIN).await.about(PLAIN, self.hub.clock.now())
    }

    /// What an import of this into Anna's account says before, by its sentences. It is done after that.
    async fn puts(&self, file: &Value, is_restore: bool, with: With) -> [Vec<String>; 2] {
        let read = read(file).unwrap();
        let (judged, how) = (read.clone(), How::new(&self.hub.kit, "anna".into(), is_restore, with, None));
        let (said, mut how) = self.hub.kit.look_at_all(move |everyone| Ok((judged.says(everyone, &how)?, how))).await.unwrap();
        let Says { left_out, brought_back } = &said;
        let sentences = [left_out, brought_back].map(|items| items.iter().map(|item| item.text.clone()).collect());
        how.said = said;
        read.put(&self.hub.kit, how).await.unwrap();
        sentences
    }

    /// Anna ends all that she shares, and her page.
    async fn ends_all(&self) {
        let list = self.hub.does("anna", "GET", "/api/lists", Value::Null).await["owned"][0]["id"].as_str().unwrap().to_owned();
        self.hub.does("anna", "DELETE", &format!("/api/lists/{list}"), Value::Null).await;
        self.hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [], "instance": false, "page": false })).await;
        self.hub.does("anna", "DELETE", "/api/shares/plan/people/finn", Value::Null).await;
        self.hub.does("anna", "DELETE", "/api/shares/todo/public-link", Value::Null).await;
        self.hub.does("anna", "PUT", "/api/me/page", json!({ "enabled": false, "listed": false })).await;
        self.hub.does("anna", "PUT", "/api/me/embed-hosts", json!({ "hosts": [] })).await;
    }
}

fn read(file: &Value) -> Result<Read, String> {
    let file: Map<String, Value> = serde_json::from_value(file.clone()).unwrap();
    archive().read(file)
}

/// All but the log, and without the ids of lists, which are others each time.
fn shared(mut file: Value) -> Value {
    let shares = file["shares"].as_object_mut().unwrap();
    shares.remove("shareLog");
    let named: Map<String, Value> = shares["lists"].as_array().unwrap().iter().map(|list| (list["id"].as_str().unwrap().to_owned(), list["name"].clone())).collect();
    for share in shares["audienceLists"].as_array_mut().unwrap() {
        share["listId"] = named[share["listId"].as_str().unwrap()].clone();
    }
    for list in shares["lists"].as_array_mut().unwrap() {
        list["id"] = Value::Null;
    }
    file
}

#[tokio::test]
async fn it_names_whom_what_is_shared_with() {
    let world = World::new().await;
    let file = world.file(PLAIN).await;
    let (shares, list) = (&file["shares"], &file["shares"]["lists"][0]);
    assert_eq!(
        (&list["name"], &list["members"][0]["id"], &list["members"][0]["handle"], &list["members"][1]["handle"]),
        (&json!("Family"), &json!("100000000000001"), &json!("eva"), &json!("finn"))
    );
    assert_eq!(shares["audienceLists"], json!([{ "widget": "todo", "listId": list["id"], "access": "edit" }]));
    let plan = &shares["personShares"][0];
    assert_eq!((&plan["widget"], &plan["id"], &plan["handle"], &plan["access"]), (&json!("plan"), &json!("100000000000002"), &json!("finn"), &json!("view")));
    assert_eq!(shares["instanceShares"], json!([{ "widget": "todo", "access": "view" }]));
    assert_eq!(shares["pageShares"], json!([{ "widget": "todo" }]));
    assert_eq!((&shares["publicLinks"][0]["widget"], &shares["publicLinks"][0]["token"]), (&json!("todo"), &Value::Null));
    assert_eq!((&file["page"]["enabled"], &file["page"]["about"], &file["page"]["listed"]), (&json!(true), &json!("Annas Tafel"), &json!(true)));
    assert_eq!(file["embedHosts"][0]["host"], "radio.example");
    // The log in the order in which it was written.
    let log: Vec<&str> = shares["shareLog"].as_array().unwrap().iter().map(|line| line["said"].as_str().unwrap()).collect();
    assert!(log[0].contains("share.list") && log.last().unwrap().contains("share.link"), "{log:?}");

    let token = world.file(ENCRYPTED).await["shares"]["publicLinks"][0]["token"].clone();
    assert_eq!(token.as_str().unwrap().len(), 43);

    let About { counts, stays, is_content, .. } = world.about().await;
    let counts: Vec<String> = counts.iter().map(|(name, count)| format!("{name} {count}")).collect();
    assert_eq!(counts, ["lists 1", "listMembers 2", "shares 4", "publicLinks 1", "page \"on\"", "embedHosts 1"]);
    assert!(is_content && stays == [("tilePeople", 0)]);
}

#[tokio::test]
async fn an_account_that_shares_nothing_has_nothing_to_lose() {
    let world = World { hub: Hub::empty().await };
    let file = world.file(ENCRYPTED).await;
    let shares = json!({ "lists": [], "audienceLists": [], "personShares": [], "instanceShares": [], "pageShares": [], "publicLinks": [], "shareLog": [] });
    assert_eq!(file, json!({ "shares": shares, "page": null, "embedHosts": [] }));
    assert!(!world.about().await.is_content);
    // Its tiles' people are in no archive, but they would be gone.
    world.hub.sql("INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES ('anna', 'poll', '', '2026-01-01T00:00:00.000Z')").await;
    let About { stays, is_content, .. } = world.about().await;
    assert!(is_content && stays == [("tilePeople", 1)]);
}

#[tokio::test]
async fn where_it_was_everything_comes_back() {
    let world = World::new().await;
    let file = world.file(ENCRYPTED).await;
    assert_eq!(world.puts(&file, true, ENCRYPTED).await, [Vec::<String>::new(), vec![]]);
    assert_eq!(shared(world.file(ENCRYPTED).await), shared(file.clone()));

    world.ends_all().await;
    let [left_out, brought_back] = world.puts(&file, true, ENCRYPTED).await;
    assert_eq!(left_out, Vec::<String>::new());
    assert_eq!(
        brought_back,
        [
            "eva, finn are on the list \"Family\" again",
            "\"todo\" is shared with the list \"Family\" again (edit)",
            "\"plan\" is shared with finn again (view)",
            "\"todo\" is shared with everyone on this server again (view)",
            "\"todo\" is on the page again",
            "the page is on again, and listed",
            "the public link of \"todo\" that the archive holds works again",
            "embeds on radio.example are allowed again",
        ]
    );
    let now = world.file(ENCRYPTED).await;
    assert_eq!(shared(now.clone()), shared(file.clone()));

    // The log says each of them, about its tile if it is of one.
    let log = now["shares"]["shareLog"].as_array().unwrap();
    let [first, second] = &log[log.len() - 8..log.len() - 6] else { panic!() };
    assert_eq!((&first["widget"], &first["change"]), (&json!(""), &json!("From an archive, brought back: eva, finn are on the list \"Family\" again")));
    assert_eq!((&second["widget"], &second["said"]), (&json!("todo"), &Value::Null));
    assert_eq!(log.len(), file["shares"]["shareLog"].as_array().unwrap().len() + 8);

    // Such a line is about no tile, and an archive of it is taken all the same.
    assert_eq!(world.puts(&now, true, ENCRYPTED).await, [Vec::<String>::new(), vec![]]);
}

#[tokio::test]
async fn what_is_only_a_little_another_is_said_too() {
    let world = World::new().await;
    let file = world.file(ENCRYPTED).await;
    let family = file["shares"]["lists"][0]["id"].as_str().unwrap();
    world.hub.does("anna", "DELETE", &format!("/api/lists/{family}/members/eva"), Value::Null).await;
    world.hub.does("anna", "PATCH", &format!("/api/lists/{family}"), json!({ "name": "FAMILY" })).await;
    world.hub.does("anna", "PUT", "/api/shares/plan/people/finn", json!({ "access": "edit" })).await;
    world.hub.does("anna", "DELETE", "/api/shares/todo/public-link", Value::Null).await;
    world.hub.does("anna", "POST", "/api/shares/todo/public-link", Value::Null).await;
    world.hub.does("anna", "PUT", "/api/me/page", json!({ "listed": false })).await;
    let [_, brought_back] = world.puts(&file, true, ENCRYPTED).await;
    assert_eq!(
        brought_back,
        [
            "eva is on the list \"Family\" again",
            "\"plan\" is shared with finn again (view)",
            "the page is listed again",
            "the public link of \"todo\" that the archive holds works again, in place of the one it has now",
        ]
    );
    assert_eq!(shared(world.file(ENCRYPTED).await), shared(file));
}

#[tokio::test]
async fn a_link_that_the_archive_does_not_hold_is_made_anew() {
    let world = World::new().await;
    let (file, token) = (world.file(PLAIN).await, world.file(ENCRYPTED).await["shares"]["publicLinks"][0]["token"].clone());
    let anew = "the public link of \"todo\" is made anew (the archive was not encrypted, so no token is taken from it): the old link no longer works";
    assert_eq!(world.puts(&file, true, PLAIN).await, [vec![anew.to_owned()], vec![]]);
    let now = world.file(ENCRYPTED).await["shares"]["publicLinks"][0]["token"].clone();
    assert!(now.is_string() && now != token);
    assert_eq!(world.hub.asks("", "GET", &format!("/api/public/{}", now.as_str().unwrap()), Value::Null).await.0, 200);

    // One that says it has a secret, and that nobody saw encrypted, is not believed.
    let mut file = world.file(ENCRYPTED).await;
    file["shares"]["publicLinks"][0]["token"] = token.clone();
    assert_eq!(world.puts(&file, true, PLAIN).await[0], [anew]);
    assert_ne!(world.file(ENCRYPTED).await["shares"]["publicLinks"][0]["token"], token);

    // Nor does a link of somebody else's lead to Anna's tile.
    let token = token.as_str().unwrap();
    let hash = tilee_kit::secrets::hash(token);
    world.hub.sql(&format!("INSERT INTO public_links (owner_id, widget, token, hash, created_at) VALUES ('ben', 'todo', '{token}', '{hash}', '2026-01-01T00:00:00.000Z')")).await;
    world.puts(&file, true, ENCRYPTED).await;
    assert_ne!(world.file(ENCRYPTED).await["shares"]["publicLinks"][0]["token"], token);
    assert_eq!(world.hub.count("SELECT COUNT(*) FROM public_links").await, 2);
}

#[tokio::test]
async fn whoever_has_a_handle_now_is_not_whom_it_named() {
    let world = World::new().await;
    let file = world.file(ENCRYPTED).await;
    // Eva is gone for good. So is Finn, and somebody else is called so by now.
    world.hub.sql("DELETE FROM users WHERE handle IN ('eva', 'finn')").await;
    world.arrives("100000000000009", "finn").await;
    let [left_out, brought_back] = world.puts(&file, true, ENCRYPTED).await;
    assert_eq!(
        left_out,
        ["the list \"Family\" comes back without finn: that handle is another account now", "\"plan\" is not shared with finn again: that handle is another account now"]
    );
    assert_eq!(brought_back, Vec::<String>::new());
    let now = world.file(PLAIN).await;
    assert_eq!((&now["shares"]["lists"][0]["members"], &now["shares"]["personShares"]), (&json!([]), &json!([])));
}

#[tokio::test]
async fn elsewhere_it_names_nobody_and_lets_nobody_in() {
    let world = World::new().await;
    let file = world.file(ENCRYPTED).await;
    world
        .hub
        .sql(
            "INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES ('anna', 'poll', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO entry_shares (owner_id, entry, person_id, sha, since) VALUES ('anna', 'a', 'ben', 'b', '2026-01-01T00:00:00.000Z');
             INSERT INTO tile_looks (person_id, owner_id, widget, looked_at) VALUES ('ben', 'anna', 'todo', '2026-01-01T00:00:00.000Z')",
        )
        .await;
    let [left_out, brought_back] = world.puts(&file, false, ENCRYPTED).await;
    assert_eq!(
        left_out,
        [
            "the list \"Family\" comes without its members (eva, finn): handles here may be other people",
            "\"plan\" was shared with finn (view): handles here may be other people",
            "\"todo\" was shared with everyone on its server (view): not here",
            "the page was on and listed: it comes back off",
            "the public link of \"todo\" is left out",
            "embeds on radio.example are no longer allowed",
        ]
    );
    assert_eq!(brought_back, Vec::<String>::new());

    let now = world.file(ENCRYPTED).await;
    let shares = &now["shares"];
    assert_eq!((&shares["lists"][0]["name"], &shares["lists"][0]["members"]), (&json!("Family"), &json!([])));
    assert_ne!(shares["lists"][0]["id"], file["shares"]["lists"][0]["id"]);
    // The tiles are shared with the list again, which nobody is on, and wait on the page, which is off.
    assert_eq!((&shares["audienceLists"][0]["listId"], &shares["pageShares"]), (&shares["lists"][0]["id"], &json!([{ "widget": "todo" }])));
    assert_eq!([&shares["personShares"], &shares["instanceShares"], &shares["publicLinks"], &now["embedHosts"]], [&json!([]); 4]);
    let page = &now["page"];
    assert_eq!(
        (&page["enabled"], &page["indexing"], &page["listed"], &page["background"], &page["about"]),
        (&json!(false), &json!(false), &json!(false), &json!(true), &json!("Annas Tafel"))
    );
    for table in ["people_switches", "entry_shares", "tile_looks"] {
        assert_eq!(world.hub.count(&format!("SELECT COUNT(*) FROM {table}")).await, 0, "{table}");
    }
}

#[tokio::test]
async fn where_it_was_the_people_of_tiles_stay() {
    let world = World::new().await;
    world.hub.sql("INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES ('anna', 'poll', '', '2026-01-01T00:00:00.000Z')").await;
    let file = world.file(PLAIN).await;
    world.puts(&file, true, PLAIN).await;
    assert_eq!(world.hub.count("SELECT COUNT(*) FROM people_switches").await, 1);
}

#[tokio::test]
async fn what_no_export_writes_is_refused() {
    let world = World::new().await;
    let file = world.file(ENCRYPTED).await;
    let why = |change: &dyn Fn(&mut Value)| {
        let mut file = file.clone();
        change(&mut file);
        read(&file).err().unwrap()
    };
    let twice = |of: &'static str| {
        why(&|file| {
            let rows = file["shares"][of].as_array_mut().unwrap();
            rows.push(rows[0].clone());
        })
    };
    let family = file["shares"]["lists"][0]["id"].as_str().unwrap();
    assert_eq!(twice("lists"), format!("the list \"{family}\" twice"));
    assert_eq!(twice("audienceLists"), format!("the share with a list of \"todo {family}\" twice"));
    assert_eq!(twice("personShares"), "the share with a person of \"plan 100000000000002\" twice");
    assert_eq!(twice("instanceShares"), "the share with everyone of \"todo\" twice");
    assert_eq!(twice("pageShares"), "the page share of \"todo\" twice");
    assert_eq!(twice("publicLinks"), "the public link of \"todo\" twice");
    assert_eq!(
        why(&|file| {
            let lists = file["shares"]["lists"].as_array_mut().unwrap();
            lists.push(json!({ "id": "x", "name": "FAMILY", "createdAt": "2026-01-01T00:00:00.000Z", "members": [] }));
        }),
        "the list name \"family\" twice"
    );
    assert_eq!(why(&|file| file["shares"]["audienceLists"][0]["listId"] = "x".into()), "a share names the list \"x\", which is not in it");
    let many = |file: &mut Value| {
        let one = file["shares"]["personShares"][0].clone();
        let person = |number| {
            let mut one = one.clone();
            one["id"] = format!("2000000000000{number:02}").into();
            one
        };
        file["shares"]["personShares"] = (0..51).map(person).collect::<Vec<_>>().into();
    };
    assert_eq!(why(&many), "\"plan\" is shared with more than 50 people one by one");
    assert_eq!(why(&|file| file["embedHosts"][0]["host"] = "https://radio.example".into()), "embedHosts.0.host: not a host");
    assert_eq!(why(&|file| file["shares"]["publicLinks"][0]["token"] = "short".into()), "shares.publicLinks.0.token: not a token");
    for (field, value) in [("widget", json!("../x")), ("change", json!("x".repeat(2001))), ("said", json!("{"))] {
        assert_eq!(why(&|file| file["shares"]["shareLog"][0][field] = value.clone()), "shares.shareLog.0: not a line of the log", "{field}");
    }

    // What is no name, no person, no time, or nothing that there is, is no such form at all.
    let forms: [(&str, Value); 9] = [
        ("/shares/lists/0/name", json!("x".repeat(41))),
        ("/shares/lists/0/members/0/handle", json!("not a handle")),
        ("/shares/lists/0/members/0/id", json!("eva")),
        ("/shares/lists/0/createdAt", json!("yesterday")),
        ("/shares/audienceLists/0/access", json!("own")),
        ("/shares/pageShares/0/widget", json!("A tile")),
        ("/page/about", json!("x".repeat(161))),
        ("/page/enabled", json!("yes")),
        ("/embedHosts", json!(null)),
    ];
    for (at, value) in forms {
        let error = why(&|file| *file.pointer_mut(at).unwrap() = value.clone());
        assert!(error.starts_with(&format!("{}: ", at[1..].replace('/', "."))), "{at}: {error}");
    }
    let unknown = why(&|file| file["shares"]["pageShares"][0]["more"] = 1.into());
    assert!(unknown.contains("unknown field `more`"), "{unknown}");
}
