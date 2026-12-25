//! The mailbox that a person connects for their assistant, which reads it and changes nothing there.
//!
//! The name and the password are sealed on the page for the runner's key; the hub passes on what it cannot read. The runner
//! keeps them in a file of its own, apart from the secrets, which tiles can name, and gives them away for one thing alone:
//! a call of the mail helper, which speaks with the server as a user that owns nothing. The runner itself never does, and
//! never takes a mail apart.
//!
//! A provider locks an account that keeps trying. So once its server has refused the sign-in, nothing is asked of it until
//! the person enters it anew or tries it, and trying has its pauses, whatever was entered in between.
//!
//! The log names the server, what was asked and how it ended; never an address, a folder, a file or anything of a mail.

mod connection;
mod failed;
mod kind;

use std::collections::VecDeque;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde::Deserialize;
use serde::de::IgnoredAny;
use serde_json::{Map, Value, json};
use tilee_clock::Time;
use tilee_log::Log;
use tilee_net::{Net, NotOpened};
use tilee_rules::addresses::MailServer;
use tilee_rules::passed_files::stored_name;
use tilee_rules::said::Sentence;
use tilee_workspace::mail::{self as helper, Answer as Told, Fail, Question, Server};
use tokio::time::{Instant, timeout};

use crate::hub::Id;
use crate::own_file::{OwnFile, VersionOne};
use crate::reports::{Kind as Reported, Report, Reports, Whole};
use crate::said::say;
use crate::sealed::{Purpose, Sealed};
use crate::secrets::Secrets;
use crate::settings::StandIns;
use crate::triggers::{Answer, Kinds, aside};
use crate::uploads::Uploads;
use crate::users::{Command, User, Users};
use connection::{Connection, Kept};
use failed::Failed;
use kind::Kind;

const HELPER: &str = "/opt/board/runner/exec/board-mail";
/// Always with TLS from the first byte on. The helper's user reaches no other port.
const PORT: u16 = 993;
/// How long the server's name may take to be looked up.
const LOOKUP: Duration = Duration::from_secs(5);
/// Beyond the time that the helper gives itself.
const GRACE: Duration = Duration::from_secs(5);
/// How much the helper may say, and how much more when a file is among it.
const SAYS: u64 = 1024 * 1024;
const FILE: u64 = 10 * 1024 * 1024;
/// So many questions of agents within that time.
const QUESTIONS: usize = 30;
const WITHIN: Duration = Duration::from_secs(10 * 60);
/// From one try of the person's to the next.
const BETWEEN_TRIES: Duration = Duration::from_secs(60);

const NOT_TAKEN: &str = "By its content this is none of the files taken from a mail: a spreadsheet (.xlsx, .xls, .ods, .csv), a calendar (.ics), a PDF or a picture. Archives, web pages, programs, protected workbooks and those with macros are not taken. Nothing was saved. Tell the person which attachment it is; they can look at it in their mail program.";

/// What of the runner it needs.
pub struct Parts {
    pub users: Users,
    /// They have the key that the page seals for.
    pub secrets: Secrets,
    pub uploads: Uploads,
    pub stand_ins: StandIns,
    pub reports: Reports,
    pub log: Log,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Mail(Arc<Inner>);

struct Inner {
    parts: Parts,
    net: Net,
    file: OwnFile<Kept>,
    connection: Mutex<Option<Connection>>,
    /// Locked while the server is asked something: one thing at a time.
    asking: tokio::sync::Mutex<()>,
    /// When agents asked, the oldest first.
    asked: Mutex<VecDeque<Instant>>,
    /// When the person tried it last.
    tried: Mutex<Option<Instant>>,
}

/// Why an agent has no answer: a word for programs, and a sentence for the agent.
#[derive(Debug, PartialEq, Eq)]
pub struct NotRead {
    pub code: &'static str,
    pub message: String,
}

fn not_read(code: &'static str, message: impl Into<String>) -> NotRead {
    NotRead { code, message: message.into() }
}

impl From<Failed> for NotRead {
    fn from(failed: Failed) -> Self {
        let (code, message) = failed.for_agents();
        not_read(code, message)
    }
}

fn lock<T>(held: &Mutex<T>) -> MutexGuard<'_, T> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
}

