use serde_json::{Value, json};
use tilee_storage::sharing::{Audience, Changed, Share, Shared, SharedTile, Viewers, Writer};
use tilee_storage::{Access, Admission, Directory, Everyone, Result, Settings, Visitor, Way};

use super::{NOW, Server, later, settings};

const VIEW: Access = Access::View;
const EDIT: Access = Access::Edit;

impl Server {
    /// What an owner says of one of their tiles or lists; the answer, and the lines that it wrote in their log.
    fn changes<T: Send + 'static>(&self, change: impl FnOnce(&Everyone<'_>) -> Result<T> + Send + 'static) -> (T, Vec<String>) {
        self.now(move |everyone| Ok((change(everyone)?, everyone.logged())))
    }

    /// A list of Anna's with these people.
    fn makes_list(&self, id: &'static str, name: &'static str, people: &[&'static str]) {
        assert_eq!(self.creates_list(id, name), Changed::Done);
        for person in people {
            assert_eq!(self.adds(id, person), Changed::Done);
        }
    }

    fn creates_list(&self, id: &str, name: &str) -> Changed {
        let (id, name) = (id.to_owned(), name.to_owned());
        self.now(move |everyone| everyone.create_list("1", &id, &name))
    }

    fn adds(&self, list: &'static str, person: &str) -> Changed {
        let person = person.to_owned();
        self.now(move |everyone| everyone.add_member("1", list, &person))
    }

    /// Shares a tile of Anna's with one person.
    fn shares_with(&self, tile: &'static str, person: &str, access: Access) -> Shared {
        let person = person.to_owned();
        self.now(move |everyone| everyone.share_person("1", tile, &person, access))
    }

    /// Shares it with lists, with everyone, and on the page, in the place of what it was.
    fn sets(&self, tile: &'static str, lists: &[(&str, Access)], everyone: Option<Access>, page: Option<bool>) {
        let lists = named(lists);
        assert_eq!(self.now(move |all| all.set_audience("1", tile, &lists, everyone, page)), Shared::Done);
    }

    fn audience(&self, tile: &'static str) -> Audience {
        self.now(move |everyone| everyone.audience("1", tile))
    }

    /// How a visitor sees Anna's tile.
    fn admits(&self, visitor: Visitor, tile: &'static str) -> Option<(Vec<Way>, Access, bool)> {
        self.now(move |everyone| everyone.admission(&visitor, "1", tile)).map(|Admission { via, access, named }| (via, access, named))
    }

    /// The codes of the sentences about Anna's sharing, the last one first, each with its values.
    fn told(&self) -> Vec<(String, Value)> {
        let lines = self.now(|everyone| everyone.log("1"));
        lines.into_iter().map(|line| line.said.unwrap()).map(|said| (said["code"].as_str().unwrap().to_owned(), said["values"].clone())).collect()
    }
}

/// Lists or persons, each with what they may do.
fn named(all: &[(&str, Access)]) -> Vec<Share> {
    all.iter().map(|&(id, access)| Share { id: id.into(), access }).collect()
}

fn texts<const N: usize>(all: [&str; N]) -> [String; N] {
    all.map(String::from)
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
    server.sets("todo", &[("l", EDIT)], None, None);
    assert_eq!(see(user("2")), Some((vec![Way::List], EDIT, true)));
    assert_eq!((see(user("1")), see(user("3")), see(Visitor::Anonymous)), (None, None, None));
    assert_eq!((see(on_lists(&["l"])), see(on_lists(&["m"]))), (Some((vec![Way::List], VIEW, true)), None));

    server.shares_with("todo", "2", VIEW);
    server.sets("todo", &[("l", VIEW)], Some(EDIT), None);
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
    let Viewers { accounts, everyone } = server.now(|everyone| everyone.viewers("1", "todo"));
    assert_eq!((accounts.len(), everyone, server.audience("todo").page), (0, true, true));

    let without = Server { directory: Directory::open(server.dir.path(), Settings { pages: false, ..settings() }, server.clock.clone()).unwrap(), ..server };
    assert_eq!((without.admits(Visitor::Anonymous, "todo"), without.audience("todo").page), (None, false));
}

