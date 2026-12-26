//! The desk alone: no Docker, no hub and no waiting. A test says what the hub says and lets the time pass.

use std::sync::Mutex;

use tempfile::TempDir;

use super::*;
use crate::machine::DockerId;
use crate::state::{Adoption, DAY, HOUR, Named};

const MINUTE: Duration = Duration::from_secs(60);

struct Bench {
    folder: TempDir,
    settings: Arc<Settings>,
    clock: Clock,
    lines: Arc<Mutex<Vec<String>>>,
    log: Log,
    desk: Desk,
    /// What the hub is told, the newest last, until a test looks at it.
    told: Vec<(JobId, Report)>,
    works: Vec<(JobId, Option<WorkspaceToken>)>,
    connections: usize,
    /// Every job whose reports are not told any more.
    forgotten: Vec<JobId>,
}

impl Bench {
    fn new(given: &[(&str, &str)]) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let given: Vec<_> = given.iter().copied().chain([("PROVISION_STATE_DIR", folder.path().to_str().unwrap())]).collect();
        let settings = Arc::new(Settings::given(&given, false).unwrap());
        let clock = Clock::new();
        clock.set(Some("2026-11-27T12:00:00Z".parse().unwrap()));
        let lines: Arc<Mutex<Vec<String>>> = Arc::default();
        let log = Log::new(Box::new({
            let lines = lines.clone();
            move |line| lines.lock().unwrap().push(line)
        }));
        let desk = Desk::open(settings.clone(), clock.clone(), log.clone(), log.clone()).unwrap();
        let mut bench = Self { folder, settings, clock, lines, log, desk, told: vec![], works: vec![], connections: 0, forgotten: vec![] };
        bench.at(|_| ());
        bench
    }

    /// One that can do everything.
    fn open(more: &[(&str, &str)]) -> Self {
        Self::new(&[&[("PROVISION_REMOVE", "on"), ("PROVISION_SLEEP", "on")], more].concat())
    }

    /// Ends the desk as a kill does, and opens another one on what is written.
    fn is_killed(&mut self) {
        self.desk = Desk::open(self.settings.clone(), self.clock.clone(), self.log.clone(), self.log.clone()).unwrap();
        self.told.clear();
        self.works.clear();
        self.at(|_| ());
    }

    fn at<T>(&mut self, at_the_desk: impl FnOnce(&mut Desk) -> T) -> T {
        let answer = at_the_desk(&mut self.desk);
        for action in self.desk.settle() {
            match action {
                Action::Tell(job, report) => self.told.push((job, report)),
                Action::Forget(job) => self.forgotten.push(job),
                Action::Work(job, token) => self.works.push((job.id, token)),
                Action::ConnectAnew(_) => self.connections += 1,
                Action::ShowInventory => {}
            }
        }
        answer
    }

    fn later(&mut self, by: Duration) {
        self.clock.move_by(by.as_millis() as i64);
        self.at(Desk::tick);
    }

    /// The hub writes a job. A `create` has the token of this number.
    fn writes(&mut self, job: &Job, token: usize) {
        let token = (job.kind == Kind::Create).then(|| self::token(token));
        self.at(|desk| desk.deliver(Ok(Delivery { job: job.clone(), token })));
    }

    /// The hub writes a new job.
    fn gets(&mut self, number: usize, kind: Kind, handle: &str) -> Job {
        let job = job(number, kind, handle);
        self.writes(&job, number);
        job
    }

    /// The hub's answer to what it was told last of a job, and what that was.
    fn answers(&mut self, job: &Job, status: u16, code: &str) -> Report {
        let at = self.told.iter().rposition(|(id, _)| *id == job.id).unwrap_or_else(|| panic!("the hub was told nothing of {}", job.id));
        let (_, report) = self.told.remove(at);
        self.at(|desk| desk.answered(&job.id, &report, &Answer { status, code: code.into() }));
        report
    }

    fn takes(&mut self, job: &Job) -> Report {
        self.answers(job, 200, "")
    }

    /// A job that has its place, from the hub's yes to its good end.
    fn runs(&mut self, job: &Job) {
        assert!(matches!(self.takes(job), Report::Accepted { .. }));
        self.ends_well(job);
    }

    fn ends_well(&mut self, job: &Job) {
        assert!(self.works.iter().any(|(id, _)| *id == job.id), "{} does not run", job.id);
        self.at(|desk| desk.end(&job.id, Ok(Done { message: "Done.".into(), image: None, went: None })));
        assert!(matches!(self.takes(job), Report::Ended(End { ok: true, .. })));
    }

    /// Everything that the hub was told of a job since a test asked, in a few words.
    fn told_of(&mut self, job: &Job) -> Vec<String> {
        self.told.extract_if(.., |(id, _)| *id == job.id).map(|(_, report)| words(&report)).collect()
    }

    fn phase(&self, job: &Job) -> &'static str {
        self.desk.job(&job.id).map_or("none", |open| open.phase.name())
    }

    fn token_of(&self, job: &Job) -> String {
        let (_, token) = self.works.iter().rfind(|(id, _)| *id == job.id).expect("it runs");
        token.as_ref().expect("it has a token").secret().to_owned()
    }

    fn lines_of(&self, event: &str) -> usize {
        self.lines.lock().unwrap().iter().filter(|line| line.split_whitespace().nth(2) == Some(event)).count()
    }

    fn counted(&self, kind: Kind) -> usize {
        self.desk.state().counted(kind, self.clock.now())
    }

    fn stored(&self) -> String {
        std::fs::read_to_string(self.folder.path().join("state.json")).unwrap()
    }
}

