use serde_json::{Value, json};
use tilee_storage::sharing::Writer;
use tilee_storage::{Access, Admission, Clock, Directory, Settings, Time, Visitor, Way};

use super::{NOW, Server, settings};

const VIEW: Access = Access::View;
const EDIT: Access = Access::Edit;

impl Server {
    fn shares(&self, question: &Value) -> Value {
        self.ask(NOW, &json!({ "sharing": question }))
    }

    /// The answer of a question that writes lines in the owner's log.
    fn changes(&self, question: &Value) -> Value {
        self.shares(question)["answer"].take()
    }

    /// A list of Anna's with these people.
    fn makes_list(&self, id: &str, name: &str, people: &[&str]) {
        assert_eq!(self.shares(&json!({ "createList": { "owner": "1", "id": id, "name": name } })), "done");
        for person in people {
            assert_eq!(self.adds(id, person), "done");
        }
    }

    fn adds(&self, list: &str, person: &str) -> Value {
        self.shares(&json!({ "addMember": { "owner": "1", "list": list, "person": person } }))
    }

    /// Shares a tile of Anna's with one person.
    fn shares_with(&self, tile: &str, person: &str, access: &str) -> Value {
        self.changes(&json!({ "sharePerson": { "owner": "1", "tile": tile, "person": person, "access": access } }))
    }

    /// Shares it with lists, with everyone, and on the page, in the place of what it was.
    fn sets(&self, tile: &str, lists: &[(&str, &str)], everyone: Option<&str>, page: Option<bool>) -> Value {
        let lists: Vec<Value> = lists.iter().map(|(id, access)| json!({ "id": id, "access": access })).collect();
        self.changes(&json!({ "setAudience": { "owner": "1", "tile": tile, "lists": lists, "everyone": everyone, "page": page } }))
    }

    fn audience(&self, tile: &str) -> Value {
        self.shares(&json!({ "audience": { "owner": "1", "tile": tile } }))
    }

    /// How a visitor sees Anna's tile.
    fn admits(&self, visitor: Visitor, tile: &'static str) -> Option<(Vec<Way>, Access, bool)> {
        let admission = self.with(NOW, move |everyone| everyone.admission(&visitor, "1", tile)).unwrap();
        admission.map(|Admission { via, access, named }| (via, access, named))
    }

    /// The codes of the sentences about Anna's sharing, the last one first, each with its values.
    fn told(&self) -> Vec<(String, Value)> {
        let lines = self.shares(&json!({ "log": { "owner": "1" } }));
        lines.as_array().unwrap().iter().map(|line| (line["said"]["code"].as_str().unwrap().to_owned(), line["said"]["values"].clone())).collect()
    }
}

fn user(id: &str) -> Visitor {
    Visitor::User { id: id.into() }
}

fn on_lists(lists: &[&str]) -> Visitor {
    Visitor::StandIn { lists: lists.iter().map(|&list| list.into()).collect() }
}

#[test]
fn the_strongest_way_in_counts_and_only_an_account_changes_a_tile() {
    let server = Server::with_people();
    let see = |visitor| server.admits(visitor, "todo");
    assert_eq!(see(user("2")), None);

    server.makes_list("l", "Family", &["2"]);
    server.sets("todo", &[("l", "edit")], None, None);
    assert_eq!(see(user("2")), Some((vec![Way::List], EDIT, true)));
    assert_eq!((see(user("1")), see(user("3")), see(Visitor::Anonymous)), (None, None, None));
    assert_eq!((see(on_lists(&["l"])), see(on_lists(&["m"]))), (Some((vec![Way::List], VIEW, true)), None));

    server.shares_with("todo", "2", "view");
    server.sets("todo", &[("l", "view")], Some("edit"), None);
    assert_eq!(see(user("2")), Some((vec![Way::Person, Way::List, Way::Instance], EDIT, true)));
    assert_eq!(see(user("3")), Some((vec![Way::Instance], EDIT, true)));
    assert_eq!((see(user("4")), see(Visitor::Anonymous)), (None, None));
    assert_eq!(see(on_lists(&[])), Some((vec![Way::Instance], VIEW, true)));
    assert_eq!(server.admits(user("2"), "notes"), None);
}