#[test]
fn a_public_link_shows_its_own_tile_to_whoever_has_it() {
    let server = Server::with_people();
    server.does("INSERT INTO public_links (owner_id, widget, token, hash, created_at) VALUES ('1', 'todo', 't', 'h', '2026-12-01T00:00:00.000Z')", &[]);
    let has = |hash: &str| Visitor::Link { hash: hash.into() };
    assert_eq!(server.admits(has("h"), "todo"), Some((vec![Way::Link], VIEW, false)));
    assert_eq!((server.admits(has("h"), "plan"), server.admits(has("t"), "todo"), server.admits(user("2"), "todo")), (None, None, None));
    assert_eq!(server.now(|everyone| everyone.admission(&Visitor::Link { hash: "h".into() }, "2", "todo")), None);
    server.suspend("1");
    assert_eq!(server.admits(has("h"), "todo"), None);
}

#[test]
fn whoever_comes_to_a_page_is_somebody() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &[]);
    let is = |signed_in: Option<&'static str>, looks_as: Option<&'static str>| server.now(move |everyone| everyone.visitor_of_page("1", signed_in, looks_as));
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
    server.sets("todo", &[], Some(EDIT), None);
    server.shares_with("todo", "2", VIEW);
    assert!(server.admits(user("2"), "todo").is_some());
    server.suspend("1");
    assert_eq!((server.admits(user("2"), "todo"), server.admits(on_lists(&[]), "todo")), (None, None));
    assert_eq!(server.now(|everyone| everyone.admitted(&texts(["2", "3"]), "1", "todo")), []);
}

#[test]
fn many_are_asked_about_at_once() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["3"]);
    server.sets("todo", &[("l", EDIT)], None, None);
    server.shares_with("todo", "2", VIEW);
    let by = |id: &str, way: Way, access: Access| (id.to_owned(), Admission { via: vec![way], access, named: true });
    let admitted = server.now(|everyone| everyone.admitted(&texts(["3", "2", "1", "2", "4", ""]), "1", "todo"));
    assert_eq!(admitted, [by("2", Way::Person, VIEW), by("3", Way::List, EDIT)]);
    let Viewers { accounts, everyone } = server.now(|everyone| everyone.viewers("1", "todo"));
    assert_eq!((accounts, everyone), (texts(["2", "3"]).into(), false));
    assert_eq!(server.now(|everyone| everyone.people("1", "todo")), ["2", "3"]);
    assert_eq!(server.now(|everyone| everyone.edited_by_others("1")), ["todo"]);
    let shared: Vec<_> = server.now(|everyone| everyone.shared_with("3")).into_iter().map(|SharedTile { owner, tile }| (owner, tile)).collect();
    assert_eq!(shared, [("1".into(), "todo".into())]);
}

#[test]
fn a_list_is_its_owners_alone() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2", "3"]);
    let lists = |account: &'static str| json!(server.now(move |everyone| everyone.lists(account)));
    let members = json!([{ "handle": "berta", "name": "Berta" }, { "handle": "choir", "name": "The choir" }]);
    assert_eq!(lists("1"), json!({ "owned": [{ "id": "l", "name": "Family", "members": members }], "memberOf": [] }));
    let anna = json!({ "id": "1", "handle": "anna", "name": "Anna" });
    assert_eq!(lists("2"), json!({ "owned": [], "memberOf": [{ "id": "l", "owner": anna }] }));

    let of_bertas = server.now(|everyone| Ok((everyone.rename_list("2", "l", "Mine")?, everyone.add_member("2", "l", "3")?)));
    assert_eq!(of_bertas, (Changed::NoList, Changed::NoList));
    assert_eq!(server.changes(|everyone| everyone.set_audience("2", "todo", &named(&[("l", VIEW)]), None, None)), (Shared::NoList, vec![]));
    assert!(server.now(|everyone| everyone.delete_list("2", "l")).is_none());
    assert_eq!(server.now(|everyone| everyone.members("2", "l")), [""; 0]);

    // Berta may leave it, and take nobody else off.
    let takes_off = |asker: &'static str, person: &'static str| server.now(move |everyone| everyone.remove_member(asker, "l", person)).map(|left| (left.owner, left.removed));
    assert_eq!((takes_off("2", "3"), takes_off("2", "2"), takes_off("2", "2")), (None, Some(("1".into(), true)), None));
    assert_eq!(takes_off("1", "2"), Some(("1".into(), false)));
}

