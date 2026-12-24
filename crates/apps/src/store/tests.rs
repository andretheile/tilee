use std::sync::mpsc;

use rusqlite::types::FromSql;
use tempfile::TempDir;
use tilee_storage::{Clock, Directory, RetiredKey, Settings};

use super::*;

const NOW: i64 = 1_798_099_200_000;
const SECOND: i64 = 1000;
const HOUR: i64 = 3600 * SECOND;
const A_DAY: i64 = 24 * HOUR;
const BACK: &str = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER: &str = "a-verifier-of-an-app-that-is-long-enough-to-be-one";

/// A server with the people `ann` and `bob`, and what time it is there.
struct Server {
    directory: Directory,
    now: i64,
    _data: TempDir,
}

/// An app that somebody let in, with the tokens that it has.
struct LetIn {
    app: App,
    grant: String,
    tokens: Tokens,
}

impl Server {
    fn new() -> Self {
        let data = tempfile::tempdir().unwrap();
        let settings = Settings { pages: true, retired: RetiredKey::of(b"the server's secret") };
        let server = Self { directory: Directory::open(data.path(), settings, Clock::new()).unwrap(), now: NOW, _data: data };
        for person in ["ann", "bob"] {
            server.does(&format!("INSERT INTO users (id, handle, name, password, created_at) VALUES ('{person}', '{person}', '{person}', '', '')"));
        }
        server
    }

    fn with<T: Send + 'static>(&self, work: impl FnOnce(&Store<'_>) -> Answer<T> + Send + 'static) -> T {
        let (done, answer) = mpsc::channel();
        self.directory.with(Time(self.now), move |everyone| Ok(everyone.change(|| Ok(work(&Store::of(everyone)))).unwrap()), move |answer| done.send(answer).unwrap());
        answer.recv().unwrap().unwrap().unwrap()
    }

    fn does(&self, sql: &str) {
        let sql = sql.to_owned();
        self.with(move |store| Ok(store.db.execute_batch(&sql)?));
    }

    fn finds<T: FromSql + Send + 'static>(&self, sql: &str) -> T {
        let sql = sql.to_owned();
        self.with(move |store| Ok(store.db.query_one(&sql, [], |row| row.get(0))?))
    }

    fn count(&self, of: &str) -> i64 {
        self.finds(&format!("SELECT COUNT(*) FROM {of}"))
    }

    fn registers(&self, name: &str, returns: &[&str], proof: Proof) -> Option<(App, Option<String>)> {
        let returns = returns.iter().map(|&address| address.to_owned()).collect();
        let registration = Registration { name: name.to_owned(), returns, proof, grant_types: Vec::new() };
        self.with(move |store| store.register(&registration))
    }

    /// An app without a secret.
    fn app(&self, name: &str) -> App {
        self.registers(name, &[BACK], Proof::None).unwrap().0
    }

    fn knows(&self, id: &str) -> bool {
        let id = id.to_owned();
        self.with(move |store| Ok(store.app(&id)?.is_some()))
    }

    fn code(&self, person: &str, app: &App, scope: &str) -> String {
        let yes = Yes {
            account: person.to_owned(),
            app: app.clone(),
            returns_to: BACK.to_owned(),
            host: "claude.ai".to_owned(),
            challenge: URL_SAFE_NO_PAD.encode(digest(&SHA256, VERIFIER.as_bytes())),
            scope: scope.to_owned(),
        };
        self.with(move |store| store.code_for(&yes))
    }

    fn redeems(&self, app: &App, code: &str) -> Result<Tokens, NoTokens> {
        self.redeems_with(app, code, |_| ())
    }

    fn redeems_with(&self, app: &App, code: &str, otherwise: impl FnOnce(&mut Redeems)) -> Result<Tokens, NoTokens> {
        let mut redeems = Redeems { code: code.to_owned(), app: app.id.clone(), returned_to: Some(BACK.to_owned()), verifier: VERIFIER.to_owned() };
        otherwise(&mut redeems);
        self.with(move |store| store.redeem(&redeems))
    }

    fn refreshes(&self, app: &App, token: &str) -> Result<Tokens, NoTokens> {
        let (app, token) = (app.id.clone(), token.to_owned());
        self.with(move |store| store.refresh(&token, &app))
    }

    fn access(&self, token: &str) -> Option<Access> {
        let token = token.to_owned();
        self.with(move |store| store.access(&token))
    }

    fn grants(&self, person: &str) -> Vec<Grant> {
        let person = person.to_owned();
        self.with(move |store| store.grants(&person))
    }

    fn lets_in(&self, person: &str, app: App) -> LetIn {
        let code = self.code(person, &app, "board:read");
        let tokens = self.redeems(&app, &code).unwrap();
        LetIn { grant: self.access(&tokens.access).unwrap().grant, app, tokens }
    }

    fn revokes(&self, token: &str, app: Option<&App>) {
        let (token, app) = (token.to_owned(), app.map(|app| app.id.clone()));
        self.with(move |store| store.revoke(&token, app.as_deref()));
    }

    fn forgets(&self) {
        self.with(|store| store.forget_what_ran_out());
    }
}