#[test]
fn a_page_shows_a_tile_to_whoever_comes_and_names_nobody() {
    let server = Server::with_people();
    server.sets("todo", &[], None, Some(true));
    assert_eq!(server.admits(Visitor::Anonymous, "todo"), None);
    server.opens_page("1", false);
    let shown = Some((vec![Way::Page], VIEW, false));
    for visitor in [Visitor::Anonymous, user("2"), user("nobody"), on_lists(&[])] {
        assert_eq!(server.admits(visitor, "todo"), shown);
    }
    assert_eq!(server.shares(&json!({ "viewers": { "owner": "1", "tile": "todo" } })), json!({ "accounts": [], "everyone": true }));
    assert_eq!(server.audience("todo")["page"], true);

    let without = Server { directory: Directory::open(server.dir.path(), Settings { pages: false, ..settings() }, Clock::new()).unwrap(), ..server };
    assert_eq!(without.admits(Visitor::Anonymous, "todo"), None);
    assert_eq!(without.audience("todo")["page"], false);
}

#[test]
fn a_public_link_shows_its_own_tile_to_whoever_has_it() {
    let server = Server::with_people();
    server.does("INSERT INTO public_links (owner_id, widget, token, hash, created_at) VALUES ('1', 'todo', 't', 'h', '2026-12-01T00:00:00.000Z')", &[]);
    let has = |hash: &str| Visitor::Link { hash: hash.into() };
    assert_eq!(server.admits(has("h"), "todo"), Some((vec![Way::Link], VIEW, false)));
    assert_eq!((server.admits(has("h"), "plan"), server.admits(has("t"), "todo"), server.admits(user("2"), "todo")), (None, None, None));
    assert_eq!(server.with(NOW, |everyone| everyone.admission(&Visitor::Link { hash: "h".into() }, "2", "todo")).unwrap(), None);
    server.suspend("1");
    assert_eq!(server.admits(has("h"), "todo"), None);
}

#[test]
fn whoever_comes_to_a_page_is_somebody() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &[]);
    let is = |signed_in: Option<&'static str>, looks_as: Option<&'static str>| server.with(NOW, move |everyone| everyone.visitor_of_page("1", signed_in, looks_as)).unwrap();
    assert_eq!(is(None, None), None, "the page is off");
    server.opens_page("1", false);
    assert_eq!((is(None, None), is(None, Some("list:l"))), (Some(Visitor::Anonymous), Some(Visitor::Anonymous)));
    assert_eq!((is(Some("2"), None), is(Some("2"), Some("signed-in"))), (Some(user("2")), Some(user("2"))));
    // Its owner looks at it as others do.
    assert_eq!((is(Some("1"), None), is(Some("1"), Some("public"))), (Some(Visitor::Anonymous), Some(Visitor::Anonymous)));
    assert_eq!((is(Some("1"), Some("signed-in")), is(Some("1"), Some("list:l"))), (Some(on_lists(&[])), Some(on_lists(&["l"]))));
    assert_eq!((is(Some("1"), Some("list:other")), is(Some("1"), Some("berta"))), (None, None));
}

#[test]
fn what_an_account_shares_that_is_not_served_nobody_sees() {
    let server = Server::with_people();
    server.sets("todo", &[], Some("edit"), None);
    server.shares_with("todo", "2", "view");
    assert!(server.admits(user("2"), "todo").is_some());
    server.suspend("1");
    assert_eq!((server.admits(user("2"), "todo"), server.admits(on_lists(&[]), "todo")), (None, None));
    assert_eq!(server.shares(&json!({ "admitted": { "accounts": ["2", "3"], "owner": "1", "tile": "todo" } })), json!([]));
}

#[test]
fn many_are_asked_about_at_once() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["3"]);
    server.sets("todo", &[("l", "edit")], None, None);
    server.shares_with("todo", "2", "view");
    let admitted = server.shares(&json!({ "admitted": { "accounts": ["3", "2", "1", "2", "4", ""], "owner": "1", "tile": "todo" } }));
    let by = |way: &str, access: &str| json!({ "via": [way], "access": access, "named": true });
    assert_eq!(admitted, json!([["2", by("person", "view")], ["3", by("list", "edit")]]));
    assert_eq!(server.shares(&json!({ "viewers": { "owner": "1", "tile": "todo" } })), json!({ "accounts": ["2", "3"], "everyone": false }));
    assert_eq!(server.shares(&json!({ "people": { "owner": "1", "tile": "todo" } })), json!(["2", "3"]));
    assert_eq!(server.shares(&json!({ "editedByOthers": { "owner": "1" } })), json!(["todo"]));
    assert_eq!(server.shares(&json!({ "sharedWith": { "account": "3" } })), json!([{ "owner": "1", "tile": "todo" }]));
}