fn job(number: usize, kind: Kind, handle: &str) -> Job {
    Job { id: format!("pj_{number:022}").as_str().try_into().unwrap(), kind, handle: handle.try_into().unwrap() }
}

fn token(number: usize) -> WorkspaceToken {
    format!("bw_{number:043}").as_str().try_into().unwrap()
}

fn words(report: &Report) -> String {
    match report {
        Report::Held { until: Some(until) } => format!("held until {until}"),
        Report::Held { until: None } => "held".into(),
        Report::Accepted { .. } => "accepted".into(),
        Report::Step(step) => step.to_string(),
        Report::Ended(End { code: Some(code), message, .. }) => format!("{code}: {message}"),
        Report::Ended(End { message, .. }) => format!("ok: {message}"),
    }
}

fn accepted(token: Option<usize>) -> Report {
    Report::Accepted { token: token.map(|number| self::token(number).mark()) }
}

fn removing(clock: &Clock) -> Removing {
    let named = |name: &str| Some(Named { name: name.into(), id: "a".repeat(64).try_into().unwrap() });
    Removing { at: clock.now(), container: named("board-ws-ann"), network: named("board-ws-ann") }
}

// ---------------------------------------------------------------- what is taken, and the hub's yes

#[test]
fn nothing_of_a_job_happens_before_the_hub_took_its_acceptance() {
    let mut bench = Bench::open(&[]);
    let (make, remove) = (bench.gets(1, Kind::Create, "ann"), bench.gets(2, Kind::Remove, "bob"));
    assert!(bench.works.is_empty());
    // A create names the token that it goes on with, and a removal has none.
    assert_eq!((bench.takes(&make), bench.takes(&remove)), (accepted(Some(1)), accepted(None)));
    assert_eq!(bench.token_of(&make), token(1).secret());
    bench.at(|desk| desk.step(&make.id, Step::Network));
    bench.at(|desk| desk.end(&make.id, Err(Failed::new(Code::PrepareFailed, "No."))));
    assert_eq!(bench.told_of(&make), ["network", "prepare_failed: No."]);
    assert_eq!(bench.phase(&remove), "running");
}

#[test]
fn a_newer_copy_counts_until_the_hub_has_accepted_the_job() {
    let mut bench = Bench::open(&[]);
    let make = bench.gets(1, Kind::Create, "ann");
    let (_, older) = bench.told.remove(0);
    bench.writes(&make, 7);
    // The answer to the older one decides nothing.
    bench.at(|desk| desk.answered(&make.id, &older, &Answer { status: 409, code: "stale_token".into() }));
    assert_eq!((bench.phase(&make), bench.takes(&make)), ("accepting", accepted(Some(7))));
    assert_eq!(bench.token_of(&make), token(7).secret());
    // A copy of one that runs changes nothing of it.
    bench.writes(&make, 8);
    assert_eq!((bench.works.len(), bench.told_of(&make).len(), bench.lines_of("job.copy-ignored")), (1, 0, 1));
}

