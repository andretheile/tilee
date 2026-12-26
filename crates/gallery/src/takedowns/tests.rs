use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Mutex;

use tempfile::TempDir;
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Everyone, Log, Tuning};

use super::*;

const CHART: &str = "/npm/chart.js@4.4.1/dist/chart.umd.js";
const SAME: &str = "/npm/chart.js@4.4.1/dist/chart.umd.min.js";

/// What was there before anything was taken down.
const THERE: &str = "
    INSERT INTO users (id, handle, name, password, created_at) VALUES ('7', 'ann', 'Ann', '', '2026-01-01T00:00:00.000Z');
    INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('s', '7', '2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');
    INSERT INTO library_entries (id, user_id, widget, version, created_at) VALUES ('le_abcdefabcdef', '7', 'runs', 1, '2026-01-01T00:00:00.000Z');
    INSERT INTO look_offers (id, user_id, name, version, look, consent, offered_by, offered_at) VALUES ('lo_abcdefabcdef', '7', 'dusk', 1, '', '1', '7', '2026-01-01T00:00:00.000Z');
    INSERT INTO gallery_marks (gallery, name, taken) VALUES ('product', 'water', 3);
    INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES
      ('/npm/chart.js@4.4.1/dist/chart.umd.js', 'kept', 1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '', 0, 0),
      ('/npm/chart.js@4.4.1/dist/chart.umd.min.js', 'kept', 1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '', 0, 0);";

/// The database as a backup from before has it.
const FROM_BEFORE: &str = "
    DELETE FROM users; DELETE FROM library_entries; DELETE FROM library_starters; DELETE FROM gallery_marks; DELETE FROM gallery_project_marks; DELETE FROM gallery_look_marks;
    DELETE FROM tile_library_files;";

struct Hub {
    kit: Arc<Kit>,
    log: Arc<Mutex<Vec<String>>>,
    data: TempDir,
}

impl Hub {
    async fn new() -> Self {
        let hub = Self::on(TempDir::new().unwrap());
        hub.sql(THERE).await;
        hub
    }