#[test]
fn a_list_is_its_owners_alone() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2", "3"]);
    let anna = json!({ "id": "1", "handle": "anna", "name": "Anna" });
    let members = json!([{ "handle": "berta", "name": "Berta" }, { "handle": "choir", "name": "The choir" }]);
    assert_eq!(server.shares(&json!({ "lists": { "account": "1" } })), json!({ "owned": [{ "id": "l", "name": "Family", "members": members }], "memberOf": [] }));
    assert_eq!(server.shares(&json!({ "lists": { "account": "2" } })), json!({ "owned": [], "memberOf": [{ "id": "l", "owner": anna }] }));

    for question in [json!({ "renameList": { "owner": "2", "list": "l", "name": "Mine" } }), json!({ "addMember": { "owner": "2", "list": "l", "person": "3" } })] {
        assert_eq!(server.shares(&question), "noList", "{question}");
    }
    let sets = json!({ "setAudience": { "owner": "2", "tile": "todo", "lists": [{ "id": "l", "access": "view" }], "everyone": null, "page": null } });
    assert_eq!(server.shares(&sets), json!({ "answer": "noList", "logged": [] }));
    assert_eq!(server.changes(&json!({ "deleteList": { "owner": "2", "list": "l" } })), json!(null));
    assert_eq!(server.shares(&json!({ "members": { "owner": "2", "list": "l" } })), json!([]));

    // Berta may leave it, and take nobody else off.
    let takes_off = |asker: &str, person: &str| server.shares(&json!({ "removeMember": { "asker": asker, "list": "l", "person": person } }));
    assert_eq!(takes_off("2", "3"), json!(null));
    assert_eq!(takes_off("2", "2"), json!({ "owner": "1", "removed": true }));
    assert_eq!(takes_off("2", "2"), json!(null));
    assert_eq!(takes_off("1", "2"), json!({ "owner": "1", "removed": false }));
}

#[test]
fn lists_have_names_of_their_own_and_a_limit() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &[]);
    let creates = |id: &str, name: &str| server.shares(&json!({ "createList": { "owner": "1", "id": id, "name": name } }));
    let renames = |list: &str, name: &str| server.shares(&json!({ "renameList": { "owner": "1", "list": list, "name": name } }));
    assert_eq!(creates("m", "FAMILY"), "taken");
    assert_eq!(creates("m", "Friends"), "done");
    assert_eq!((renames("m", "family"), renames("m", "FRIENDS")), (json!("taken"), json!("done")));
    for n in 0..18 {
        assert_eq!(creates(&format!("n{n}"), &format!("List {n}")), "done");
    }
    assert_eq!(creates("o", "One more"), "tooMany");

    assert_eq!((server.adds("l", "1"), server.adds("l", "nobody")), (json!("own"), json!("noPerson")));
    for n in 100..150 {
        server.does("INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, 'person' || ?1, 'P', '', '')", &[&n.to_string()]);
        assert_eq!(server.adds("l", &n.to_string()), "done");
    }
    assert_eq!((server.adds("l", "2"), server.adds("l", "100")), (json!("full"), json!("already")));
}