fn is_secret(text: &str, prefix: &str) -> bool {
    text.strip_prefix(prefix).is_some_and(|rest| rest.len() == 43)
}

#[test]
fn the_same_app_without_a_secret_is_the_same_one_again() {
    let mut server = Server::new();
    let (app, secret) = server.registers("Claude", &["https://claude.ai/b", "https://claude.ai/a"], Proof::None).unwrap();
    server.now += HOUR;
    let (again, _) = server.registers("Claude", &["https://claude.ai/a", "https://claude.ai/b"], Proof::None).unwrap();
    assert_eq!((app.id.len(), secret, &again), (25, None, &app));
    assert_ne!(server.registers("Claude 2", &["https://claude.ai/a", "https://claude.ai/b"], Proof::None).unwrap().0.id, app.id);
    assert_eq!(server.count("oauth_clients"), 2);
    // As the hub that came before made it, so that an app keeps its id.
    assert_eq!(server.app("Claude").id, "mc_nO28QNWl2gNm3bdoB9-mgr");
}

#[test]
fn an_app_with_a_secret_is_a_new_one_each_time() {
    let server = Server::new();
    let register = || server.registers("Gemini", &[BACK], Proof::ClientSecretPost).map(|(app, secret)| (app, secret.unwrap())).unwrap();
    let ((one, its), (other, others)) = (register(), register());
    assert!(one.id != other.id && is_secret(&its, "bmk_"));
    let public = server.app("Claude");
    let fits = |app: &str, secret: &str| {
        let (app, secret) = (app.to_owned(), secret.to_owned());
        server.with(move |store| store.is_secret_of(&app, &secret))
    };
    assert!(fits(&one.id, &its));
    assert!(!fits(&one.id, &others) && !fits(&one.id, "") && !fits("mc_unknown", &its) && !fits(&public.id, ""));
    assert_eq!(server.finds::<String>(&format!("SELECT secret_hash FROM oauth_clients WHERE id = '{}'", one.id)), hash(&its));
}

#[test]
fn a_document_is_kept_with_when_it_was_read() {
    let mut server = Server::new();
    let id = "https://claude.ai/oauth/client-metadata";
    let mut keep = |name: &str| {
        server.now += HOUR;
        let document = Document { name: name.to_owned(), returns: vec![BACK.to_owned()] };
        let kept = server.with(move |store| store.keep_document(id, document));
        assert_eq!(server.with(move |store| store.app(id)), Some(kept.clone()));
        (kept.name, kept.read_at)
    };
    assert_eq!((keep("Claude"), keep("Claude AI")), (("Claude".into(), Some(Time(NOW + HOUR))), ("Claude AI".into(), Some(Time(NOW + 2 * HOUR)))));
    assert_eq!(server.count("oauth_clients"), 1);
}

#[test]
fn a_new_app_takes_the_place_of_one_that_nobody_lets_in() {
    let server = Server::new();
    let fill = "WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 997)
      INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, created_at, last_used_at) SELECT 'mc_' || i, 'registered', '', '[]', 'none', 0, i FROM n";
    server.does(fill);
    let let_in = server.lets_in("ann", server.app("Claude"));
    server.app("Another");
    assert_eq!(server.count("oauth_clients"), 1000);
    server.app("One more");
    assert!(!server.knows("mc_0") && server.knows("mc_1") && server.knows(&let_in.app.id));

    // All that are kept wait for a person's app to come with its code.
    server.does(&format!(
        "INSERT INTO oauth_codes (hash, user_id, client_id, client_name, redirect_uri, redirect_host, challenge, scope, rotates, expires_at)
         SELECT id, 'bob', id, '', '', '', '', '', 1, {} FROM oauth_clients",
        NOW + SECOND
    ));
    assert!(server.registers("Too many", &[BACK], Proof::None).is_none() && server.registers("Too many", &[BACK], Proof::ClientSecretBasic).is_none());
    assert_eq!(server.app("One more").name, "One more");
}