/// How many things an answer has, where that says something.
fn how_many(told: &Told) -> Option<usize> {
    match told {
        Told::Folders { folders } => Some(folders.len()),
        Told::List(mails) | Told::Search(mails) => Some(mails.messages.len()),
        Told::Test | Told::Read(_) | Told::Save(_) => None,
    }
}

impl Mail {
    pub fn open(parts: Parts, file: PathBuf) -> io::Result<Self> {
        let net = parts.stand_ins.net().map_err(io::Error::other)?;
        let (file, kept) = OwnFile::<Kept>::open(file, &parts.log)?;
        let connection = kept.ok().flatten().map(|kept| kept.connection);
        Ok(Self(Arc::new(Inner { parts, net, file, connection: Mutex::new(connection), asking: tokio::sync::Mutex::default(), asked: Mutex::default(), tried: Mutex::default() })))
    }

    /// What the hub asks of it for the person.
    pub fn answer(&self, kinds: &mut Kinds) {
        #[derive(Deserialize)]
        struct Set {
            server: String,
            #[serde(flatten)]
            sign_in: Sealed,
        }
        let this = self.clone();
        kinds.add("mail-set", move |Set { server, sign_in }: Set| {
            let this = this.clone();
            aside(move || this.set(server, &sign_in).map_or_else(Answer::no, |()| Answer::yes()))
        });
        let this = self.clone();
        kinds.add("mail-delete", move |_: IgnoredAny| {
            let this = this.clone();
            aside(move || this.change(&mut lock(&this.0.connection), None).map_or_else(Answer::no, |()| Answer::yes()))
        });
        let this = self.clone();
        kinds.add("mail-test", move |_: IgnoredAny| {
            let this = this.clone();
            async move { this.test().await.map_or_else(Answer::no, |server| Answer::yes_with(say!("mail.test_ok", server = &*server))) }
        });
    }

    /// The server, since when, and whether it refuses the sign-in; never the sign-in.
    pub fn report(&self) -> impl Report + use<> {
        let this = self.clone();
        Whole::new("/api/workspace/mailbox", move || Some(json!({ "mailbox": this.shown().map(Value::Object) }))).where_there_is_one()
    }

    /// The same for an agent, which is told besides whether it may read there, or why not.
    pub fn connection(&self, refusal: Option<&str>) -> Value {
        let mut mail = self.shown().unwrap_or_default();
        mail.insert("connected".to_owned(), (!mail.is_empty()).into());
        mail.insert("here".to_owned(), refusal.map_or_else(|| json!({ "may": true }), |why| json!({ "may": false, "why": why })));
        json!({ "mail": mail })
    }

    fn shown(&self) -> Option<Map<String, Value>> {
        let connection = lock(&self.0.connection);
        let Connection { server, set_at, refused_at, .. } = connection.as_ref()?;
        let shown = [("server", json!(server)), ("setAt", json!(set_at)), ("refused", refused_at.is_some().into())];
        Some(shown.into_iter().map(|(name, value)| (name.to_owned(), value)).collect())
    }

    fn set(&self, server: String, sign_in: &Sealed) -> Result<(), Sentence> {
        let server = MailServer::try_from(server).map_err(|_| say!("mail.server_name"))?;
        let sign_in = self.0.parts.secrets.unsealed(sign_in, Purpose::Mailbox(&server)).ok_or_else(|| say!("mail.not_decrypted"))?;
        let connection = Connection::entered(server, &sign_in, SystemTime::now().into())?;
        self.change(&mut lock(&self.0.connection), Some(connection))
    }