#[test]
fn a_change_is_told_once_and_only_when_something_changed() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2"]);
    server.sets("todo", &[("l", "view")], Some("view"), Some(true));
    server.sets("todo", &[("l", "view")], Some("view"), None);
    server.sets("todo", &[("l", "edit")], Some("edit"), Some(true));
    server.shares_with("todo", "2", "edit");
    server.shares_with("todo", "2", "edit");
    server.shares_with("todo", "2", "view");
    server.changes(&json!({ "stopPerson": { "owner": "1", "tile": "todo", "person": "2" } }));
    server.changes(&json!({ "stopPerson": { "owner": "1", "tile": "todo", "person": "2" } }));
    server.sets("todo", &[], None, Some(false));
    let list = json!({ "list": "Family" });
    let berta = json!({ "name": "Berta", "handle": "berta" });
    let told = [
        ("share.list_shared", &list),
        ("share.instance_shared", &Value::Null),
        ("share.page_on", &Value::Null),
        ("share.list_now_edit", &list),
        ("share.instance_now_edit", &Value::Null),
        ("share.person_shared_edit", &berta),
        ("share.person_now_view", &berta),
        ("share.person_stopped", &berta),
        ("share.list_stopped", &list),
        ("share.instance_stopped", &Value::Null),
        ("share.page_off", &Value::Null),
    ];
    let mut said = server.told();
    said.reverse();
    assert_eq!(said, told.map(|(code, values)| (code.to_owned(), values.clone())));
    assert_eq!(server.audience("todo"), json!({ "lists": [], "persons": [], "everyone": null, "page": false, "link": null }));
}

#[test]
fn a_change_answers_with_the_lines_it_wrote() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2"]);
    let (list, berta) = (json!([{ "id": "l", "access": "view" }]), json!([{ "id": "2", "access": "edit" }]));
    let many = json!({ "shareMany": { "owner": "1", "tiles": ["notes", "todo"], "lists": list, "persons": berta, "everyone": null } });
    let logged = ["share.person_shared_edit", "share.list_shared", "share.person_shared_edit", "share.list_shared"];
    assert_eq!(server.shares(&many), json!({ "answer": "done", "logged": logged }));
    assert_eq!(server.shares(&many), json!({ "answer": "done", "logged": [] }));
    let stop = json!({ "stopPerson": { "owner": "1", "tile": "todo", "person": "2" } });
    assert_eq!(server.shares(&stop), json!({ "answer": true, "logged": ["share.person_stopped"] }));
    assert_eq!(server.shares(&stop), json!({ "answer": false, "logged": [] }));
}

#[test]
fn the_newest_two_hundred_lines_are_kept() {
    let server = Server::with_people();
    for n in 0..205 {
        server.changes(&json!({ "note": { "owner": "1", "tile": "todo", "change": format!("share.n{n}") } }));
    }
    let told = server.told();
    assert_eq!((told.len(), told[0].0.as_str(), told[199].0.as_str()), (200, "share.n204", "share.n5"));
}

#[test]
fn many_tiles_are_shared_at_one_moment_or_not_at_all() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &[]);
    server.makes_list("m", "Friends", &[]);
    server.sets("todo", &[("l", "view")], Some("view"), None);
    let share = |now: Time, lists: &[&str], persons: &[&str]| {
        let named = |ids: &[&str]| ids.iter().map(|id| json!({ "id": id, "access": "edit" })).collect::<Vec<_>>();
        let question = json!({ "sharing": { "shareMany": { "owner": "1", "tiles": ["notes", "todo"], "lists": named(lists), "persons": named(persons), "everyone": null } } });
        server.ask(now, &question)["answer"].take()
    };
    assert_eq!(share(NOW, &["l", "x"], &["2"]), "noList");
    assert_eq!(share(NOW, &["l"], &["2", "x"]), json!({ "noPerson": "x" }));
    assert_eq!(share(NOW, &["l"], &["2", "1"]), "own");
    assert_eq!(server.audience("notes")["persons"], json!([]));

    assert_eq!(share(Time(NOW.0 + 1), &["m"], &["2"]), "done");
    let berta = json!({ "id": "2", "handle": "berta", "name": "Berta", "access": "edit" });
    let (family, friends) = (json!({ "id": "l", "name": "Family", "access": "view" }), json!({ "id": "m", "name": "Friends", "access": "edit" }));
    let all = json!({
        "notes": { "lists": [friends], "persons": [berta], "everyone": null, "page": false, "link": null },
        "todo": { "lists": [family, friends], "persons": [berta], "everyone": "view", "page": false, "link": null },
    });
    assert_eq!(server.shares(&json!({ "audiences": { "owner": "1" } })), all);
    let moments: Vec<String> = {
        let mut moments = server.db.prepare("SELECT shared_at FROM audience_lists WHERE list_id = 'm' UNION SELECT shared_at FROM person_shares").unwrap();
        moments.query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect()
    };
    assert_eq!(moments, [Time(NOW.0 + 1).to_string()]);
}