#[test]
fn lists_have_names_of_their_own_and_a_limit() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &[]);
    let renames = |list: &'static str, name: &'static str| server.now(move |everyone| everyone.rename_list("1", list, name));
    assert_eq!((server.creates_list("m", "FAMILY"), server.creates_list("m", "Friends")), (Changed::Taken, Changed::Done));
    assert_eq!((renames("m", "family"), renames("m", "FRIENDS")), (Changed::Taken, Changed::Done));
    for n in 0..18 {
        assert_eq!(server.creates_list(&format!("n{n}"), &format!("List {n}")), Changed::Done);
    }
    assert_eq!(server.creates_list("o", "One more"), Changed::TooMany);

    assert_eq!((server.adds("l", "1"), server.adds("l", "nobody")), (Changed::Own, Changed::NoPerson));
    for n in 100..150 {
        server.does("INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, 'person' || ?1, 'P', '', '')", &[&n.to_string()]);
        assert_eq!(server.adds("l", &n.to_string()), Changed::Done);
    }
    assert_eq!((server.adds("l", "2"), server.adds("l", "100")), (Changed::Full, Changed::Already));
}

#[test]
fn a_change_is_told_once_and_only_when_something_changed() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2"]);
    server.sets("todo", &[("l", VIEW)], Some(VIEW), Some(true));
    server.sets("todo", &[("l", VIEW)], Some(VIEW), None);
    server.sets("todo", &[("l", EDIT)], Some(EDIT), Some(true));
    server.shares_with("todo", "2", EDIT);
    server.shares_with("todo", "2", EDIT);
    server.shares_with("todo", "2", VIEW);
    let stops = || server.now(|everyone| everyone.stop_person("1", "todo", "2"));
    assert_eq!((stops(), stops()), (true, false));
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
    assert!(server.audience("todo").is_empty());
}

#[test]
fn a_change_answers_with_the_lines_it_wrote() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2"]);
    let shares = || server.changes(|everyone| everyone.share_many("1", &texts(["notes", "todo"]), &named(&[("l", VIEW)]), &named(&[("2", EDIT)]), None));
    let logged = ["share.person_shared_edit", "share.list_shared", "share.person_shared_edit", "share.list_shared"];
    assert_eq!((shares(), shares()), ((Shared::Done, texts(logged).into()), (Shared::Done, vec![])));
    let stops = || server.changes(|everyone| everyone.stop_person("1", "todo", "2"));
    assert_eq!((stops(), stops()), ((true, texts(["share.person_stopped"]).into()), (false, vec![])));
    // Of one step that does several things each part hears its own.
    let logged = server.now(|everyone| {
        everyone.share_person("1", "todo", "2", VIEW)?;
        everyone.log_share("1", "todo", "share.people_on")?;
        let first = everyone.logged();
        everyone.end_audience("1", "todo", "share.unpublished")?;
        Ok((first, everyone.logged(), everyone.logged()))
    });
    assert_eq!(logged, (texts(["share.person_shared", "share.people_on"]).into(), texts(["share.unpublished"]).into(), vec![]));
}

#[test]
fn the_newest_two_hundred_lines_are_kept() {
    let server = Server::with_people();
    for n in 0..205 {
        server.now(move |everyone| everyone.log_share("1", "todo", &format!("share.n{n}")));
    }
    let told = server.told();
    assert_eq!((told.len(), told[0].0.as_str(), told[199].0.as_str()), (200, "share.n204", "share.n5"));
}