#[test]
fn a_job_whose_token_is_old_waits_for_its_copy_which_may_need_a_new_connection() {
    let mut bench = Bench::open(&[]);
    let make = bench.gets(1, Kind::Create, "ann");
    bench.answers(&make, 409, "stale_token");
    assert_eq!(bench.phase(&make), "stale");
    bench.later(2 * MINUTE);
    assert_eq!(bench.connections, 0);
    bench.later(MINUTE);
    assert_eq!(bench.connections, 1);
    bench.writes(&make, 2);
    assert_eq!(bench.takes(&make), accepted(Some(2)));
    assert_eq!(bench.token_of(&make), token(2).secret());
}

#[test]
fn a_job_that_the_hub_has_ended_is_forgotten_and_counts_no_more() {
    let mut bench = Bench::open(&[]);
    let make = bench.gets(1, Kind::Create, "ann");
    assert_eq!(bench.counted(Kind::Create), 1);
    bench.answers(&make, 409, "job_ended");
    assert_eq!((bench.phase(&make), bench.counted(Kind::Create), bench.forgotten.clone()), ("none", 0, vec![make.id]));
}

#[test]
fn an_end_that_the_hub_takes_for_that_of_a_job_it_never_accepted_makes_a_new_connection() {
    let mut bench = Bench::open(&[]);
    let make = bench.gets(1, Kind::Create, "ann");
    bench.takes(&make);
    bench.at(|desk| desk.end(&make.id, Ok(Done { message: "Done.".into(), image: None, went: None })));
    bench.answers(&make, 409, "not_accepted");
    assert_eq!(bench.connections, 1);
}

#[test]
fn an_id_is_one_job_for_good() {
    let mut bench = Bench::open(&[]);
    let make = bench.gets(1, Kind::Create, "ann");
    bench.takes(&make);
    bench.gets(1, Kind::Create, "bob");
    assert_eq!(bench.told_of(&make), [format!("invalid_job: Refused: the id {} is the create of ann; an id is one job for good.", make.id)]);
    assert_eq!(bench.phase(&make), "running");
    bench.ends_well(&make);

    // Also long after its day, when the same job is a job like any other.
    bench.later(DAY * 400);
    bench.gets(1, Kind::Remove, "ann");
    assert_eq!(bench.told_of(&make), [format!("invalid_job: Refused: the id {} was the create of ann; an id is one job for good.", make.id)]);
    bench.writes(&make, 2);
    bench.runs(&make);
}

#[test]
fn what_is_no_job_is_answered_when_it_has_an_id_and_touches_none_that_goes() {
    let mut bench = Bench::open(&[]);
    let make = bench.gets(1, Kind::Create, "ann");
    let says = |bench: &mut Bench, id: Option<JobId>| bench.at(|desk| desk.deliver(Err(NoJob { id, reason: "it is not".into() })));
    says(&mut bench, None);
    says(&mut bench, Some(make.id.clone()));
    assert_eq!((bench.told_of(&make), bench.phase(&make)), (vec!["accepted".into()], "accepting"));
    let other = job(2, Kind::Create, "ann");
    says(&mut bench, Some(other.id.clone()));
    assert_eq!(bench.told_of(&other), ["invalid_job: Refused: it is not."]);
    assert_eq!((bench.lines_of("job.invalid"), bench.lines_of("job.conflicting")), (2, 1));
}

#[test]
fn what_is_switched_off_is_refused_and_counts_nowhere() {
    let mut bench = Bench::new(&[]);
    for (number, kind) in [(1, Kind::Remove), (2, Kind::Start), (3, Kind::Stop)] {
        let job = bench.gets(number, kind, "ann");
        let what = if kind == Kind::Remove {
            "removals are switched off on this provisioner (PROVISION_REMOVE)"
        } else {
            "sleeping is switched off on this provisioner (PROVISION_SLEEP)"
        };
        assert_eq!(bench.told_of(&job), [format!("invalid_job: Refused: {what}.")]);
    }
    assert_eq!((bench.counted(Kind::Remove), bench.works.len()), (0, 0));
}