#[test]
fn a_tile_is_shared_with_fifty_people_at_most() {
    let server = Server::with_people();
    for n in 100..150 {
        server.does("INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, 'person' || ?1, 'P', '', '')", &[&n.to_string()]);
        assert_eq!(server.shares_with("todo", &n.to_string(), "view"), "done");
    }
    assert_eq!((server.shares_with("todo", "2", "view"), server.shares_with("todo", "100", "edit")), (json!("tooMany"), json!("done")));
    let many = json!({ "shareMany": { "owner": "1", "tiles": ["notes", "todo"], "lists": [], "persons": [{ "id": "2", "access": "view" }], "everyone": null } });
    assert_eq!(server.changes(&many), "tooMany");
    assert_eq!(server.audience("notes")["persons"], json!([]));
}

#[test]
fn who_no_longer_wants_what_somebody_shares_leaves_it() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2"]);
    server.sets("lunch", &[("l", "view")], None, None);
    server.shares_with("todo", "2", "view");
    server.shares_with("notes", "2", "view");
    assert_eq!(server.shares(&json!({ "personOwners": { "person": "2" } })), json!([{ "id": "1", "handle": "anna", "name": "Anna" }]));
    let knows = || server.shares(&json!({ "knows": { "owner": "1", "person": "2" } }));
    assert_eq!((knows(), server.shares(&json!({ "known": { "owner": "1" } }))), (json!(true), json!([{ "handle": "berta", "name": "Berta" }])));
    assert_eq!(server.changes(&json!({ "leave": { "person": "2", "owner": "1" } })), json!(["notes", "todo"]));
    assert_eq!(server.shares(&json!({ "personTiles": { "owner": "1", "person": "2" } })), json!([]));
    // The list still shows what is shared with it.
    assert!(server.admits(user("2"), "lunch").is_some() && server.admits(user("2"), "todo").is_none());
    assert_eq!(knows(), json!(true));
    let deleted = server.changes(&json!({ "deleteList": { "owner": "1", "list": "l" } }));
    assert_eq!((deleted, knows()), (json!({ "members": ["2"] }), json!(false)));
    assert_eq!(server.told()[0], ("share.list_deleted".to_owned(), json!({ "list": "Family" })));
}

#[test]
fn a_link_works_until_another_takes_its_place() {
    let server = Server::with_people();
    let creates = |token: &str| server.changes(&json!({ "createLink": { "owner": "1", "tile": "todo", "token": token, "hash": format!("#{token}") } }));
    let link = |hash: &str| server.shares(&json!({ "link": { "hash": hash } }));
    assert_eq!(creates("a"), json!(null));
    let first = json!({ "owner": "1", "tile": "todo", "token": "a", "hash": "#a", "createdAt": NOW.to_string() });
    assert_eq!((link("#a"), server.audience("todo")["link"].clone()), (first.clone(), first.clone()));
    assert_eq!(creates("b"), first);
    assert_eq!((link("#a"), link("#b")["token"].clone()), (json!(null), json!("b")));
    let revoke = json!({ "revokeLink": { "owner": "1", "tile": "todo" } });
    assert_eq!((server.changes(&revoke)["token"].clone(), server.changes(&revoke), link("#b")), (json!("b"), json!(null), json!(null)));
    assert_eq!(server.told().iter().map(|(code, _)| code.as_str()).collect::<Vec<_>>(), ["share.link_revoked", "share.link_replaced", "share.link_created"]);
}

#[test]
fn all_sharing_of_a_tile_ends_with_it() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2"]);
    server.shares_with("todo", "2", "view");
    server.sets("todo", &[("l", "view")], Some("view"), Some(true));
    server.sets("notes", &[], None, Some(true));
    server.changes(&json!({ "createLink": { "owner": "1", "tile": "todo", "token": "a", "hash": "h" } }));
    let end = json!({ "endAudience": { "owner": "1", "tile": "todo", "reason": "share.unpublished" } });
    let before = server.audience("todo");
    let lines = server.told().len();
    assert_eq!((server.changes(&end), server.changes(&end)), (before, json!(null)));
    assert_eq!((server.told().len(), server.told()[0].0.as_str()), (lines + 1, "share.unpublished"));
    assert_eq!(server.admits(user("2"), "todo"), None);

    server.changes(&json!({ "keepOnPage": { "owner": "1", "tiles": ["notes"], "reason": "share.unpublished" } }));
    assert_eq!(server.audience("notes")["page"], true);
    server.changes(&json!({ "keepOnPage": { "owner": "1", "tiles": [], "reason": "share.unpublished" } }));
    assert_eq!((server.audience("notes")["page"].clone(), server.told().len()), (json!(false), lines + 2));
}

