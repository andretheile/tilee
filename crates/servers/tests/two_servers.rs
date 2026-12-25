//! Servers that talk to each other as hubs do, over a network that is a map in memory and a clock that is a number.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use tempfile::TempDir;
use tilee_servers::keys::ServerKey;
use tilee_servers::signed::{Headers, sign_request};
use tilee_servers::{
    About, Account, Answer, Build, CARD, Error, Fact, Given, News, No, Page, Proposal, Received, Sending, ServerName, Servers, Signed, State, Step, Titles, Trouble, Wish,
};

const SECOND: i64 = 1000;
const MINUTE: i64 = 60 * SECOND;
const DAY: i64 = 24 * 60 * MINUTE;

/// A tile as its owner's hub has it.
#[derive(Clone)]
struct Tile {
    page: String,
    data: Option<String>,
    /// Somebody suspended the owner: the tile is there and not shown to others.
    paused: bool,
}

/// A hub as far as this crate can see it.
struct Hub {
    servers: Servers,
    folder: TempDir,
    build: Option<Build>,
    people: BTreeMap<String, Account>,
    /// By the owner's id and the tile's name.
    tiles: HashMap<(String, String), Tile>,
    news: Vec<News>,
}

#[derive(Default)]
struct Net {
    clock: Arc<AtomicI64>,
    hubs: BTreeMap<String, RefCell<Hub>>,
    down: RefCell<BTreeSet<String>>,
    /// What answers in place of a server, when something else does.
    instead: RefCell<HashMap<String, Answer>>,
    /// Every message that was carried, with its answer.
    carried: RefCell<Vec<(Signed, Answer)>>,
    cards: Cell<u32>,
}

fn name(text: &str) -> ServerName {
    ServerName::parse(text).unwrap()
}

fn titles(title: &str) -> Titles {
    Titles { title: title.to_owned(), en: None, de: None }
}

fn open(clock: &Arc<AtomicI64>, folder: &TempDir, name: &str, build: Option<Build>) -> Servers {
    let clock = Arc::clone(clock);
    Servers::open(tilee_servers::Options { folder: folder.path(), name, build, clock: Box::new(move || clock.load(Ordering::Relaxed)) }).unwrap()
}

impl Net {
    fn new() -> Self {
        let net = Self::default();
        net.clock.store(1_798_060_000_000, Ordering::Relaxed);
        net
    }