#[test]
fn many_tiles_are_shared_at_one_moment_or_not_at_all() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &[]);
    server.makes_list("m", "Friends", &[]);
    server.sets("todo", &[("l", VIEW)], Some(VIEW), None);
    let share = |ms: i64, lists: &[&str], persons: &[&str]| {
        let all = |ids: &[&str]| named(&ids.iter().map(|&id| (id, EDIT)).collect::<Vec<_>>());
        let (lists, persons) = (all(lists), all(persons));
        server.at(later(ms), move |everyone| everyone.share_many("1", &texts(["notes", "todo"]), &lists, &persons, None))
    };
    assert_eq!(share(0, &["l", "x"], &["2"]), Shared::NoList);
    assert_eq!(share(0, &["l"], &["2", "x"]), Shared::NoPerson("x".into()));
    assert_eq!(share(0, &["l"], &["2", "1"]), Shared::Own);
    assert!(server.audience("notes").is_empty());

    assert_eq!(share(1, &["m"], &["2"]), Shared::Done);
    let berta = json!({ "id": "2", "handle": "berta", "name": "Berta", "access": "edit" });
    let (family, friends) = (json!({ "id": "l", "name": "Family", "access": "view" }), json!({ "id": "m", "name": "Friends", "access": "edit" }));
    let all = json!({
        "notes": { "lists": [friends], "persons": [berta], "everyone": null, "page": false, "link": null },
        "todo": { "lists": [family, friends], "persons": [berta], "everyone": "view", "page": false, "link": null },
    });
    assert_eq!(json!(server.now(|everyone| everyone.audiences("1"))), all);
    let moments: Vec<String> = {
        let mut moments = server.db.prepare("SELECT shared_at FROM audience_lists WHERE list_id = 'm' UNION SELECT shared_at FROM person_shares").unwrap();
        moments.query_map([], |row| row.get(0)).unwrap().map(|moment| moment.unwrap()).collect()
    };
    assert_eq!(moments, [later(1).to_string()]);
}

#[test]
fn a_tile_is_shared_with_fifty_people_at_most() {
    let server = Server::with_people();
    for n in 100..150 {
        server.does("INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, 'person' || ?1, 'P', '', '')", &[&n.to_string()]);
        assert_eq!(server.shares_with("todo", &n.to_string(), VIEW), Shared::Done);
    }
    assert_eq!((server.shares_with("todo", "2", VIEW), server.shares_with("todo", "100", EDIT)), (Shared::TooMany, Shared::Done));
    let many = server.now(|everyone| everyone.share_many("1", &texts(["notes", "todo"]), &[], &named(&[("2", VIEW)]), None));
    assert_eq!((many, server.audience("notes").is_empty()), (Shared::TooMany, true));
}

#[test]
fn who_no_longer_wants_what_somebody_shares_leaves_it() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2"]);
    server.sets("lunch", &[("l", VIEW)], None, None);
    server.shares_with("todo", "2", VIEW);
    server.shares_with("notes", "2", VIEW);
    let owners = server.now(|everyone| everyone.person_owners("2"));
    assert_eq!(json!(owners), json!([{ "id": "1", "handle": "anna", "name": "Anna" }]));
    let knows = || server.now(|everyone| everyone.knows("1", "2"));
    assert_eq!((knows(), json!(server.now(|everyone| everyone.known("1")))), (true, json!([{ "handle": "berta", "name": "Berta" }])));
    assert_eq!(server.now(|everyone| everyone.leave("2", "1")), ["notes", "todo"]);
    assert_eq!(server.now(|everyone| everyone.person_tiles("1", "2")), [""; 0]);
    // The list still shows what is shared with it.
    assert!(server.admits(user("2"), "lunch").is_some() && server.admits(user("2"), "todo").is_none() && knows());
    let deleted = server.now(|everyone| everyone.delete_list("1", "l")).unwrap();
    assert_eq!((deleted.members, knows()), (vec!["2".into()], false));
    assert_eq!(server.told()[0], ("share.list_deleted".to_owned(), json!({ "list": "Family" })));
}