#[test]
fn a_code_gives_its_app_tokens_once() {
    let server = Server::new();
    let (app, other) = (server.app("Claude"), server.app("Other"));
    let code = server.code("ann", &app, "board:read board:write offline_access");
    assert!(is_secret(&code, "bmc_"));
    let wrong: [fn(&mut Redeems); 4] = [
        |redeems| redeems.returned_to = Some("https://claude.ai/other".into()),
        |redeems| redeems.verifier = VERIFIER.replace("an-app", "a-thief"),
        |redeems| redeems.verifier = "short".into(),
        |redeems| redeems.code = "bmc_unknown".into(),
    ];
    for wrong in wrong {
        assert_eq!(server.redeems_with(&app, &code, wrong), Err(NoTokens::Invalid));
    }
    assert_eq!(server.redeems(&other, &code), Err(NoTokens::Invalid));

    let tokens = server.redeems_with(&app, &code, |redeems| redeems.returned_to = None).unwrap();
    assert!(is_secret(&tokens.access, "bma_") && is_secret(&tokens.refresh, "bmr_") && tokens.scope == "board:read board:write offline_access");
    let access = server.access(&tokens.access).unwrap();
    assert_eq!((access.account.as_str(), access.app_name.as_str(), access.rights), ("ann", "Claude", vec!["board:read", "board:write"]));
    let grant = Grant { id: access.grant.clone(), app_name: "Claude".into(), host: "claude.ai".into(), rights: vec!["board:read", "board:write"], given: Time(NOW), used: None };
    assert_eq!(server.grants("ann"), [grant]);

    assert_eq!(server.redeems(&app, &code), Err(NoTokens::UsedAgain { grant: access.grant }));
    assert!(server.access(&tokens.access).is_none() && server.grants("ann").is_empty() && server.count("oauth_tokens") == 0);
}

#[test]
fn a_code_holds_for_two_minutes_and_only_while_the_account_does() {
    let mut server = Server::new();
    let app = server.app("Claude");
    let code = server.code("ann", &app, "board:read");
    server.does("UPDATE users SET suspended_at = '2026' WHERE id = 'ann'");
    assert_eq!(server.redeems(&app, &code), Err(NoTokens::Invalid));
    server.does("UPDATE users SET suspended_at = NULL");
    server.now += 120 * SECOND;
    assert_eq!(server.redeems(&app, &code), Err(NoTokens::Invalid));
    server.forgets();
    assert_eq!(server.count("oauth_codes"), 0);
}

#[test]
fn a_person_lets_in_ten_apps_and_each_of_them_once() {
    let server = Server::new();
    let first = server.lets_in("ann", server.app("App 0"));
    let late = server.app("Late");
    let code = server.code("ann", &late, "board:read");
    for app in 1..10 {
        server.lets_in("ann", server.app(&format!("App {app}")));
    }
    let has_room = |person: &'static str, app: &App| {
        let app = app.id.clone();
        server.with(move |store| store.has_room(person, &app))
    };
    assert!(!has_room("ann", &late) && has_room("ann", &first.app) && has_room("bob", &late));
    assert_eq!(server.redeems(&late, &code), Err(NoTokens::Invalid));

    let bobs = server.lets_in("bob", first.app.clone());
    let again = server.lets_in("ann", first.app.clone());
    assert_eq!(server.grants("ann").len(), 10);
    assert!(server.access(&first.tokens.access).is_none() && server.refreshes(&first.app, &first.tokens.refresh).is_err());
    assert!(server.access(&again.tokens.access).is_some() && server.access(&bobs.tokens.access).is_some());
}

#[test]
fn a_token_opens_the_board_for_an_hour_while_the_account_is_served() {
    let mut server = Server::new();
    let ann = server.lets_in("ann", server.app("Claude"));
    let opens = |server: &Server, token: &str| {
        let access = server.access(token);
        let kept = hash(token);
        assert_eq!(server.with(move |store| store.holds(&kept)), access.is_some());
        access.is_some()
    };
    assert!(opens(&server, &ann.tokens.access) && !opens(&server, &ann.tokens.refresh) && !opens(&server, "bma_unknown"));

    server.does("UPDATE users SET suspended_at = '2026' WHERE id = 'ann'");
    assert!(!opens(&server, &ann.tokens.access));
    let meanwhile = server.refreshes(&ann.app, &ann.tokens.refresh).unwrap();
    assert!(!opens(&server, &meanwhile.access));
    server.does("UPDATE users SET suspended_at = NULL");
    assert!(opens(&server, &ann.tokens.access) && opens(&server, &meanwhile.access));

    server.now += HOUR - 1;
    assert!(opens(&server, &ann.tokens.access));
    server.now += 1;
    assert!(!opens(&server, &ann.tokens.access));
}