    /// Puts another connection, or none, in the place of the one there is, once that is written.
    fn change(&self, connection: &mut Option<Connection>, next: Option<Connection>) -> Result<(), Sentence> {
        let written = match next.clone() {
            Some(connection) => self.0.file.write(&Kept { version: VersionOne, connection }),
            None => self.0.file.remove(),
        };
        written.map_err(|error| Sentence::plain(format!("the mailbox's sign-in could not be written: {error}")))?;
        match &next {
            Some(Connection { server, refused_at, .. }) => self.0.parts.log.info("mail.set", &[("server", server), ("refused", &refused_at.is_some())]),
            None => self.0.parts.log.info("mail.removed", &[]),
        }
        *connection = next;
        self.0.parts.reports.changed(Reported::Mailbox);
        Ok(())
    }

    /// Tries it for the person, whose word for it is this; the server that took the sign-in, or why it did not go well.
    async fn test(&self) -> Result<MailServer, Sentence> {
        let connection = lock(&self.0.connection).clone().ok_or_else(|| say!("mail.not_connected"))?;
        let _alone = {
            let mut tried = lock(&self.0.tried);
            let wait = tried.map_or(Duration::ZERO, |last| BETWEEN_TRIES.saturating_sub(last.elapsed()));
            if !wait.is_zero() {
                return Err(say!("mail.test_wait", n = wait.as_secs_f64().ceil() as u64));
            }
            let alone = self.0.asking.try_lock().map_err(|_| say!("mail.busy"))?;
            *tried = Some(Instant::now());
            alone
        };
        let answered = self.call(&connection, Question::Test).await;
        self.0.parts.log.info("mail.test", &[("outcome", &answered.as_ref().map_or_else(|failed| failed.for_agents().0, |_| "ok"))]);
        answered.map(|_| connection.server).map_err(Failed::for_person)
    }

    /// Answers what an agent's run wants to know of the mailbox, or takes a file out of a mail for it.
    pub async fn ask(&self, run: &Id, question: &[u8]) -> Result<Value, NotRead> {
        let question: Value = serde_json::from_slice(question).ok().filter(Value::is_object).ok_or_else(|| not_read("invalid", "the body is a JSON object"))?;
        let op = question["op"].as_str().unwrap_or_default().to_owned();
        if !["folders", "list", "search", "read", "save"].contains(&&*op) {
            return Err(not_read("invalid", "\"op\" is one of folders, list, search, read, save"));
        }
        let question: Question = serde_json::from_value(question).map_err(|error| not_read("invalid", error.to_string()))?;
        let connection = lock(&self.0.connection).clone();
        let connection = connection.ok_or_else(|| not_read("not_connected", "No mailbox is connected. The person connects one on the board page (Settings, Mailbox)."))?;
        if connection.refused_at.is_some() {
            let said = "The mail server refused the user name or password, so nothing is tried again until the person enters them anew (Settings, Mailbox). Tell the person.";
            return Err(not_read("mail_refused", said));
        }
        let not_saved = |why: String| not_read("not_saved", format!("The attachment was not saved: {why}"));
        // Where no file can be written, none is fetched.
        if let Some(why) = matches!(question, Question::Save { .. }).then(|| self.0.parts.uploads.refusal()).flatten() {
            return Err(not_saved(why));
        }
        let _alone = self.0.asking.try_lock().map_err(|_| not_read("busy", "Another mail command is going; run this one when it has ended."))?;
        self.count()?;

        let begun = Instant::now();
        let answered = self.call(&connection, question).await;
        let log = |outcome: &str, count: Option<usize>| {
            let count = count.map(|count| count.to_string()).unwrap_or_default();
            self.0.parts.log.info("mail.call", &[("run", run), ("op", &op), ("outcome", &outcome), ("count", &count), ("ms", &begun.elapsed().as_millis())]);
        };
        let (told, file) = answered.inspect_err(|failed| log(failed.for_agents().0, None))?;
        let (Told::Save(attachment), Some(file)) = (&told, file) else {
            log("ok", how_many(&told));
            let mut told = json!(told);
            told["ok"] = true.into();
            return Ok(told);
        };
        let Some(kind) = Kind::of(&file, &attachment.name) else {
            log("kind", None);
            return Err(not_read("kind", NOT_TAKEN));
        };
        let name = if attachment.name.is_empty() { String::new() } else { stored_name(&attachment.name) };
        let path = self.0.parts.uploads.keep(run, &kind.named(&name), file).await.inspect_err(|_| log("not-written", None)).map_err(not_saved)?;
        log("ok", None);
        Ok(json!({ "ok": true, "op": "save", "path": path, "kind": kind, "bytes": attachment.bytes }))
    }