#[test]
fn a_hub_that_never_stops_is_refused() {
    let mut bench = Bench::open(&[("PROVISION_CREATES_PER_DAY", "1000")]);
    let again = job(0, Kind::Create, "ann");
    for _ in 0..3 {
        bench.writes(&again, 1);
        bench.runs(&again);
    }
    bench.writes(&again, 1);
    assert_eq!(bench.told_of(&again), ["busy: Refused: this job ran 3 times in the last 24 hours already; the hub keeps sending it."]);

    let jobs: Vec<_> = (1..=65).map(|number| bench.gets(number, Kind::Create, "bob")).collect();
    assert_eq!(bench.told_of(&jobs[64]), ["busy: Refused: 64 jobs wait or are held already."]);
    assert_eq!(bench.phase(&jobs[63]), "pending");
}

// ---------------------------------------------------------------- places

#[test]
fn two_jobs_have_a_place_at_once_never_two_of_a_workspace_nor_two_that_take_memory() {
    let mut bench = Bench::open(&[]);
    let make = bench.gets(1, Kind::Create, "ann");
    let [another, starts, of_ann, removes, also] = [(2, Kind::Create, "bob"), (3, Kind::Start, "cyd"), (4, Kind::Remove, "ann"), (5, Kind::Remove, "dan"), (6, Kind::Stop, "eve")]
        .map(|(number, kind, handle)| bench.gets(number, kind, handle));
    let phases = |bench: &Bench| [&make, &another, &starts, &of_ann, &removes, &also].map(|job| bench.phase(job));
    assert_eq!(phases(&bench), ["accepting", "pending", "pending", "pending", "accepting", "pending"]);
    bench.runs(&removes);
    assert_eq!(phases(&bench), ["accepting", "pending", "pending", "pending", "none", "accepting"]);
    bench.runs(&make);
    // The oldest first.
    assert_eq!(phases(&bench), ["none", "accepting", "pending", "pending", "none", "accepting"]);
    bench.runs(&another);
    assert_eq!(phases(&bench), ["none", "none", "accepting", "pending", "none", "accepting"]);
}

#[test]
fn no_job_of_a_workspace_has_a_place_while_its_volumes_are_deleted() {
    let mut bench = Bench::open(&[]);
    let volume = |of: &str| Volume { name: format!("board-ws-ann-{of}"), created_at: "then".into(), label: "l".into(), value: "v".into(), deleting_since: None };
    let deletion = Deletion {
        handle: "ann".try_into().unwrap(),
        volumes: vec![volume("repo"), volume("db")],
        removed_at: bench.clock.now(),
        delete_at: bench.clock.now(),
        job: job(9, Kind::Remove, "ann").id,
    };
    bench.at(|desk| desk.change().deletions.push(deletion.clone()));
    let deletion = bench.at(|desk| desk.begin_deletion(&deletion.handle)).unwrap();
    let (of_ann, of_bob) = (bench.gets(1, Kind::Remove, "ann"), bench.gets(2, Kind::Remove, "bob"));
    assert_eq!([bench.phase(&of_ann), bench.phase(&of_bob)], ["pending", "accepting"]);

    // Each volume is marked in the file before it goes.
    let [repo, db] = &deletion.volumes[..] else { panic!() };
    assert!(bench.desk.is_about_to_delete(&deletion, repo));
    assert!(bench.stored().contains("deletingSince"));
    let now = bench.clock.now();
    bench.at(|desk| desk.change().is_done_with(&deletion, repo, Some(now)));
    // Taken back meanwhile: the next one may not go any more, and what went stays written down.
    bench.at(|desk| desk.change().deletions.clear());
    assert!(!bench.desk.is_about_to_delete(&deletion, db));
    assert_eq!(bench.desk.state().deleted_by(&deletion.job), ["board-ws-ann-repo"]);
    bench.at(|desk| desk.end_deletion(&deletion, None));
    assert_eq!(bench.phase(&of_ann), "accepting");

    // Nor does a deletion begin while a job of that workspace is there.
    bench.at(|desk| desk.change().deletions.push(deletion.clone()));
    assert!(bench.desk.begin_deletion(&deletion.handle).is_none());
}