#[test]
fn a_link_works_until_another_takes_its_place() {
    let server = Server::with_people();
    let creates = |token: &'static str| server.now(move |everyone| everyone.create_link("1", "todo", token, &format!("#{token}"))).map(|before| before.token);
    let link = |hash: &'static str| server.now(move |everyone| everyone.link(hash));
    assert_eq!(creates("a"), None);
    let first = json!({ "owner": "1", "tile": "todo", "token": "a", "hash": "#a", "createdAt": NOW.to_string() });
    assert_eq!((json!(link("#a")), json!(server.audience("todo").link)), (first.clone(), first));
    assert_eq!(creates("b"), Some("a".into()));
    assert_eq!((link("#a").is_none(), link("#b").unwrap().token), (true, "b".into()));
    let revokes = || server.now(|everyone| everyone.revoke_link("1", "todo")).map(|link| link.token);
    assert_eq!((revokes(), revokes(), link("#b").is_none()), (Some("b".into()), None, true));
    assert_eq!(server.told().iter().map(|(code, _)| code.as_str()).collect::<Vec<_>>(), ["share.link_revoked", "share.link_replaced", "share.link_created"]);
}

#[test]
fn all_sharing_of_a_tile_ends_with_it() {
    let server = Server::with_people();
    server.makes_list("l", "Family", &["2"]);
    server.shares_with("todo", "2", VIEW);
    server.sets("todo", &[("l", VIEW)], Some(VIEW), Some(true));
    server.sets("notes", &[], None, Some(true));
    server.now(|everyone| everyone.create_link("1", "todo", "a", "h"));
    let (before, lines) = (json!(server.audience("todo")), server.told().len());
    let ends = || server.now(|everyone| everyone.end_audience("1", "todo", "share.unpublished"));
    assert_eq!((json!(ends()), ends().is_none()), (before, true));
    assert_eq!((server.told().len(), server.told()[0].0.as_str()), (lines + 1, "share.unpublished"));
    assert_eq!(server.admits(user("2"), "todo"), None);

    let keeps = |tiles: &'static [&str]| server.now(move |everyone| everyone.keep_on_page("1", &tiles.iter().map(ToString::to_string).collect::<Vec<_>>(), "share.unpublished"));
    keeps(&["notes"]);
    assert!(server.audience("notes").page);
    keeps(&[]);
    assert_eq!((server.audience("notes").page, server.told().len()), (false, lines + 2));
}

#[test]
fn a_board_keeps_what_a_tile_was_called() {
    let server = Server::with_people();
    let title = |tile: &'static str| server.now(move |everyone| everyone.title("2", "1", tile)).map(|ended| (ended.owner.name, ended.title.get().to_owned()));
    for (tile, called) in [("todo", "\"To do\""), ("notes", "\"Notes\""), ("todo", "\"To-dos\"")] {
        server.now(move |everyone| everyone.note_title("2", "1", tile, called));
    }
    assert_eq!(title("todo"), Some(("Anna".into(), "\"To-dos\"".into())));
    server.now(|everyone| everyone.keep_titles("2", &texts(["@anna/todo", "@berta/notes"])));
    assert_eq!((title("todo").is_some(), title("notes")), (true, None));
    server.now(|everyone| everyone.forget_titles("2", "1"));
    assert_eq!(title("todo"), None);
}

#[test]
fn a_tile_that_knows_its_people_names_only_who_said_yes() {
    let server = Server::with_people();
    let by = |tile: &'static str, person: &'static str| {
        let Writer { kept, told } = server.now(move |everyone| everyone.writer("1", tile, person));
        (kept.is_some(), told.map(|told| format!("{} ({})", told.name, told.id)))
    };
    let named = |name: &str| (true, Some(name.to_owned()));
    let answers = |person: &str, answer: &str, id: Option<&str>| {
        server.does(
            "INSERT OR REPLACE INTO people_answers (owner_id, widget, person_id, answer, at, tile_id) VALUES ('1', 'todo', ?, ?, '', NULLIF(?, ''))",
            &[person, answer, id.unwrap_or_default()],
        );
    };
    server.shares_with("todo", "2", EDIT);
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