    /// One question more, if there may be one now.
    fn count(&self) -> Result<(), NotRead> {
        let mut asked = lock(&self.0.asked);
        while asked.front().is_some_and(|at| at.elapsed() >= WITHIN) {
            asked.pop_front();
        }
        if asked.len() >= QUESTIONS {
            return Err(not_read("limit", format!("At most {QUESTIONS} mail commands in {} minutes; ask fewer and larger questions.", WITHIN.as_secs() / 60)));
        }
        asked.push_back(Instant::now());
        Ok(())
    }

    /// Has the helper ask the server, and remembers whether that takes the sign-in.
    async fn call(&self, connection: &Connection, question: Question) -> Result<(Told, Option<Vec<u8>>), Failed> {
        let answered = self.question(connection, question).await;
        let refused_at = match answered {
            Err(Failed::There(Fail::Auth)) => Some(Time::from(SystemTime::now())),
            Err(_) => return answered,
            Ok(_) => None,
        };
        let mut now = lock(&self.0.connection);
        // The person may have entered another one meanwhile.
        if now.as_ref() == Some(connection) && connection.refused_at.is_some() != refused_at.is_some() {
            let _ =
                self.change(&mut now, Some(Connection { refused_at, ..connection.clone() })).inspect_err(|why| self.0.parts.log.warn("mail.not-written", &[("error", &why.text)]));
        }
        answered
    }

    async fn question(&self, Connection { server, user, password, .. }: &Connection, question: Question) -> Result<(Told, Option<Vec<u8>>), Failed> {
        // Whoever has the helper's place could send it anywhere: so it is told an address, and looks up nothing.
        let at = timeout(LOOKUP, self.0.net.address(server, PORT)).await.map_err(|_| Failed::Lookup)?;
        let at = at.map_err(|why| if why == NotOpened::NotPublic { Failed::NotPublic } else { Failed::Lookup })?;
        let seconds = question.longest();
        let says = if matches!(question, Question::Save { .. }) { SAYS + FILE } else { SAYS };
        let server = Server {
            address: at.ip(),
            port: at.port(),
            host: server.to_string(),
            user: user.clone(),
            password: password.clone(),
            ca: self.0.parts.stand_ins.authority.as_ref().map(PathBuf::from),
        };
        let request = serde_json::to_vec(&helper::Request { server, seconds, question }).map_err(|_| Failed::There(Fail::Input))?;
        let env = [("PATH", "/usr/bin:/bin"), ("LANG", "C.UTF-8")].map(|(name, value)| (name.to_owned(), value.to_owned())).into();
        let command = Command { program: HELPER.to_owned(), args: Vec::new(), env, folder: "/".into() };
        let said = timeout(Duration::from_secs(seconds) + GRACE, self.0.parts.users.run_saying(says, User::Mail, command, request)).await;
        let said = said.map_err(|_| Failed::There(Fail::Timeout))?;
        let said = said.map_err(|refusal| if refusal.is("EFBIG") { Failed::There(Fail::TooLarge) } else { Failed::Helper })?;
        helper::read(&said.out).map_err(Failed::There)
    }
}

#[cfg(test)]
mod tests {
    use tilee_workspace::start::FileSpace;

    use super::*;