    fn on(data: TempDir) -> Self {
        let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example")].into_iter().collect();
        let log = Arc::new(Mutex::new(Vec::new()));
        let lines = Arc::clone(&log);
        let tuning = Tuning::trial(HashMap::new(), HashMap::new(), HashMap::new());
        let kit = Kit::open(&env, tuning, Clock::new(), Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
        Self { kit, log, data }
    }

    /// It ends, and starts again.
    async fn starts_again(self) -> Self {
        self.kit.close().await;
        let hub = Self::on(self.data);
        begin(&hub.kit, &Arc::new(Starters::read(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gallery"), "Tilee")));
        hub.kit.work.settled().await;
        hub
    }

    async fn sql(&self, sql: &'static str) {
        self.kit.change_all(move |all| Ok(all.db().execute_batch(sql)?)).await.unwrap();
    }

    async fn look<T: Send + 'static>(&self, look: impl FnOnce(&Everyone<'_>) -> Answer<T> + Send + 'static) -> T {
        self.kit.look_at_all(look).await.unwrap()
    }

    /// What the database has down.
    async fn down(&self) -> Vec<Subject> {
        let kit = Arc::clone(&self.kit);
        self.look(move |all| Ok(Marks::of(&kit, all).all()?.into_keys().collect())).await
    }

    /// The record, without the times.
    fn noted(&self) -> Vec<String> {
        let mut lines: Vec<_> = fs::read_to_string(self.file()).unwrap_or_default().lines().map(|line| line.split(",\"at\"").next().unwrap().to_owned()).collect();
        lines.sort();
        lines
    }

    fn file(&self) -> std::path::PathBuf {
        self.data.path().join("takedowns")
    }

    /// What the log says of takedowns, by the name of the event and what it was about.
    fn logged(&self) -> Vec<String> {
        let log = self.log.lock().unwrap();
        let about = |line: &str| line.split_once("takedown.").map(|(_, said)| said.split(" since=").next().unwrap().split(" remedy=").next().unwrap().to_owned());
        log.iter().filter_map(|line| about(line)).collect()
    }
}

fn shown(id: &str) -> Subject {
    Subject::Shown(id.parse().unwrap())
}

/// One of each kind.
fn all() -> Vec<Subject> {
    let mut all: Vec<_> = ["le_abcdefabcdef", "st_todo", "gi_product_water", "gi_g0123456789_runs", "gj_product_garmin", "gl_product_harbour", "lo_abcdefabcdef"].map(shown).into();
    all.extend([Subject::Account("7".into()), Subject::Gallery("g0123456789".parse().unwrap()), Subject::Script(CHART.into())]);
    all
}

#[tokio::test]
async fn whatever_was_taken_down_stays_down_when_the_database_is_from_before() {
    let hub = Hub::new().await;
    for subject in all() {
        let down = take_down(&hub.kit, subject.clone()).await.unwrap();
        // The scripts with the same bytes are down with the one.
        let also = if matches!(subject, Subject::Script(_)) { vec![SAME.to_owned()] } else { vec![] };
        assert_eq!(down, Down { was: Was::There, also, unnoted: None }, "{subject}");
        assert_eq!(take_down(&hub.kit, subject.clone()).await.unwrap(), Down { was: Was::Down, also: vec![], unnoted: None }, "{subject}");
    }
    let mut down = all();
    down.push(Subject::Script(SAME.into()));
    down.sort();
    assert_eq!(hub.down().await, down);
    assert_eq!(hub.look(|all| Ok(all.db().query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get::<_, i64>(0))?)).await, 0);
    let noted = hub.noted();
    assert_eq!(noted.len(), down.len());
    assert_eq!(noted[0], r#"{"kind":"account","subject":"7","down":true"#);

    hub.sql(FROM_BEFORE).await;
    hub.sql(THERE).await;
    let hub = hub.starts_again().await;
    assert_eq!((hub.down().await, hub.noted()), (down.clone(), noted));
    let log = hub.logged();
    assert_eq!((log.len(), &*log[0]), (down.len(), "restored kind=account subject=@7"), "{log:?}");

    // The next start has nothing to do.
    let hub = hub.starts_again().await;
    assert_eq!((hub.down().await, hub.logged()), (down, vec![]));
}

#[tokio::test]
async fn what_is_not_there_can_be_down_if_it_may_come() {
    let hub = Hub::new().await;
    // This build has no starter of the last name, and another one may.
    for subject in all().into_iter().chain([shown("st_nothing")]) {
        take_down(&hub.kit, subject).await.unwrap();
    }
    // The database is from before the account was made.
    hub.sql(FROM_BEFORE).await;
    let hub = hub.starts_again().await;
    let mut down = all();
    down.push(Subject::Script(SAME.into()));
    down.retain(|subject| !matches!(subject, Subject::Account(_) | Subject::Shown(Id::Offer(_) | Id::LookOffer(_))));
    down.sort();
    assert_eq!(hub.down().await, down);
    assert_eq!(hub.logged().len(), down.len());
    // One that is brought back later has them still.
    assert_eq!(hub.noted().len(), 12);
    assert_eq!(take_down(&hub.kit, Subject::Account("8".into())).await.unwrap().was, Was::Absent);
}

#[tokio::test]
async fn what_was_lifted_is_never_taken_down_again() {
    let hub = Hub::new().await;
    for subject in all() {
        assert_eq!(lift(&hub.kit, subject.clone()).await.unwrap(), []);
        take_down(&hub.kit, subject.clone()).await.unwrap();
        let mut up = lift(&hub.kit, subject.clone()).await.unwrap();
        up.sort();
        let with = if matches!(subject, Subject::Script(_)) { vec![subject, Subject::Script(SAME.into())] } else { vec![subject] };
        assert_eq!(up, with);
    }
    assert_eq!(hub.down().await, []);
    // How often it was taken is still there.
    assert_eq!(hub.look(|all| Ok(all.db().query_row("SELECT taken FROM gallery_marks WHERE name = 'water'", [], |row| row.get::<_, i64>(0))?)).await, 3);
    assert_eq!(hub.noted().len(), 11);
    assert!(hub.noted().iter().all(|line| line.ends_with(r#""down":false"#)));

    // A database from when it was down.
    hub.sql("UPDATE users SET suspended_at = '2026-01-02T00:00:00.000Z'").await;
    let hub = hub.starts_again().await;
    assert_eq!(hub.logged(), ["lifted-but-down kind=account subject=@7"]);
    assert_eq!(lift(&hub.kit, Subject::Account("7".into())).await.unwrap(), [Subject::Account("7".into())]);
    // And one from before, of which only the record knows that it was down.
    take_down(&hub.kit, Subject::Account("7".into())).await.unwrap();
    hub.sql("UPDATE users SET suspended_at = NULL").await;
    assert_eq!(lift(&hub.kit, Subject::Account("7".into())).await.unwrap(), []);
    let hub = hub.starts_again().await;
    assert_eq!((hub.down().await, hub.logged()), (vec![], vec![]));
}

#[tokio::test]
async fn the_log_says_with_which_command_each_is_lifted_again() {
    let hub = Hub::new().await;
    for subject in all() {
        take_down(&hub.kit, subject).await.unwrap();
    }
    fs::write(hub.file(), fs::read_to_string(hub.file()).unwrap().replace(r#""down":true"#, r#""down":false"#)).unwrap();
    let hub = hub.starts_again().await;
    let log = hub.log.lock().unwrap();
    let mut with: Vec<_> = log.iter().filter_map(|line| line.split_once("lift it again, with ")).map(|(_, command)| command.trim_end_matches('"')).collect();
    with.sort_unstable();
    let shown = ["gi_g0123456789_runs", "gi_product_water", "gj_product_garmin", "gl_product_harbour", "le_abcdefabcdef", "lo_abcdefabcdef", "st_todo"]
        .map(|id| format!("library restore {id}"));
    let mut commands = vec!["galleries show g0123456789".to_owned()];
    commands.extend(shown);
    commands.extend([CHART, SAME].map(|path| format!("mirror unblock {path}")));
    commands.push("unsuspend ann".into());
    assert_eq!(with, commands);
}

#[tokio::test]
async fn without_a_record_things_go_down_and_none_is_lifted() {
    let hub = Hub::new().await;
    fs::create_dir(hub.file()).unwrap();
    let down = take_down(&hub.kit, shown("st_todo")).await.unwrap();
    let why = format!("{} (Is a directory (os error 21))", hub.file().display());
    let unnoted = format!("Could not note it in {why}; the hub notes it at its next start, and a backup restored before then brings it back.");
    assert_eq!(down, Down { was: Was::There, also: vec![], unnoted: Some(unnoted) });
    let refused = lift(&hub.kit, shown("st_todo")).await.unwrap_err();
    assert_eq!(format!("{refused:#}"), format!("could not note it in {why}, so nothing was lifted. {REMEDY} Then lift it again."));
    assert_eq!(hub.down().await, [shown("st_todo")]);

    let hub = hub.starts_again().await;
    assert_eq!(hub.logged(), [format!("file-failed why=\"{why}\"")]);
    fs::remove_dir(hub.file()).unwrap();
    let hub = hub.starts_again().await;
    assert_eq!((hub.noted(), hub.logged()), (vec![r#"{"kind":"library","subject":"st_todo","down":true"#.to_owned()], vec![]));
}

#[tokio::test]
async fn a_record_is_read_as_far_as_it_makes_sense() {
    let hub = Hub::new().await;
    let sound = r#"{"kind":"account","subject":"7","down":true,"at":"2026-01-02T00:00:00.000Z"}"#;
    let hash = "b".repeat(64);
    let script = format!(r#"{{"kind":"mirror","subject":"/npm/d3@7.9.0","down":true,"at":"2026-01-02T00:00:00.000Z","sha":"{hash}"}}"#);
    let of = |kind: &str, subject: &str, at: &str| format!(r#"{{"kind":"{kind}","subject":"{subject}","down":true,"at":"{at}"}}"#);
    let at = "2026-01-02T00:00:00.000Z";
    let not = [of("tile", "7", at), of("library", "runs", at), of("account", "", at), of("account", "7\\n8", at), of("account", "8", "today"), "7".into(), "{".into()];
    fs::write(hub.file(), format!("{}\n\n{sound}\n{script}\n", not.join("\n"))).unwrap();
    let hub = hub.starts_again().await;
    assert_eq!(hub.logged(), ["file-lines-skipped lines=7", "restored kind=account subject=@7", "restored kind=mirror subject=/npm/d3@7.9.0"]);
    // Whatever has these bytes is not to be kept either.
    let blocked = hub.look(tilee_scripts::blocked).await;
    assert_eq!(blocked[0].sha256.as_deref(), Some(&*hash));
    let mut lines: Vec<_> = fs::read_to_string(hub.file()).unwrap().lines().map(str::to_owned).collect();
    lines.sort();
    assert_eq!(lines, [sound, &script]);

    // Too large a file is not read, and stays.
    let large = "\n".repeat(4 * 1024 * 1024 + 1);
    fs::write(hub.file(), &large).unwrap();
    let hub = hub.starts_again().await;
    assert_eq!(hub.logged(), [format!("file-failed why=\"{} (it is larger than 4194304 bytes)\"", hub.file().display())]);
    assert!(fs::read_to_string(hub.file()).unwrap() == large);
}

#[tokio::test]
async fn a_record_that_is_full_keeps_what_was_taken_down_last() {
    let hub = Hub::new().await;
    let mut record = Record::read(&hub.kit).unwrap();
    for at in 0..1200 {
        let subject = Subject::Script(format!("/npm/{at:04}{}", "a".repeat(4000)));
        record.notes.insert(subject, Note { is_down: at % 2 == 0, at: tilee_kit::Time(at), sha256: None });
    }
    record.write().unwrap();
    let read = Record::read(&hub.kit).unwrap();
    // Of the 600 that are down each is there, and of the others the newest.
    let down = read.notes.values().filter(|note| note.is_down).count();
    let lifted: Vec<_> = read.notes.values().filter(|note| !note.is_down).map(|note| note.at.0).collect();
    assert_eq!((down, lifted.last(), lifted.len() > 400), (600, Some(&1199), true));
    assert!(lifted.is_sorted_by(|a, b| a + 2 == *b));
}

#[tokio::test]
async fn nothing_is_kept_of_a_deleted_account() {
    let hub = Hub::new().await.starts_again().await;
    take_down(&hub.kit, Subject::Account("7".into())).await.unwrap();
    take_down(&hub.kit, shown("st_todo")).await.unwrap();
    hub.kit.tell(&Deleted { account: "7".into() });
    hub.look(|_| Ok(())).await;
    hub.kit.change_all(|_| Ok(())).await.unwrap();
    assert_eq!(hub.noted(), [r#"{"kind":"library","subject":"st_todo","down":true"#]);
}