#[test]
fn when_an_app_came_last_is_noted_once_a_minute() {
    let mut server = Server::new();
    let ann = server.lets_in("ann", server.app("Claude"));
    let mut is_noted = |after: i64| {
        server.now += after;
        let is_new = server.access(&ann.tokens.access).unwrap().is_new;
        if is_new {
            let grant = ann.grant.clone();
            server.with(move |store| store.came(&grant));
            assert_eq!(server.grants("ann")[0].used, Some(Time(server.now)));
        }
        is_new
    };
    assert_eq!([is_noted(0), is_noted(59_999), is_noted(1)], [true, false, true]);
}

#[test]
fn an_app_without_a_secret_gets_a_new_token_for_refreshing_each_time() {
    let mut server = Server::new();
    let ann = server.lets_in("ann", server.app("Claude"));
    let old = &ann.tokens;
    assert_eq!(server.refreshes(&server.app("Other"), &old.refresh), Err(NoTokens::Invalid));
    let first = server.refreshes(&ann.app, &old.refresh).unwrap();
    assert!(first.refresh != old.refresh && first.access != old.access && first.scope == "board:read");

    // The answer got lost.
    server.now += 60 * SECOND;
    let second = server.refreshes(&ann.app, &old.refresh).unwrap();
    assert!(second.refresh != first.refresh && server.refreshes(&ann.app, &first.refresh).is_ok());

    // Somebody else has it.
    server.now += 1;
    assert_eq!(server.refreshes(&ann.app, &old.refresh), Err(NoTokens::UsedAgain { grant: ann.grant }));
    assert!(server.access(&second.access).is_none() && server.refreshes(&ann.app, &second.refresh) == Err(NoTokens::Invalid));
    assert_eq!(server.count("oauth_tokens"), 0);
}

#[test]
fn an_app_with_a_secret_keeps_its_token_as_long_as_it_comes() {
    let mut server = Server::new();
    let (gemini, _) = server.registers("Gemini", &[BACK], Proof::ClientSecretPost).unwrap();
    let ann = server.lets_in("ann", gemini);
    let mut tokens = vec![ann.tokens.access.clone()];
    for _ in 0..8 {
        server.now += SECOND;
        let again = server.refreshes(&ann.app, &ann.tokens.refresh).unwrap();
        assert_eq!(again.refresh, ann.tokens.refresh);
        tokens.push(again.access);
    }
    // The eight newest hold.
    assert_eq!(tokens.iter().map(|token| server.access(token).is_some()).collect::<Vec<_>>(), [false, true, true, true, true, true, true, true, true]);
    for _ in 0..3 {
        server.now += 89 * A_DAY;
        assert!(server.refreshes(&ann.app, &ann.tokens.refresh).is_ok());
        server.forgets();
    }
    server.now += 90 * A_DAY;
    assert_eq!(server.refreshes(&ann.app, &ann.tokens.refresh), Err(NoTokens::Invalid));
    server.forgets();
    assert!(server.grants("ann").is_empty());
}

#[test]
fn an_app_or_its_person_ends_its_access() {
    let server = Server::new();
    let (one, other) = (server.lets_in("ann", server.app("One")), server.lets_in("ann", server.app("Other")));
    server.revokes("bma_unknown", None);
    server.revokes(&one.tokens.access, Some(&other.app));
    assert_eq!(server.grants("ann").len(), 2);
    server.revokes(&one.tokens.refresh, Some(&one.app));
    server.revokes(&other.tokens.access, None);
    assert!(server.grants("ann").is_empty() && server.access(&one.tokens.access).is_none() && server.count("oauth_tokens") == 0);

    let last = server.lets_in("ann", server.app("One"));
    let take_away = |person: &'static str| {
        let grant = last.grant.clone();
        server.with(move |store| store.take_away(person, &grant))
    };
    assert_eq!([take_away("bob"), take_away("ann"), take_away("ann")], [false, true, false]);
    assert!(server.access(&last.tokens.access).is_none());
}

#[test]
fn an_app_that_nobody_lets_in_is_forgotten() {
    let mut server = Server::new();
    let unused = server.app("Unused");
    let ann = server.lets_in("ann", server.app("Claude"));
    let bob = server.lets_in("bob", server.app("Ended"));
    server.now += HOUR;
    server.forgets();
    assert_eq!((server.count("oauth_tokens"), server.count("oauth_codes"), server.count("oauth_clients")), (2, 0, 3));

    let grant = bob.grant.clone();
    server.with(move |store| store.take_away("bob", &grant));
    let mut known = |after: i64| {
        server.now += after;
        server.forgets();
        [&unused, &bob.app, &ann.app].map(|app| server.knows(&app.id))
    };
    assert_eq!(known(23 * HOUR), [true; 3]);
    assert_eq!(known(HOUR), [false, true, true]);
    assert_eq!(known(29 * A_DAY), [false, true, true]);
    assert_eq!(known(1), [false, false, true]);
}