    /// One that is connected, as the runner before left it; what speaks with the server is not there.
    fn mail(refused_at: Option<&str>) -> (tempfile::TempDir, Mail) {
        let (home, log) = (tempfile::tempdir().unwrap(), Log::new(Box::new(drop)));
        let hub = crate::hub::Hub::new(Net::new(tilee_net::Parts::default()).unwrap(), "http://localhost:1".to_owned(), "bw_1").unwrap();
        let (users, reports, (news, _)) = (Users::together(), Reports::new(log.clone()), tokio::sync::mpsc::unbounded_channel());
        let connection = json!({ "server": "imap.example.org", "user": "bob", "password": "p", "setAt": "2026-12-21T15:00:00.000Z", "refusedAt": refused_at });
        std::fs::write(home.path().join("mail.json"), json!({ "version": 1, "connection": connection }).to_string()).unwrap();
        let parts = Parts {
            users: users.clone(),
            secrets: Secrets::open(home.path().join("secrets.json"), true, news, reports.clone(), log.clone()).unwrap(),
            uploads: Uploads { space: FileSpace::NotPrepared, allowance: crate::allowance::tests::of_nothing(&hub), hub, users, log: log.clone() },
            stand_ins: StandIns::of("imap.example.org", ([127, 0, 0, 1], 1).into()),
            reports,
            log,
        };
        let mail = Mail::open(parts, home.path().join("mail.json")).unwrap();
        (home, mail)
    }

    async fn asks(mail: &Mail, question: &str) -> NotRead {
        mail.ask(&"r1".to_owned().try_into().unwrap(), question.as_bytes()).await.unwrap_err()
    }

    #[tokio::test]
    async fn a_question_that_cannot_be_answered_asks_nobody() {
        let (_home, mail) = mail(None);
        for (question, code, said) in [
            ("folders", "invalid", "the body is a JSON object"),
            ("[]", "invalid", "the body is a JSON object"),
            (r#"{ "op": "test" }"#, "invalid", "\"op\" is one of folders, list, search, read, save"),
            (r#"{ "op": "list", "limit": 51 }"#, "invalid", "--limit is 1 to 50"),
            (r#"{ "op": "read", "id": "x" }"#, "invalid", "an id is as bin/board mail list shows it, such as 4711-12"),
        ] {
            assert_eq!(asks(&mail, question).await, not_read(code, said));
        }
        let not_saved = asks(&mail, r#"{ "op": "save", "id": "4711-12", "number": 1 }"#).await;
        assert!(not_saved.code == "not_saved" && not_saved.message.starts_with("The attachment was not saved: this workspace's file space is not prepared"), "{not_saved:?}");
        assert!(lock(&mail.0.asked).is_empty());
    }

    #[tokio::test]
    async fn agents_ask_only_so_often() {
        let (_home, mail) = mail(None);
        for _ in 0..QUESTIONS {
            assert_eq!(asks(&mail, r#"{ "op": "folders" }"#).await.code, "helper");
        }
        assert_eq!(asks(&mail, r#"{ "op": "folders" }"#).await, not_read("limit", "At most 30 mail commands in 10 minutes; ask fewer and larger questions."));
        let _asking = mail.0.asking.lock().await;
        assert_eq!(asks(&mail, r#"{ "op": "folders" }"#).await.code, "busy");
        assert_eq!(mail.test().await.unwrap_err().said.unwrap().code, "mail.busy");
    }

    #[tokio::test]
    async fn one_that_was_refused_is_asked_by_its_person_alone() {
        let (_home, mail) = mail(Some("2026-12-22T15:00:00.000Z"));
        assert_eq!(asks(&mail, r#"{ "op": "folders" }"#).await.code, "mail_refused");
        assert_eq!(
            mail.connection(Some("no")),
            json!({ "mail": { "server": "imap.example.org", "setAt": "2026-12-21T15:00:00.000Z", "refused": true, "connected": true, "here": { "may": false, "why": "no" } } })
        );
        // That it cannot be asked now says nothing of the sign-in.
        assert_eq!(mail.test().await.unwrap_err().said.unwrap().code, "mail.failed.protocol");
        assert_eq!(mail.test().await.unwrap_err().said.unwrap().code, "mail.test_wait");
        assert!(lock(&mail.0.connection).as_ref().unwrap().refused_at.is_some());
    }
}