#[test]
fn while_the_state_cannot_be_written_nothing_begins() {
    let mut bench = Bench::open(&[]);
    let before = bench.gets(1, Kind::Remove, "ann");
    let aside = bench.folder.path().join("aside");
    let file = bench.folder.path().join("state.json");
    // A folder in the place of the file: it cannot be replaced, whoever tries.
    std::fs::rename(&file, &aside).unwrap();
    std::fs::create_dir(&file).unwrap();
    bench.takes(&before);
    let message = bench.told_of(&before).concat();
    assert!(message.starts_with("docker_error: Not run: the provisioner cannot write its state ("), "{message}");
    let jobs: Vec<_> = (2..5).map(|number| bench.gets(number, Kind::Remove, "bob")).collect();
    bench.later(MINUTE);
    assert_eq!((bench.phase(&jobs[0]), bench.works.len(), bench.lines_of("state.save-failed")), ("pending", 0, 1));
    assert!(bench.desk.is_not_written().is_some());

    std::fs::remove_dir(&file).unwrap();
    // Whatever is asked of the desk first.
    bench.at(|desk| desk.change().released.push("eve".try_into().unwrap()));
    assert_eq!((bench.phase(&jobs[0]), bench.lines_of("state.saved-again")), ("accepting", 1));
}

#[test]
fn when_it_stops_nothing_begins_any_more() {
    let mut bench = Bench::open(&[]);
    let [runs, asks, waits] = [(1, Kind::Create, "ann"), (2, Kind::Remove, "bob"), (3, Kind::Remove, "cyd")].map(|(number, kind, handle)| bench.gets(number, kind, handle));
    bench.takes(&runs);
    bench.at(Desk::stop);
    // The hub's yes comes too late.
    bench.takes(&asks);
    assert_eq!(bench.told_of(&asks), ["docker_error: interrupted by a restart"]);
    let late = bench.gets(4, Kind::Remove, "dan");
    assert_eq!([bench.phase(&waits), bench.phase(&late)], ["pending", "none"]);
    bench.ends_well(&runs);
    assert_eq!(bench.works.len(), 1);
}

// ---------------------------------------------------------------- the day's limits and the pause

#[test]
fn beyond_the_days_limit_jobs_are_held_until_there_is_room_or_they_are_released() {
    let mut bench = Bench::open(&[("PROVISION_REMOVES_PER_DAY", "1")]);
    let [ann, bob, cyd] = [(1, "ann"), (2, "bob"), (3, "cyd")].map(|(number, handle)| bench.gets(number, Kind::Remove, handle));
    assert_eq!(bench.told_of(&bob), ["held until 2026-11-28T12:00:00.000Z"]);
    bench.runs(&ann);
    // The hub writes at each connection what it holds, and is told again.
    bench.writes(&bob, 0);
    assert_eq!(bench.told_of(&bob), ["held until 2026-11-28T12:00:00.000Z"]);
    bench.at(|desk| desk.release(&cyd.id));
    bench.told.retain(|(_, report)| !matches!(report, Report::Held { .. }));
    bench.runs(&cyd);
    assert_eq!((bench.phase(&bob), bench.counted(Kind::Remove)), ("held", 2));
    bench.later(DAY);
    assert_eq!((bench.phase(&bob), bench.counted(Kind::Remove)), ("accepting", 1));

    let mut never = Bench::open(&[("PROVISION_REMOVES_PER_DAY", "0")]);
    let ann = never.gets(1, Kind::Remove, "ann");
    assert_eq!(never.told_of(&ann), ["held"]);
}

#[test]
fn a_job_counts_from_when_it_begins_however_long_the_hub_took_to_say_yes() {
    let mut bench = Bench::open(&[("PROVISION_REMOVES_PER_DAY", "1")]);
    let ann = bench.gets(1, Kind::Remove, "ann");
    bench.later(DAY - MINUTE);
    bench.runs(&ann);
    bench.later(2 * MINUTE);
    let bob = bench.gets(2, Kind::Remove, "bob");
    assert_eq!(bench.told_of(&bob), ["held until 2026-11-29T11:59:00.000Z"]);

    // So late that its count had run out, and somebody else has the day's.
    let mut bench = Bench::open(&[("PROVISION_REMOVES_PER_DAY", "1")]);
    let ann = bench.gets(1, Kind::Remove, "ann");
    bench.later(DAY + MINUTE);
    let bob = bench.gets(2, Kind::Remove, "bob");
    bench.takes(&ann);
    let message = bench.told_of(&ann).concat();
    assert!(message.starts_with("busy: Not started: the hub took its acceptance only after its count for the day had run out, and the day's limit of 1 removals"), "{message}");
    bench.runs(&bob);
    assert_eq!(bench.works.len(), 1);
}