    /// `tilee.app` with Andi's tile Budget, and `mira.example` with Mira.
    fn pair() -> Self {
        let mut net = Self::new();
        net.add("tilee.app", &["andi"], None);
        net.add("mira.example", &["mira", "tom"], None);
        net.tile("tilee.app", "andi", "budget", "<p>1</p>", Some(r#"{"left":5}"#));
        net
    }

    fn add(&mut self, server: &str, people: &[&str], build: Option<Build>) {
        let folder = tempfile::tempdir().unwrap();
        let servers = open(&self.clock, &folder, server, build.clone());
        let person = |handle: &&str| ((*handle).to_owned(), Account { handle: (*handle).to_owned(), name: handle.to_uppercase(), id: id(server, handle) });
        let hub = Hub { servers, folder, build, people: people.iter().map(person).collect(), tiles: HashMap::new(), news: Vec::new() };
        self.hubs.insert(server.to_owned(), RefCell::new(hub));
    }

    fn hub<T>(&self, server: &str, with: impl FnOnce(&mut Hub) -> T) -> T {
        with(&mut self.hubs[server].borrow_mut())
    }

    fn servers<T>(&self, server: &str, with: impl FnOnce(&mut Servers) -> T) -> T {
        self.hub(server, |hub| with(&mut hub.servers))
    }

    fn restart(&self, server: &str) {
        self.hub(server, |hub| hub.servers = open(&self.clock, &hub.folder, server, hub.build.clone()));
    }

    /// Everything in a server's file, once nobody has it open.
    fn on_disk(&self, server: &str) -> String {
        let elsewhere = tempfile::tempdir().unwrap();
        self.hub(server, |hub| hub.servers = open(&self.clock, &elsewhere, server, None));
        let file = std::fs::read(self.hub(server, |hub| hub.folder.path().join("servers.sqlite"))).unwrap();
        self.restart(server);
        String::from_utf8_lossy(&file).into_owned()
    }

    fn later(&self, by: i64) {
        self.clock.fetch_add(by, Ordering::Relaxed);
    }

    fn tile(&self, server: &str, owner: &str, widget: &str, page: &str, data: Option<&str>) {
        let key = (id(server, owner), widget.to_owned());
        self.hub(server, |hub| {
            hub.tiles.insert(key.clone(), Tile { page: page.to_owned(), data: data.map(str::to_owned), paused: false });
            hub.servers.tile_changed(&key.0, &key.1).unwrap();
        });
    }

    /// Does a request as a hub would.
    fn carry(&self, sending: &Sending) -> Option<Answer> {
        let to = sending.to.as_str();
        if self.down.borrow().contains(to) || !self.hubs.contains_key(to) {
            return None;
        }
        if let Some(instead) = self.instead.borrow().get(to) {
            return Some(instead.clone());
        }
        let Some(message) = &sending.message else {
            assert_eq!(sending.path, CARD);
            self.cards.set(self.cards.get() + 1);
            return Some(self.servers(to, |servers| servers.card()));
        };
        let answer = self.hand_over(to, &message.headers, &message.body);
        let kept = Signed { headers: message.headers.clone(), body: message.body.clone() };
        self.carried.borrow_mut().push((kept, answer.clone()));
        Some(answer)
    }

    /// Gives a server a message, whoever it is from.
    fn hand_over(&self, to: &str, headers: &Headers, body: &str) -> Answer {
        let mut step = self.servers(to, |servers| servers.receive(headers, body.to_owned())).unwrap();
        loop {
            let (question, about) = match step {
                Step::Answer { answer, news } => {
                    self.hub(to, |hub| hub.news.extend(news));
                    return answer;
                }
                Step::Ask { question, about } => (question, about),
            };
            let fact = match about {
                About::Card { sending } => {
                    let answer = self.carry(&sending);
                    self.servers(to, |servers| servers.sent(&sending.id, answer.as_ref())).unwrap();
                    Fact::Asked
                }
                About::Person { handle } => Fact::Person { id: self.hub(to, |hub| hub.people.get(&handle).map(|person| person.id.clone())) },
                About::Tile { owner, widget, have } => self.hub(to, |hub| {
                    let from = hub.people.values().find(|person| person.id == owner).cloned().unwrap();
                    match hub.tiles.get(&(owner, widget)) {
                        None => Fact::Gone,
                        Some(tile) if tile.paused => Fact::NotNow,
                        Some(tile) => {
                            let page = Page { version: format!("p{}", tile.page), html: tile.page.clone() };
                            let version = tile.data.as_ref().map_or_else(|| "none".to_owned(), |data| format!("d{data}"));
                            let data = serde_json::json!({ "version": version, "at": null, "value": tile.data.clone().unwrap_or_else(|| "null".to_owned()) });
                            Fact::Tile {
                                from,
                                manifest: r#"{"title":"Budget"}"#.to_owned(),
                                page: (have.page.as_ref() != Some(&page.version)).then_some(page),
                                data: (have.data.as_ref() != Some(&version)).then(|| serde_json::from_value(data).unwrap()),
                            }
                        }
                    }
                }),
            };
            step = self.servers(to, |servers| servers.reply(&question, fact)).unwrap().unwrap();
        }
    }

    /// Lets every server say what it has to, until nobody has anything.
    fn settle(&self) {
        for _ in 0..100 {
            let mut quiet = true;
            for (server, hub) in &self.hubs {
                let due = hub.borrow_mut().servers.due().unwrap();
                for sending in due.sendings {
                    quiet = false;
                    let answer = if self.down.borrow().contains(server) { None } else { self.carry(&sending) };
                    let news = hub.borrow_mut().servers.sent(&sending.id, answer.as_ref()).unwrap();
                    hub.borrow_mut().news.extend(news);
                }
            }
            if quiet {
                return;
            }
        }
        panic!("they never stop talking");
    }

    /// A message that a server signs with its own key, saying whatever it likes.
    fn signs(&self, from: &str, to: &str, body: &str) -> Signed {
        let key = ServerKey::load_or_make(&self.hub(from, |hub| hub.folder.path().join("server-key"))).unwrap();
        let created = u64::try_from(self.clock.load(Ordering::Relaxed) / SECOND).unwrap();
        Signed { headers: sign_request(&key, &name(from), &name(to), created, body.as_bytes()).0, body: body.to_owned() }
    }

    /// The status and the body of the answer to such a message.
    fn says(&self, from: &str, to: &str, body: &str) -> (u16, String) {
        let Signed { headers, body } = self.signs(from, to, body);
        let answer = self.hand_over(to, &headers, &body);
        (answer.status, answer.body)
    }

    fn meet(&self, server: &str, other: &str) {
        if let Some(sending) = self.servers(server, |servers| servers.meet(&name(other))).unwrap() {
            let answer = self.carry(&sending);
            self.servers(server, |servers| servers.sent(&sending.id, answer.as_ref())).unwrap();
        }
    }

    fn propose(&self, from: &str, widget: &str, to: &str) -> Result<Proposal, No> {
        let ((owner, server), (handle, other)) = (from.split_once('@').unwrap(), to.split_once('@').unwrap());
        self.meet(server, other);
        let owner = self.hub(server, |hub| hub.people[owner].clone());
        let wish = Wish { session: "s1".into(), owner, widget: widget.into(), titles: titles("Budget"), handle: handle.into(), server: name(other) };
        no(self.servers(server, |servers| servers.propose(wish)))
    }

    /// Both steps, and the offer on its way.
    fn offer(&self, from: &str, widget: &str, to: &str) -> Given {
        let (owner, server) = from.split_once('@').unwrap();
        let code = self.propose(from, widget, to).unwrap().code;
        let given = self.servers(server, |servers| servers.confirm("s1", &id(server, owner), &code, &titles("Budget"))).unwrap();
        self.settle();
        given
    }

    fn accept(&self, who: &str, share: &Given, from: &str) -> Result<Received, No> {
        let (handle, server) = who.split_once('@').unwrap();
        let person = self.hub(server, |hub| hub.people[handle].clone());
        let taken = no(self.servers(server, |servers| servers.accept(&person, &name(from), &share.share)));
        self.settle();
        taken
    }

    /// Andi's Budget, offered to Mira, taken and there.
    fn shared(&self) -> Given {
        let share = self.offer("andi@tilee.app", "budget", "mira@mira.example");
        self.accept("mira@mira.example", &share, "tilee.app").unwrap();
        share
    }

    fn given(&self) -> Vec<Given> {
        self.servers("tilee.app", |servers| servers.given(&id("tilee.app", "andi"))).unwrap()
    }

    fn received(&self) -> Vec<Received> {
        self.servers("mira.example", |servers| servers.received(&id("mira.example", "mira"))).unwrap()
    }

    /// What Mira sees of Budget: its page and its data. Looking has a newer one fetched for the next time.
    fn looks(&self) -> Option<(String, String)> {
        let (mira, from) = (id("mira.example", "mira"), name("tilee.app"));
        let seen = self.servers("mira.example", |servers| {
            let received = servers.look(&mira, &from, "andi", "budget").unwrap()?;
            received.copy.as_ref()?;
            let page = servers.page(&mira, &from, &received.share).unwrap()?;
            let data = servers.data(&mira, &from, &received.share).unwrap()?;
            Some((page.html, data.value.get().to_owned()))
        });
        self.settle();
        seen
    }

    fn said(&self, what: &str) -> usize {
        self.carried.borrow().iter().filter(|(message, _)| message.body.contains(&format!(r#""say":"{what}""#))).count()
    }
}

/// The number of an account, as the hub gives them: fifteen digits, of the server and the handle.
fn id(server: &str, handle: &str) -> String {
    let sum = format!("{handle}@{server}").bytes().fold(7_u64, |sum, byte| (sum * 131 + u64::from(byte)) % 899_999_999_999_999);
    (100_000_000_000_000 + sum).to_string()
}

fn no<T>(result: Result<T, Error>) -> Result<T, No> {
    result.map_err(|error| match error {
        Error::No(no) => no,
        error => panic!("{error}"),
    })
}

fn seen(page: &str, data: &str) -> Option<(String, String)> {
    Some((page.to_owned(), data.to_owned()))
}

#[test]
fn a_tile_goes_from_one_server_to_a_person_on_another() {
    let net = Net::pair();
    let share = net.offer("andi@tilee.app", "budget", "mira@mira.example");
    assert_eq!((share.state, share.server.as_str(), share.handle.as_str()), (State::Offered, "mira.example", "mira"));

    // An offer waits, and nothing of the tile is there before it is taken.
    let offer = &net.received()[0];
    assert_eq!((offer.state, offer.owner.handle.as_str(), offer.owner.name.as_str(), offer.titles.title.as_str()), (State::Offered, "andi", "ANDI", "Budget"));
    assert!(matches!(&net.hub("mira.example", |hub| hub.news.pop()), Some(News::Offered { share }) if share.server.as_str() == "tilee.app"));
    assert_eq!((net.looks(), net.said("read")), (None, 0));

    net.accept("mira@mira.example", &share, "tilee.app").unwrap();
    assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":5}"#));
    assert!(net.on_disk("mira.example").contains("<p>1"));
    let given = &net.given()[0];
    assert_eq!((given.state, given.name.as_deref(), given.on_its_way), (State::Accepted, Some("MIRA"), false));

    // It is Mira's alone: not of somebody else on her server.
    let tom = id("mira.example", "tom");
    assert!(net.servers("mira.example", |servers| servers.look(&tom, &name("tilee.app"), "andi", "budget")).unwrap().is_none());
    assert!(net.servers("mira.example", |servers| servers.page(&tom, &name("tilee.app"), &share.share)).unwrap().is_none());
}

#[test]
fn what_changes_arrives_and_only_that() {
    let net = Net::pair();
    net.shared();
    net.tile("tilee.app", "andi", "budget", "<p>1</p>", Some(r#"{"left":4}"#));
    net.settle();
    // Told once, and nothing is sent again before Mira's server has read.
    net.tile("tilee.app", "andi", "budget", "<p>1</p>", Some(r#"{"left":3}"#));
    net.settle();
    assert_eq!((net.said("changed"), net.said("read")), (1, 1));
    assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":5}"#));
    assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":3}"#));
    assert_eq!(net.said("read"), 2);
    let last = net.carried.borrow().last().unwrap().1.body.clone();
    assert!(last.contains("left") && !last.contains("<p>"), "{last}");

    net.tile("tilee.app", "andi", "budget", "<p>2</p>", None);
    net.settle();
    net.looks();
    assert_eq!((net.looks(), net.said("changed")), (seen("<p>2</p>", "null"), 2));
    // A look asks again after a minute even when nobody said that something changed.
    net.later(MINUTE);
    net.looks();
    assert_eq!(net.said("read"), 4);
}

/// A page of a board looks at a tile more than once.
#[test]
fn a_tile_is_asked_for_once_while_several_look() {
    let net = Net::pair();
    net.shared();
    let look = || net.servers("mira.example", |servers| servers.look(&id("mira.example", "mira"), &name("tilee.app"), "andi", "budget")).unwrap().unwrap();
    let asks = || net.servers("mira.example", |servers| servers.due()).unwrap().sendings.pop();
    let hears = |asked: &Sending, answer: Option<Answer>| net.servers("mira.example", |servers| servers.sent(&asked.id, answer.as_ref())).unwrap();
    net.later(MINUTE);
    look();
    let asked = asks().unwrap();
    look();
    hears(&asked, net.carry(&asked));
    look();
    assert!(asks().is_none());

    // What changes before the answer is here is asked for as well.
    net.later(MINUTE);
    look();
    let asked = asks().unwrap();
    let answer = net.carry(&asked);
    net.tile("tilee.app", "andi", "budget", "<p>1</p>", Some("1"));
    net.settle();
    look();
    hears(&asked, answer);
    net.settle();
    assert_eq!(net.looks(), seen("<p>1</p>", "1"));
}

#[test]
fn a_change_while_the_word_of_another_is_on_its_way_is_not_lost() {
    let net = Net::pair();
    net.shared();
    net.tile("tilee.app", "andi", "budget", "<p>1</p>", Some("1"));
    let due = net.servers("tilee.app", |servers| servers.due()).unwrap().sendings.pop().unwrap();
    let answer = net.carry(&due);
    net.looks();
    assert_eq!(net.looks(), seen("<p>1</p>", "1"));
    net.tile("tilee.app", "andi", "budget", "<p>1</p>", Some("2"));
    net.servers("tilee.app", |servers| servers.sent(&due.id, answer.as_ref())).unwrap();
    net.settle();
    net.looks();
    assert_eq!(net.looks(), seen("<p>1</p>", "2"));
}

#[test]
fn a_share_that_is_taken_back_is_gone_at_once_and_its_copy_with_it() {
    let net = Net::pair();
    let share = net.shared();
    let andi = id("tilee.app", "andi");
    net.down.borrow_mut().insert("mira.example".into());
    let stopped = net.servers("tilee.app", |servers| servers.stop(&andi, &share.share)).unwrap();
    assert_eq!((stopped.state, stopped.on_its_way), (State::Ended, true));
    net.settle();
    net.down.borrow_mut().clear();
    // Mira's server was not told, and gets nothing when it asks.
    net.later(MINUTE);
    net.looks();
    assert_eq!(net.looks(), None);
    let ended = &net.received()[0];
    assert_eq!((ended.state, ended.why.map(|why| serde_json::to_string(&why).unwrap()).as_deref()), (State::Ended, Some(r#""stopped""#)));
    assert!(!net.on_disk("mira.example").contains("<p>1"));
    net.later(10 * MINUTE);
    net.settle();
    assert_eq!((net.said("end"), net.given()[0].on_its_way), (1, false));
    // Stopping again is nothing, and nobody else can.
    net.servers("tilee.app", |servers| servers.stop(&andi, &share.share)).unwrap();
    assert_eq!(no(net.servers("tilee.app", |servers| servers.stop("1", &share.share))), Err(No::Gone));
    net.settle();
    assert_eq!(net.said("end"), 1);
}

#[test]
fn the_other_person_can_decline_and_leave_and_both_sides_keep_a_record() {
    let net = Net::pair();
    let mira = id("mira.example", "mira");
    let share = net.offer("andi@tilee.app", "budget", "mira@mira.example");
    net.servers("mira.example", |servers| servers.leave(&mira, &name("tilee.app"), &share.share)).unwrap();
    net.settle();
    assert_eq!(net.accept("mira@mira.example", &share, "tilee.app"), Err(No::Gone));
    let share = net.shared();
    net.servers("mira.example", |servers| servers.leave(&mira, &name("tilee.app"), &share.share)).unwrap();
    net.settle();
    assert_eq!(net.looks(), None);
    let record = |all: Vec<(State, Option<tilee_servers::Reason>)>| all.into_iter().map(|(state, why)| (state, serde_json::to_value(why).unwrap())).collect::<Vec<_>>();
    let mut given = record(net.given().into_iter().map(|given| (given.state, given.why)).collect());
    let mut received = record(net.received().into_iter().map(|received| (received.state, received.why)).collect());
    for all in [&mut given, &mut received] {
        all.sort_by_key(|(_, why)| why.to_string());
        assert_eq!(*all, [(State::Ended, "declined".into()), (State::Ended, "left".into())]);
    }
    // After a year nobody knows any more.
    net.later(366 * DAY);
    net.servers("tilee.app", |servers| servers.sweep()).unwrap();
    net.servers("mira.example", |servers| servers.sweep()).unwrap();
    assert!(net.given().is_empty() && net.received().is_empty());
}

#[test]
fn a_code_confirms_once_what_was_shown_and_in_its_session() {
    let net = Net::pair();
    let andi = id("tilee.app", "andi");
    let confirm =
        |session: &str, owner: &str, proposal: &Proposal, title: &str| no(net.servers("tilee.app", |servers| servers.confirm(session, owner, &proposal.code, &titles(title))));
    let propose = || net.propose("andi@tilee.app", "budget", "mira@mira.example").unwrap();

    let proposal = propose();
    assert_eq!(confirm("s2", &andi, &proposal, "Budget"), Err(No::Code));
    assert_eq!(confirm("s1", "1", &proposal, "Budget"), Err(No::Code));
    assert_eq!(confirm("s1", &andi, &proposal, "Salaries"), Err(No::Different));
    // It is used up by that, too.
    assert_eq!(confirm("s1", &andi, &proposal, "Budget"), Err(No::Code));
    let proposal = propose();
    net.later(5 * MINUTE);
    assert_eq!(confirm("s1", &andi, &proposal, "Budget"), Err(No::Code));
    let (one, two) = (propose(), propose());
    confirm("s1", &andi, &one, "Budget").unwrap();
    assert_eq!(confirm("s1", &andi, &one, "Budget"), Err(No::Code));
    assert_eq!(confirm("s1", &andi, &two, "Budget"), Err(No::Already));
    assert_eq!(net.propose("andi@tilee.app", "budget", "mira@mira.example"), Err(No::Already));
    assert_eq!(net.given().len(), 1);
}

#[test]
fn an_offer_to_nobody_looks_like_any_other() {
    let net = Net::pair();
    let nobody = net.offer("andi@tilee.app", "budget", "nobody@mira.example");
    let somebody = net.offer("andi@tilee.app", "budget", "mira@mira.example");
    let answers: Vec<(u16, String)> = net.carried.borrow().iter().map(|(_, answer)| (answer.status, answer.body.clone())).collect();
    assert_eq!(answers, [(200, "{}".into()), (200, "{}".into())]);
    assert!([nobody, somebody].iter().all(|share| net.given().iter().any(|given| given.share == share.share && given.state == State::Offered && !given.on_its_way)));
    // Nobody answered for two weeks.
    net.later(14 * DAY + MINUTE);
    let news = net.servers("tilee.app", |servers| servers.sweep()).unwrap();
    assert_eq!((news.len(), net.given().iter().filter(|given| given.state == State::Ended).count()), (2, 2));
}

#[test]
fn only_so_many_offers_wait_for_one_person() {
    let net = Net::pair();
    for n in 0..5 {
        net.offer("andi@tilee.app", &format!("tile-{n}"), "mira@mira.example");
    }
    assert_eq!((net.received().len(), net.given().len()), (3, 5));
}

#[test]
fn a_server_that_was_not_offered_a_tile_gets_nothing_of_it() {
    let mut net = Net::pair();
    net.add("thief.example", &["mira"], None);
    let share = net.shared();
    // The thief knows the share, and what Mira's server calls her.
    let id = share.share;
    let accepted = net.carried.borrow().iter().map(|(message, _)| serde_json::from_str::<serde_json::Value>(&message.body).unwrap()).find(|say| say["say"] == "accept");
    let person = accepted.unwrap()["person"].to_string();
    for (say, status) in [
        (format!(r#"{{"say":"accept","share":"{id}","person":{person}}}"#), 404),
        (format!(r#"{{"say":"read","share":"{id}","have":{{}}}}"#), 404),
        (format!(r#"{{"say":"changed","share":"{id}"}}"#), 404),
        (format!(r#"{{"say":"end","share":"{id}","why":"left"}}"#), 200),
    ] {
        for to in ["tilee.app", "mira.example"] {
            assert_eq!(net.says("thief.example", to, &say).0, status, "{say}");
        }
    }
    assert_eq!((net.given()[0].state, net.received()[0].state), (State::Accepted, State::Accepted));
    assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":5}"#));
}

#[test]
fn an_offer_is_taken_by_the_one_it_was_for() {
    let net = Net::pair();
    let share = net.offer("andi@tilee.app", "budget", "mira@mira.example").share;
    let accept = |handle: &str, id: &str| {
        net.says("mira.example", "tilee.app", &format!(r#"{{"say":"accept","share":"{share}","person":{{"id":"{id}","handle":"{handle}","name":"M"}}}}"#)).0
    };
    let read = || net.says("mira.example", "tilee.app", &format!(r#"{{"say":"read","share":"{share}","have":{{}}}}"#)).0;
    assert_eq!((accept("tom", "2"), read()), (404, 404));
    assert_eq!((accept("mira", "3"), read()), (200, 200));
    // Said again it is the same, and for somebody else who has the handle by now it is not.
    assert_eq!((accept("mira", "3"), accept("mira", "4")), (200, 404));
}

#[test]
fn an_account_has_one_lasting_id_for_other_servers_and_its_number_stays_at_home() {
    let mut net = Net::pair();
    net.add("home.example", &["eva"], None);
    net.shared();
    net.looks();
    // Neither a restart nor a new key of the server gives anybody another one.
    net.servers("tilee.app", Servers::renew_key).unwrap();
    net.restart("tilee.app");
    net.offer("andi@tilee.app", "plans", "eva@home.example");
    let owner = |server: &str, handle: &str| net.servers(server, |servers| servers.received(&id(server, handle))).unwrap().remove(0).owner.id;
    let andi = owner("mira.example", "mira");
    assert_eq!((andi.len(), &andi), (22, &owner("home.example", "eva")));
    for (message, answer) in net.carried.borrow().iter() {
        for number in [id("tilee.app", "andi"), id("mira.example", "mira"), id("home.example", "eva")] {
            assert!(!message.body.contains(&number) && !answer.body.contains(&number), "{} {}", message.body, answer.body);
        }
    }
}

#[test]
fn a_message_counts_once_and_only_where_it_was_meant_for() {
    let mut net = Net::pair();
    net.add("other.example", &["mira"], None);
    let share = net.shared().share;
    let read = net.signs("mira.example", "tilee.app", &format!(r#"{{"say":"read","share":"{share}","have":{{}}}}"#));
    let status = |to: &str, message: &Signed| net.hand_over(to, &message.headers, &message.body).status;
    assert_eq!((status("tilee.app", &read), status("tilee.app", &read), status("other.example", &read)), (200, 401, 401));
    // Not after a restart, which forgets what was seen, and not later.
    let read = net.signs("mira.example", "tilee.app", &read.body);
    net.later(SECOND);
    net.restart("tilee.app");
    assert_eq!(status("tilee.app", &read), 401);
    let read = net.signs("mira.example", "tilee.app", &read.body);
    net.later(5 * MINUTE + SECOND);
    assert_eq!(status("tilee.app", &read), 401);
    net.later(-11 * MINUTE);
    assert_eq!(status("tilee.app", &read), 401);
    // Nor with another body, or without a signature.
    net.later(20 * MINUTE);
    let read = net.signs("mira.example", "tilee.app", &read.body);
    assert_eq!(status("tilee.app", &Signed { headers: read.headers.clone(), body: read.body.replace("{}", "{ }") }), 401);
    assert_eq!(status("tilee.app", &Signed { headers: Headers::default(), body: read.body.clone() }), 401);
    assert_eq!(status("tilee.app", &read), 200);
}

#[test]
fn a_new_key_that_the_old_one_vouches_for_is_taken_over() {
    let net = Net::pair();
    net.shared();
    for server in ["mira.example", "tilee.app"] {
        net.servers(server, |servers| servers.renew_key()).unwrap();
        net.tile("tilee.app", "andi", "budget", "<p>1</p>", Some(&format!(r#""{server}""#)));
        net.settle();
        // Whoever has the old key first finds that the answer is not signed with it.
        net.later(10 * MINUTE);
        net.settle();
        net.looks();
        net.later(10 * MINUTE);
        net.looks();
        net.later(10 * MINUTE);
        assert_eq!(net.looks(), seen("<p>1</p>", &format!(r#""{server}""#)));
    }
    assert!(net.servers("tilee.app", |servers| servers.known()).unwrap().iter().all(|known| known.doubted.is_none()));
}

#[test]
fn a_stranger_who_has_the_name_now_gets_nothing_until_an_administrator_says_so() {
    let mut net = Net::pair();
    net.shared();
    // The domain ran out, and somebody else runs a Tilee there, with a Mira.
    net.add("mira.example", &["mira"], None);
    net.tile("tilee.app", "andi", "budget", "<p>1</p>", Some(r#""secret""#));
    net.settle();
    let share = net.given()[0].share;
    let read = format!(r#"{{"say":"read","share":"{share}","have":{{}}}}"#);
    assert_eq!(net.says("mira.example", "tilee.app", &read).0, 401);
    net.later(2 * DAY);
    net.settle();
    assert_eq!(net.says("mira.example", "tilee.app", &read).0, 401);
    assert_eq!(net.propose("andi@tilee.app", "plans", "mira@mira.example"), Err(No::Server(Trouble::Doubted)));
    let known = net.servers("tilee.app", |servers| servers.known()).unwrap().pop().unwrap();
    assert!(known.doubted.is_some() && known.doubted != known.key);
    assert!(net.carried.borrow().iter().all(|(message, answer)| !message.body.contains("secret") && !answer.body.contains("secret")));

    // It was Mira after all, who set her server up anew and has no old key.
    assert!(net.servers("tilee.app", |servers| servers.trust(&name("mira.example"))).unwrap());
    net.later(MINUTE);
    assert_eq!(net.says("mira.example", "tilee.app", &read).0, 200);
    assert!(!net.servers("tilee.app", |servers| servers.trust(&name("mira.example"))).unwrap());
}

#[test]
fn a_stranger_who_has_the_name_now_is_noticed_before_anything_is_said_to_them() {
    // Whoever shares sees who answers at that name now, however well the server was known until then.
    let mut net = Net::pair();
    net.shared();
    net.add("mira.example", &["mira"], None);
    assert_eq!(net.propose("andi@tilee.app", "plans", "mira@mira.example"), Err(No::Server(Trouble::Doubted)));

    // An offer that found nobody there does not go to the next one who has the name.
    let mut net = Net::pair();
    net.meet("tilee.app", "mira.example");
    net.down.borrow_mut().insert("mira.example".into());
    net.later(MINUTE);
    net.offer("andi@tilee.app", "budget", "mira@mira.example");
    net.add("mira.example", &["mira"], None);
    net.down.borrow_mut().clear();
    net.later(10 * MINUTE);
    net.settle();
    assert_eq!((net.said("offer"), net.received().len(), net.given()[0].on_its_way), (0, 0, true));
}

#[test]
fn what_answers_without_the_servers_key_ends_nothing() {
    let net = Net::pair();
    net.shared();
    for (status, body) in [(404, r#"{"refused":"gone"}"#), (200, "{}"), (502, "<h1>Bad gateway</h1>"), (403, r#"{"refused":"not_welcome"}"#)] {
        net.instead.borrow_mut().insert("tilee.app".into(), Answer { status, headers: Headers::default(), body: body.into() });
        net.later(20 * MINUTE);
        assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":5}"#));
    }
    net.instead.borrow_mut().clear();
    net.tile("tilee.app", "andi", "budget", "<p>2</p>", Some("2"));
    net.later(20 * MINUTE);
    net.looks();
    assert_eq!(net.looks(), seen("<p>2</p>", "2"));
}

#[test]
fn a_server_that_is_off_hears_it_later() {
    let net = Net::pair();
    net.meet("tilee.app", "mira.example");
    net.down.borrow_mut().insert("mira.example".into());
    let share = net.offer("andi@tilee.app", "budget", "mira@mira.example");
    assert!(net.given()[0].on_its_way);
    let due = net.servers("tilee.app", |servers| servers.due()).unwrap();
    assert_eq!((due.sendings.len(), due.wait), (0, Some(10 * SECOND)));
    // Still known after a restart.
    net.restart("tilee.app");
    net.down.borrow_mut().clear();
    net.settle();
    assert!(!net.given()[0].on_its_way);
    assert!(matches!(&net.hub("tilee.app", |hub| hub.news.pop()), Some(News::Heard { share }) if !share.on_its_way));
    net.accept("mira@mira.example", &share, "tilee.app").unwrap();

    // The owner's server is off: the copy is shown for a week, and no longer.
    net.down.borrow_mut().insert("tilee.app".into());
    net.later(6 * DAY);
    assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":5}"#));
    net.later(DAY);
    assert_eq!(net.looks(), None);
    assert_eq!(net.received()[0].state, State::Accepted);
    // Somebody who looks does not wait for hours until it is tried again.
    net.down.borrow_mut().clear();
    net.later(MINUTE);
    net.looks();
    net.looks();
    assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":5}"#));
}

#[test]
fn an_owner_who_may_not_share_now_is_not_shown() {
    let net = Net::pair();
    net.shared();
    let pause = |paused: bool| net.hub("tilee.app", |hub| hub.tiles.values_mut().for_each(|tile| tile.paused = paused));
    pause(true);
    net.later(MINUTE);
    net.looks();
    assert_eq!((net.looks(), net.received()[0].state), (None, State::Accepted));
    pause(false);
    net.looks();
    assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":5}"#));
}

#[test]
fn a_tile_that_is_gone_ends_its_shares() {
    let net = Net::pair();
    net.shared();
    let key = (id("tilee.app", "andi"), "budget".to_owned());
    net.hub("tilee.app", |hub| hub.tiles.remove(&key));
    // Also when the hub never said so, and only when it does.
    net.later(MINUTE);
    net.looks();
    assert_eq!((net.received()[0].state, net.given()[0].state), (State::Ended, State::Ended));
    net.tile("tilee.app", "andi", "budget", "<p>1</p>", None);
    net.shared();
    assert_eq!(net.servers("tilee.app", |servers| servers.tile_gone(&key.0, &key.1)).unwrap().len(), 1);
    net.settle();
    assert!(net.received().iter().all(|received| received.state == State::Ended));
}

#[test]
fn a_server_that_was_changed_or_shut_out_takes_no_part() {
    let mut net = Net::pair();
    net.add("changed.example", &["eva"], Some(serde_json::from_str(r#""changed""#).unwrap()));
    assert_eq!(net.propose("andi@tilee.app", "budget", "eva@changed.example"), Err(No::Server(Trouble::Changed)));
    assert_eq!(net.propose("andi@tilee.app", "budget", "eva@nowhere.example"), Err(No::Server(Trouble::Unknown)));
    let (status, body) = net.says("changed.example", "tilee.app", r#"{"say":"changed","share":"AAAAAAAAAAAAAAAAAAAAAA"}"#);
    assert_eq!((status, body.as_str()), (403, r#"{"refused":"not_welcome"}"#));
    // Its own people hear the reason there, before anybody is asked.
    let cards = net.cards.get();
    assert_eq!(net.propose("eva@changed.example", "budget", "andi@tilee.app"), Err(No::OwnBuild));
    assert_eq!(net.cards.get(), cards);

    net.shared();
    net.servers("tilee.app", |servers| servers.block(&name("mira.example"))).unwrap();
    net.settle();
    // Mira's server is told that it is over, and nothing of it is heard any more.
    assert_eq!((net.received()[0].state, net.given()[0].state, net.given()[0].on_its_way), (State::Ended, State::Ended, false));
    assert_eq!(net.says("mira.example", "tilee.app", r#"{"say":"changed","share":"AAAAAAAAAAAAAAAAAAAAAA"}"#).0, 403);
    assert_eq!(net.propose("andi@tilee.app", "budget", "mira@mira.example"), Err(No::Server(Trouble::Blocked)));
    assert!(net.servers("tilee.app", |servers| servers.unblock(&name("mira.example"))).unwrap());
    net.shared();
}

#[test]
fn an_offer_to_a_server_that_shut_this_one_out_ends() {
    let net = Net::pair();
    net.servers("mira.example", |servers| servers.block(&name("tilee.app"))).unwrap();
    net.offer("andi@tilee.app", "budget", "mira@mira.example");
    assert_eq!(serde_json::to_value(net.given()[0].why).unwrap(), "refused");
}

#[test]
fn an_account_that_goes_takes_its_shares_along() {
    let net = Net::pair();
    net.shared();
    let (andi, mira) = (id("tilee.app", "andi"), id("mira.example", "mira"));
    net.servers("tilee.app", |servers| servers.forget_account(&andi)).unwrap();
    assert!(net.given().is_empty());
    net.settle();
    assert_eq!((net.received()[0].state, net.looks()), (State::Ended, None));
    assert!(!net.on_disk("tilee.app").contains(&andi));

    net.shared();
    net.servers("mira.example", |servers| servers.forget_account(&mira)).unwrap();
    net.settle();
    assert!(net.received().is_empty() && !net.on_disk("mira.example").contains(&mira));
    assert_eq!(serde_json::to_value(net.given()[0].why).unwrap(), "left");
}

#[test]
fn a_server_that_talks_too_much_is_told_to_slow_down() {
    let net = Net::pair();
    let share = net.shared().share;
    let read = format!(r#"{{"say":"read","share":"{share}","have":{{}}}}"#);
    let answers: Vec<u16> = (0..200).map(|_| net.says("mira.example", "tilee.app", &read).0).collect();
    let taken = answers.iter().filter(|status| **status == 200).count();
    assert!((115..=120).contains(&taken) && answers.last() == Some(&429), "{taken}");
    // A minute later it is heard again, and nothing was lost.
    net.later(MINUTE);
    net.looks();
    assert_eq!(net.looks(), seen("<p>1</p>", r#"{"left":5}"#));
}

#[test]
fn an_official_build_is_known_by_the_list() {
    let mut net = Net::pair();
    net.add("home.example", &["eva"], Some(Build::Release { release: "v0.6.0".into(), image: "sha256:ab".into() }));
    let standing = || serde_json::to_value(net.propose("andi@tilee.app", "budget", "eva@home.example").unwrap().standing).unwrap();
    assert_eq!(standing(), "unproven");
    let list =
        r#"{"version":1,"releases":[{"release":"v0.6.0","published":"2026-12-20T00:00:00Z","images":{"hub":{"digest":"sha256:aa","platforms":{"linux/amd64":"sha256:ab"}}}}]}"#;
    net.servers("tilee.app", |servers| servers.set_releases(list)).unwrap();
    assert_eq!(standing(), "official");
    // The list is kept, and one that is none does not take its place.
    assert!(net.servers("tilee.app", |servers| servers.set_releases("<html>")).is_err());
    net.restart("tilee.app");
    assert_eq!(standing(), "official");
}

#[test]
fn a_card_is_asked_for_once_a_day_and_when_somebody_shares() {
    let net = Net::pair();
    net.shared();
    let cards = net.cards.get();
    for _ in 0..20 {
        net.later(MINUTE);
        net.looks();
    }
    assert_eq!((cards, net.cards.get()), (2, 2));
    net.later(DAY);
    net.looks();
    assert_eq!(net.cards.get(), 4);
    net.propose("andi@tilee.app", "plans", "mira@mira.example").unwrap();
    assert_eq!(net.cards.get(), 5);
}