#[test]
fn a_board_keeps_what_a_tile_was_called() {
    let server = Server::with_people();
    let title = |tile: &str| server.shares(&json!({ "title": { "viewer": "2", "owner": "1", "tile": tile } }));
    for (tile, called) in [("todo", "To do"), ("notes", "Notes"), ("todo", "To-dos")] {
        server.shares(&json!({ "noteTitle": { "viewer": "2", "owner": "1", "tile": tile, "title": { "title": called } } }));
    }
    assert_eq!(title("todo"), json!({ "owner": { "handle": "anna", "name": "Anna" }, "title": { "title": "To-dos" } }));
    server.shares(&json!({ "keepTitles": { "viewer": "2", "tiles": ["@anna/todo", "@berta/notes"] } }));
    assert_eq!((title("todo").is_null(), title("notes").is_null()), (false, true));
    server.shares(&json!({ "forgetTitles": { "viewer": "2", "owner": "1" } }));
    assert!(title("todo").is_null());
}

#[test]
fn a_tile_that_knows_its_people_names_only_who_said_yes() {
    let server = Server::with_people();
    let by = |tile: &'static str, person: &'static str| {
        let Writer { kept, told } = server.with(NOW, move |everyone| everyone.writer("1", tile, person)).unwrap();
        (kept.is_some(), told.map(|told| format!("{} ({})", told.name, told.id)))
    };
    let named = |name: &str| (true, Some(name.to_owned()));
    let answers = |person: &str, answer: &str, id: Option<&str>| {
        server.does(
            "INSERT OR REPLACE INTO people_answers (owner_id, widget, person_id, answer, at, tile_id) VALUES ('1', 'todo', ?, ?, '', NULLIF(?, ''))",
            &[person, answer, id.unwrap_or_default()],
        );
    };
    server.shares_with("todo", "2", "edit");
    assert_eq!((by("todo", "2"), by("todo", "1"), by("todo", "gone")), (named("Berta (berta)"), named("Anna (anna)"), (true, None)));

    server.does("INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES ('1', 'todo', '', '')", &[]);
    assert_eq!((by("todo", "2"), by("todo", "1"), by("notes", "2")), ((false, None), (false, None), named("Berta (berta)")));
    assert_eq!(by("todo", "3"), named("The choir (choir)"), "it is not one of the tile's people");
    answers("1", "yes", Some("pp_a"));
    answers("2", "yes", Some("pp_b"));
    assert_eq!((by("todo", "1"), by("todo", "2")), (named("Anna (pp_a)"), named("Berta (pp_b)")));
    server.suspend("2");
    assert_eq!((by("todo", "1"), by("todo", "2")), (named("Anna (pp_a)"), (true, None)));
    server.suspend("1");
    assert_eq!(by("todo", "1"), (true, None));
    answers("2", "no", None);
    assert_eq!(by("todo", "2"), (false, None));
}

#[test]
fn a_change_says_which_lines_it_wrote() {
    let server = Server::with_people();
    let logged = server.with(NOW, |everyone| {
        everyone.share_person("1", "todo", "2", Access::View)?;
        everyone.log_share("1", "todo", "share.people_on")?;
        let first = everyone.logged();
        everyone.end_audience("1", "todo", "share.unpublished")?;
        Ok((first, everyone.logged(), everyone.logged()))
    });
    let codes = |codes: &[&str]| codes.iter().map(|&code| code.to_owned()).collect::<Vec<_>>();
    assert_eq!(logged.unwrap(), (codes(&["share.person_shared", "share.people_on"]), codes(&["share.unpublished"]), vec![]));
    assert_eq!(server.told().len(), 3);
}