#[test]
fn jobs_that_a_hub_kept_waiting_for_days_do_not_run_all_at_once() {
    let mut bench = Bench::open(&[("PROVISION_REMOVES_PER_DAY", "1")]);
    let jobs: Vec<_> = ["ann", "bob", "cyd", "dan"]
        .into_iter()
        .enumerate()
        .map(|(number, handle)| {
            bench.later(DAY + HOUR);
            let job = bench.gets(number, Kind::Remove, handle);
            bench.answers(&job, 409, "stale_token");
            job
        })
        .collect();
    for job in &jobs {
        bench.writes(job, 0);
    }
    let phases = |bench: &Bench| [0, 1, 2, 3].map(|at| bench.phase(&jobs[at]));
    assert_eq!(phases(&bench), ["held", "held", "held", "accepting"]);
    bench.runs(&jobs[3]);
    bench.later(DAY + HOUR);
    assert_eq!(phases(&bench), ["accepting", "held", "held", "none"]);
}

#[test]
fn a_held_job_never_runs_on_the_hubs_word_alone() {
    let mut bench = Bench::open(&[("PROVISION_REMOVES_PER_DAY", "1")]);
    let ann = bench.gets(1, Kind::Remove, "ann");
    bench.runs(&ann);
    let [bob, cyd] = [(2, "bob"), (3, "cyd")].map(|(number, handle)| bench.gets(number, Kind::Remove, handle));
    bench.answers(&bob, 409, "already_accepted");
    assert_eq!(bench.told_of(&bob), ["busy: Refused: the hub took this job for accepted while it was held here, so it was not run. Queue it anew."]);
    // One that the hub does not know any more is forgotten, at the latest with the next connection.
    bench.takes(&cyd);
    bench.at(Desk::connected);
    bench.answers(&cyd, 404, "unknown_job");
    assert_eq!((bench.phase(&cyd), bench.works.len()), ("none", 1));
}

#[test]
fn a_hub_cannot_push_what_was_counted_out_of_the_state() {
    let mut bench = Bench::open(&[("PROVISION_REMOVES_PER_DAY", "1")]);
    let ann = bench.gets(1, Kind::Remove, "ann");
    bench.runs(&ann);
    for number in 0..350 {
        let job = bench.gets(100 + number, Kind::Create, "bob");
        bench.answers(&job, 404, "unknown_job");
    }
    bench.is_killed();
    let same_id = bench.gets(1, Kind::Remove, "bob");
    assert!(bench.told_of(&same_id).concat().starts_with("invalid_job: "));
    let next = bench.gets(2, Kind::Remove, "bob");
    assert_eq!(bench.told_of(&next), ["held until 2026-11-28T12:00:00.000Z"]);
}

#[test]
fn a_pause_holds_whatever_has_no_place_and_a_release_is_a_pass_for_one() {
    let mut bench = Bench::open(&[]);
    let [runs, waits, stale] = [(1, Kind::Create, "ann"), (2, Kind::Create, "bob"), (3, Kind::Remove, "cyd")].map(|(number, kind, handle)| bench.gets(number, kind, handle));
    bench.takes(&runs);
    bench.answers(&stale, 409, "stale_token");
    assert!(bench.at(Desk::pause) && !bench.at(Desk::pause));
    let comes = bench.gets(4, Kind::Stop, "dan");
    bench.writes(&stale, 0);
    let phases = |bench: &Bench| [&runs, &waits, &stale, &comes].map(|job| bench.phase(job));
    assert_eq!(phases(&bench), ["running", "held", "held", "held"]);
    assert_eq!((bench.told_of(&waits), bench.counted(Kind::Create)), (vec!["held".to_owned()], 1));

    bench.at(|desk| desk.release(&stale.id));
    assert_eq!(phases(&bench), ["running", "held", "accepting", "held"]);
    // Its place was that one. It is a job like the others again.
    bench.answers(&stale, 409, "stale_token");
    bench.writes(&stale, 0);
    assert_eq!(phases(&bench), ["running", "held", "held", "held"]);

    assert_eq!((bench.at(Desk::resume), bench.at(Desk::resume)), (Some(3), None));
    assert_eq!(phases(&bench), ["running", "pending", "accepting", "pending"]);
}

// ---------------------------------------------------------------- after a kill

#[test]
fn after_a_kill_the_hub_hears_once_how_each_job_ended() {
    let mut bench = Bench::open(&[]);
    let [cut, over] = [(1, Kind::Create, "ann"), (2, Kind::Remove, "bob")].map(|(number, kind, handle)| bench.gets(number, kind, handle));
    bench.takes(&cut);
    bench.takes(&over);
    bench.at(|desk| desk.end(&over.id, Err(Failed { image: Some("sha256:abc".into()), ..Failed::new(Code::NotManaged, "Not mine.") })));
    assert!(!bench.stored().contains("bw_"), "no token is in the file");
    for _ in 0..2 {
        // As long as the hub has not heard it, whatever becomes of this one.
        bench.is_killed();
        assert_eq!(bench.told.len(), 2);
    }
    assert!(matches!(bench.takes(&over), Report::Ended(End { ok: false, code: Some(Code::NotManaged), image, .. }) if image.as_deref() == Some("sha256:abc")));
    assert_eq!(words(&bench.takes(&cut)), "docker_error: interrupted by a restart");
    bench.is_killed();
    assert_eq!((bench.told.len(), bench.works.len()), (0, 0));
    // It runs again only because the hub writes it again.
    bench.writes(&cut, 5);
    assert_eq!(bench.takes(&cut), accepted(Some(5)));
}

#[test]
fn what_was_held_counted_and_said_outlives_a_kill() {
    let mut bench = Bench::open(&[("PROVISION_CREATES_PER_DAY", "1")]);
    let made = bench.gets(1, Kind::Create, "ann");
    bench.runs(&made);
    let held = bench.gets(2, Kind::Create, "bob");
    bench.at(|desk| {
        desk.change().adopted.push(Adoption { handle: "thea".try_into().unwrap(), container: DockerId::try_from("c".repeat(64)).unwrap() });
        desk.pause();
    });
    bench.is_killed();
    assert_eq!((bench.phase(&held), bench.counted(Kind::Create), bench.desk.state().paused, bench.desk.state().adopted.len()), ("held", 1, true, 1));
    // Its token was nowhere but in the memory, so the hub has to write it again.
    bench.at(|desk| desk.release(&held.id));
    assert_eq!(bench.phase(&held), "stale");
    bench.writes(&held, 3);
    assert_eq!(bench.told_of(&held), ["accepted"]);
}

#[test]
fn a_held_removal_ends_once_removals_are_off() {
    let mut bench = Bench::open(&[("PROVISION_REMOVES_PER_DAY", "0")]);
    let held = bench.gets(1, Kind::Remove, "ann");
    let off = Bench::new(&[]);
    std::fs::copy(bench.folder.path().join("state.json"), off.folder.path().join("state.json")).unwrap();
    let mut off = off;
    off.is_killed();
    assert_eq!(off.told_of(&held), ["invalid_job: Refused: removals are switched off on this provisioner (PROVISION_REMOVE). It was held from before."]);
}

#[test]
fn of_a_removal_that_was_cut_off_nothing_is_told_or_begun_before_it_was_looked_at() {
    let mut bench = Bench::open(&[]);
    let remove = bench.gets(1, Kind::Remove, "ann");
    bench.takes(&remove);
    let what = removing(&bench.clock);
    bench.at(|desk| desk.removes(&remove.id, what.clone())).unwrap();
    bench.is_killed();
    assert!(bench.told.is_empty());
    bench.writes(&remove, 0);
    let message = bench.told_of(&remove).concat();
    assert!(message.starts_with("busy: Refused for now: an earlier run of this job was cut off by a restart"), "{message}");

    let cut_off: Vec<_> = bench.desk.cut_off().map(|(job, removing)| (job.clone(), removing.clone())).collect();
    assert_eq!(cut_off, [(remove.clone(), what.clone())]);
    bench.at(|desk| desk.had_taken(&remove, what.at, vec!["container board-ws-ann".into()]));
    assert_eq!(bench.told_of(&remove), ["docker_error: interrupted by a restart; before that it had removed container board-ws-ann."]);
    let state = bench.desk.state();
    assert_eq!((state.taken.len(), state.taken[0].at, bench.desk.cut_off().count()), (1, what.at, 0));
}

// ---------------------------------------------------------------- workspaces that sleep

#[test]
fn starts_and_stops_have_no_place_without_end() {
    let mut bench = Bench::open(&[]);
    let mut number = 0;
    let mut goes = |bench: &mut Bench, kind: Kind, handle: &str| {
        number += 1;
        let job = bench.gets(number, kind, handle);
        if bench.phase(&job) == "none" {
            return Some(bench.told_of(&job).concat());
        }
        bench.runs(&job);
        None
    };
    for _ in 0..12 {
        assert_eq!((goes(&mut bench, Kind::Start, "ann"), goes(&mut bench, Kind::Stop, "ann")), (None, None));
    }
    bench.is_killed();
    assert_eq!(goes(&mut bench, Kind::Start, "ann").unwrap(), "busy: Refused: 12 start jobs of this workspace in the last hour already.");
    for at in 0..576 {
        assert_eq!(goes(&mut bench, Kind::Stop, &format!("w{}", at / 12)), None);
    }
    assert_eq!(goes(&mut bench, Kind::Stop, "bob").unwrap(), "busy: Refused: 600 start and stop jobs in the last hour already.");
    bench.later(HOUR);
    assert_eq!((goes(&mut bench, Kind::Start, "ann"), goes(&mut bench, Kind::Stop, "bob")), (None, None));
    // None of them counts toward the day's limits, and they left nothing behind that an hour does not take.
    assert_eq!((bench.counted(Kind::Create), bench.counted(Kind::Remove)), (0, 0));
}

#[test]
fn a_start_runs_once_within_its_hour_and_its_id_is_free_after_that() {
    let mut bench = Bench::open(&[]);
    let start = bench.gets(1, Kind::Start, "ann");
    bench.runs(&start);
    bench.is_killed();
    bench.told.clear();
    bench.writes(&start, 0);
    assert_eq!(bench.told_of(&start), ["busy: Refused: this start ran already; an id runs once."]);
    bench.gets(1, Kind::Remove, "ann");
    assert!(bench.told_of(&start).concat().starts_with("invalid_job: "));
    bench.later(HOUR);
    let remove = bench.gets(1, Kind::Remove, "ann");
    bench.runs(&remove);
    // The id of a removal is kept for good.
    bench.later(DAY);
    bench.writes(&start, 0);
    assert!(bench.told_of(&start).concat().starts_with("invalid_job: "));
}

#[test]
fn the_end_of_a_stop_is_told_for_an_hour_and_that_of_a_removal_for_good() {
    let mut bench = Bench::open(&[]);
    let (stop, remove) = (bench.gets(1, Kind::Stop, "ann"), bench.gets(2, Kind::Remove, "bob"));
    for job in [&stop, &remove] {
        bench.takes(job);
        bench.at(|desk| desk.end(&job.id, Ok(Done { message: "Done.".into(), image: None, went: Some(Went::Unclean) })));
    }
    bench.later(HOUR - MINUTE);
    bench.is_killed();
    assert_eq!((bench.told_of(&stop).len(), bench.told_of(&remove).len()), (1, 1));
    bench.later(MINUTE);
    assert_eq!((bench.forgotten.clone(), bench.lines_of("job.end-given-up")), (vec![stop.id.clone()], 1));
    bench.is_killed();
    assert_eq!((bench.told_of(&stop).len(), bench.told_of(&remove).len()), (0, 1));
    assert_eq!(bench.desk.state().sleep.record[0].note, Some(Note::Went(Went::Unclean)));
}

#[test]
fn a_kill_between_a_stops_end_and_the_next_change_tells_the_end_once_more() {
    let mut bench = Bench::open(&[]);
    let stop = bench.gets(1, Kind::Stop, "ann");
    let writes = |bench: &Bench| bench.folder.path().join("state.json").metadata().unwrap().modified().unwrap();
    bench.runs(&stop);
    // That the hub knows it is worth no write of its own.
    let before = writes(&bench);
    bench.at(|_| ());
    assert_eq!(writes(&bench), before);
    bench.is_killed();
    assert_eq!(bench.told_of(&stop), ["ok: Done."]);
}
