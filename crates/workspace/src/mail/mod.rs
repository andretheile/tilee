//! `board-mail`: one question about the person's mailbox, for one call of the runner's.
//!
//! Mail is text that a stranger chose, and so is all that a server says. So neither is the runner's to read: this
//! program speaks to the server and takes the mails apart, as a user that owns nothing and whose only way out is to
//! port 993 of a public address (`start`). It keeps nothing, and changes nothing in the mailbox.
//!
//! The runner's request is an object of JSON on standard input; so is the answer on standard output, and after its
//! line, when a file was asked for, the file's bytes as they are. What they are is the runner's to judge. The runner
//! reads the answer with [`read`].

mod imap;
mod letter;
mod page;

use std::ffi::OsString;
use std::io::{Read, Write};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use rustix::process::Resource;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};
use tilee_rules::clock::{Date, day};
use tilee_rules::text::{first, is_hidden, spaced, trim};

use imap::{Fetched, Mailbox, Search};
pub use imap::{Id, Server};
use letter::{Head, Letter, MOST_FILES};

use crate::follow;

const MIB: usize = 1024 * 1024;
const LARGEST_REQUEST: u64 = 64 * 1024;
/// How many seconds one question may take, and one that asks for a file.
const LONGEST: u64 = 30;
const LONGEST_FOR_A_FILE: u64 = 60;
/// How much of a mail is fetched to be read.
const READ: usize = MIB;
/// How much of it is fetched for a file: one of the largest takes 13.7 MB in base64.
const READ_FOR_A_FILE: usize = 15 * MIB;
const LARGEST_FILE: usize = 10 * MIB;
const MOST_MAILS: usize = 50;
const MOST_FOLDERS: usize = 200;
/// How many characters are shown of a field, of a file's name or type, of a folder's name and of a mail's text.
const FIELD: usize = 300;
const FILE: usize = 100;
const FOLDER: usize = 200;
const WORDS: usize = 200;
const TEXT: usize = 20_000;

#[derive(Serialize, Deserialize)]
pub struct Request {
    #[serde(flatten)]
    pub server: Server,
    /// How long it all may take; [`Question::longest`] at most.
    pub seconds: u64,
    #[serde(flatten)]
    pub question: Question,
}

/// What somebody wants to know of the mailbox. What is wrong with one is said so that whoever asked can put it right.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Question {
    /// Whether the mailbox can be read at all.
    Test,
    Folders,
    List(Which),
    Search {
        #[serde(deserialize_with = "words")]
        words: String,
        #[serde(flatten)]
        which: Which,
    },
    Read {
        #[serde(default = "inbox", deserialize_with = "folder")]
        folder: String,
        id: Id,
    },
    /// A file that came with a mail, by the number that it has in the answer to `read`.
    Save {
        #[serde(default = "inbox", deserialize_with = "folder")]
        folder: String,
        id: Id,
        #[serde(deserialize_with = "number")]
        number: usize,
    },
}

/// Which mails of a folder.
#[derive(Debug, Serialize, Deserialize)]
pub struct Which {
    #[serde(default = "inbox", deserialize_with = "folder")]
    folder: String,
    /// `2026-12-24`
    #[serde(default, deserialize_with = "since", serialize_with = "as_day", skip_serializing_if = "Option::is_none")]
    since: Option<Date>,
    #[serde(default)]
    unread: bool,
    #[serde(default = "twenty", deserialize_with = "limit")]
    limit: usize,
}

fn inbox() -> String {
    "INBOX".to_owned()
}

fn twenty() -> usize {
    20
}

/// A value of a request, if it is as it has to be: a wrong one is refused before the server hears of it.
fn checked<'de, T: Deserialize<'de>, D: Deserializer<'de>>(from: D, is_right: impl FnOnce(&T) -> bool, otherwise: impl FnOnce() -> String) -> Result<T, D::Error> {
    T::deserialize(from).and_then(|value| if is_right(&value) { Ok(value) } else { Err(D::Error::custom(otherwise())) })
}

/// A line of text that is not empty, as a name and a password are.
fn line<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    checked(from, |text: &String| !text.is_empty() && !text.contains(|c: char| c.is_ascii_control()), || "it is one line of text".to_owned())
}

/// The name of a folder, as the server gave it: in ASCII, also where a person sees other letters.
fn folder<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    checked(from, is_folder, || "a folder is its name as bin/board mail folders lists it".to_owned())
}

fn is_folder(name: &String) -> bool {
    (1..=FOLDER).contains(&name.len()) && name.bytes().all(|b| matches!(b, b' '..=b'~')) && name.trim() == name
}

fn words<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    let is_right = |words: &String| !trim(words).is_empty() && words.chars().count() <= WORDS && !words.contains(is_hidden);
    checked(from, is_right, || format!("the words are one line of at most {WORDS} characters")).map(|words| trim(&words).to_owned())
}

fn since<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Date>, D::Error> {
    checked(from, |text: &String| day(text).is_some(), || "--since is a day, YYYY-MM-DD".to_owned()).map(|text| day(&text))
}

fn as_day<S: Serializer>(since: &Option<Date>, to: S) -> Result<S::Ok, S::Error> {
    since.map(|since| since.to_string()).serialize(to)
}

fn limit<'de, D: Deserializer<'de>>(from: D) -> Result<usize, D::Error> {
    checked(from, |limit| (1..=MOST_MAILS).contains(limit), || format!("--limit is 1 to {MOST_MAILS}"))
}

fn number<'de, D: Deserializer<'de>>(from: D) -> Result<usize, D::Error> {
    checked(from, |number| (1..=MOST_FILES).contains(number), || format!("the number of an attachment is 1 to {MOST_FILES}, as bin/board mail read shows it"))
}

/// Why a question has no answer. What the server said about it goes nowhere: it is a stranger's text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Fail {
    Input,
    Connect,
    Timeout,
    Certificate,
    Tls,
    Auth,
    /// The server is there, but cannot let anybody in now.
    Unavailable,
    /// What it said is not what a server says.
    Protocol,
    TooLarge,
    NoFolder,
    NoMessage,
    /// The folder is not the one that the message's number was given in.
    Changed,
    NoAttachment,
    Damaged,
    FileTooLarge,
    /// The file does not end within what is fetched of a mail.
    MailTooLarge,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Answer {
    Test,
    Folders { folders: Vec<String> },
    List(Mails),
    Search(Mails),
    Read(Box<Mail>),
    Save(Attachment),
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Mails {
    folder: String,
    /// How many there are; `messages` has the newest of them.
    pub found: usize,
    pub messages: Vec<Summary>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Summary {
    id: Id,
    from: String,
    subject: String,
    date: String,
    unread: bool,
    bytes: usize,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Mail {
    #[serde(flatten)]
    summary: Summary,
    folder: String,
    to: String,
    cc: String,
    text: String,
    /// There is more of it than `text` and `attachments` show.
    cut: bool,
    attachments: Vec<Attachment>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Attachment {
    /// As the sender calls it.
    pub name: String,
    r#type: String,
    pub bytes: usize,
}

/// An answer, with the file that goes with one to [`Question::Save`]; or why there is none.
pub type Answered = Result<(Answer, Option<Vec<u8>>), Fail>;

/// What the program said. Whoever speaks with a stranger's server may have been taken over by it, so this is as strict as
/// the program itself is.
pub fn read(said: &[u8]) -> Answered {
    let end = said.iter().position(|&byte| byte == b'\n').unwrap_or(said.len());
    let (line, file) = said.split_at(end);
    let mut line: Map<String, Value> = serde_json::from_slice(line).map_err(|_| Fail::Protocol)?;
    if line.shift_remove("ok") != Some(Value::Bool(true)) {
        return Err(line.get("error").and_then(|why| Fail::deserialize(why).ok()).unwrap_or(Fail::Protocol));
    }
    let answer = Answer::deserialize(Value::Object(line)).map_err(|_| Fail::Protocol)?.shown();
    let file = file.get(1..).map(<[u8]>::to_vec);
    let is_whole = match &answer {
        Answer::Save(Attachment { bytes, .. }) => file.as_ref().is_some_and(|file| file.len() == *bytes),
        _ => file.is_none(),
    };
    if is_whole { Ok((answer, file)) } else { Err(Fail::Protocol) }
}

#[derive(Serialize)]
struct Done {
    ok: bool,
    #[serde(flatten)]
    answer: Answer,
}

/// The program.
pub(crate) fn run(args: &[OsString]) -> ExitCode {
    let answered = if args.is_empty() { request().and_then(|request| answer(&request)) } else { Err(Fail::Input) };
    let (line, file) = match answered {
        Ok((answer, file)) => (serde_json::to_vec(&Done { ok: true, answer: answer.shown() }), file),
        Err(fail) => (serde_json::to_vec(&serde_json::json!({ "ok": false, "error": fail })), None),
    };
    let Ok(mut out) = line else { return ExitCode::FAILURE };
    if let Some(file) = file {
        out.push(b'\n');
        out.extend(file);
    }
    match std::io::stdout().write_all(&out) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}

fn request() -> Result<Request, Fail> {
    let mut said = Vec::new();
    std::io::stdin().take(LARGEST_REQUEST + 1).read_to_end(&mut said).map_err(|_| Fail::Input)?;
    if said.len() as u64 > LARGEST_REQUEST {
        return Err(Fail::Input);
    }
    let request: Request = serde_json::from_slice(&said).map_err(|_| Fail::Input)?;
    if (1..=request.question.longest()).contains(&request.seconds) { Ok(request) } else { Err(Fail::Input) }
}

/// The answer, and the file that goes with it.
fn answer(request: &Request) -> Answered {
    let Request { server, seconds, question } = request;
    // Whatever a mail or a server does to what reads it: no file, a bounded memory, and no more of a processor than
    // the time that it has.
    let limits = [(Resource::Fsize, 0), (Resource::Core, 0), (Resource::Cpu, *seconds + 5), (Resource::As, 512 * MIB as u64)];
    follow::limit(limits).map_err(|_| Fail::Input)?;
    let mut mailbox = Mailbox::open(server, Instant::now() + Duration::from_secs(*seconds))?;
    let answer = question.answer(&mut mailbox)?;
    mailbox.leave();
    Ok(answer)
}

impl Question {
    /// How many seconds an answer to it may take.
    pub const fn longest(&self) -> u64 {
        if matches!(self, Self::Save { .. }) { LONGEST_FOR_A_FILE } else { LONGEST }
    }

    fn answer(&self, mailbox: &mut Mailbox<impl Read + Write>) -> Answered {
        let answer = match self {
            Self::Test => {
                mailbox.folder(&inbox())?;
                Answer::Test
            }
            Self::Folders => Answer::Folders { folders: mailbox.folders()?.collect() },
            Self::List(which) => Answer::List(which.mails(mailbox, None)?),
            Self::Search { words, which } => Answer::Search(which.mails(mailbox, Some(words))?),
            Self::Read { folder, id } => {
                let fetched = mailbox.folder(folder)?.message(*id, READ)?;
                let is_all = fetched.size <= READ;
                Answer::Read(Box::new(Mail::of(&fetched, is_all, folder)))
            }
            Self::Save { folder, id, number } => {
                let fetched = mailbox.folder(folder)?.message(*id, READ_FOR_A_FILE)?;
                // As much came as was asked for: there may be more.
                let is_all = fetched.content.len() < READ_FOR_A_FILE;
                let letter = Letter::read(&fetched.content, is_all);
                let file = match letter.files.get(number - 1) {
                    Some(file) if file.is_whole => file,
                    None if is_all => return Err(Fail::NoAttachment),
                    Some(_) if is_all => return Err(Fail::Damaged),
                    _ => return Err(Fail::MailTooLarge),
                };
                let content = file.content().ok_or(Fail::Damaged)?.into_owned();
                if content.len() > LARGEST_FILE {
                    return Err(Fail::FileTooLarge);
                }
                return Ok((Answer::Save(Attachment { name: file.name().to_owned(), r#type: file.kind(), bytes: content.len() }), Some(content)));
            }
        };
        Ok((answer, None))
    }
}

impl Which {
    fn mails(&self, mailbox: &mut Mailbox<impl Read + Write>, words: Option<&str>) -> Result<Mails, Fail> {
        let mut folder = mailbox.folder(&self.folder)?;
        let found = folder.find(&Search { since: self.since, is_unread: self.unread, words })?;
        let heads = folder.heads(&found[..found.len().min(self.limit)])?;
        let messages = heads.iter().map(|fetched| Summary::of(fetched, &Head::split(&fetched.content).0)).collect();
        Ok(Mails { folder: self.folder.clone(), found: found.len(), messages })
    }
}

impl Summary {
    fn of(fetched: &Fetched, head: &Head<'_>) -> Self {
        Self { id: fetched.id, from: head.from(), subject: head.subject(), date: head.date(), unread: fetched.is_unread, bytes: fetched.size }
    }

    fn show(&mut self) {
        for text in [&mut self.from, &mut self.subject, &mut self.date] {
            *text = flat(text, FIELD);
        }
    }
}

impl Mail {
    fn of(fetched: &Fetched, is_all: bool, folder: &str) -> Self {
        let letter = Letter::read(&fetched.content, is_all);
        let attachments = letter.files.iter().map(|file| Attachment { name: file.name().to_owned(), r#type: file.kind(), bytes: file.size() });
        Self {
            summary: Summary::of(fetched, &letter.head),
            folder: folder.to_owned(),
            to: letter.head.to(),
            cc: letter.head.cc(),
            text: letter.text(),
            cut: !is_all,
            attachments: attachments.collect(),
        }
    }
}

impl Answer {
    /// The same, as it may be shown: without any character that does not show, and no longer than somebody reads.
    fn shown(mut self) -> Self {
        match &mut self {
            Self::Test => {}
            Self::Folders { folders } => {
                let mut shown: Vec<String> = Vec::new();
                for name in folders.iter().map(|name| flat(name, FOLDER)).filter(is_folder) {
                    if shown.len() < MOST_FOLDERS && !shown.contains(&name) {
                        shown.push(name);
                    }
                }
                *folders = shown;
            }
            Self::List(mails) | Self::Search(mails) => {
                mails.folder = flat(&mails.folder, FOLDER);
                mails.messages.truncate(MOST_MAILS);
                mails.messages.iter_mut().for_each(Summary::show);
            }
            Self::Read(mail) => {
                mail.summary.show();
                mail.folder = flat(&mail.folder, FOLDER);
                for text in [&mut mail.to, &mut mail.cc] {
                    *text = flat(text, FIELD);
                }
                let (text, is_long) = lines(&mail.text);
                (mail.text, mail.cut) = (text, mail.cut || is_long);
                mail.attachments.truncate(MOST_FILES);
                for Attachment { name, r#type, .. } in &mut mail.attachments {
                    (*name, *r#type) = (flat(name, FILE), flat(r#type, FILE));
                    if name.is_empty() {
                        "(no name)".clone_into(name);
                    }
                }
            }
            Self::Save(Attachment { name, r#type, .. }) => (*name, *r#type) = (flat(name, FIELD), flat(r#type, FILE)),
        }
        self
    }
}

/// A stranger's text on one line, without any character that does not show, and cut.
fn flat(text: &str, most: usize) -> String {
    let line = spaced(text, |c| matches!(c, '\r' | '\n' | '\t'));
    let line: String = line.chars().filter(|&c| !is_hidden(c)).collect();
    first(trim(&line), most).to_owned()
}

/// A stranger's text with its lines: without any character that does not show, no more than one empty line at a
/// time, and cut, with whether it was.
fn lines(text: &str) -> (String, bool) {
    let text: String = text.replace("\r\n", "\n").replace('\r', "\n").replace('\t', " ").chars().filter(|&c| c == '\n' || !is_hidden(c)).collect();
    let mut out = String::with_capacity(text.len());
    let mut empty = 0;
    for line in text.split('\n').map(|line| line.trim_end_matches([' ', '\u{a0}'])) {
        empty = if line.is_empty() { empty + 1 } else { 0 };
        if empty < 2 {
            out.push_str(line);
            out.push('\n');
        }
    }
    let whole = trim(&out);
    let cut = first(whole, TEXT);
    (cut.to_owned(), cut.len() < whole.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_taken(more: &str) -> bool {
        let request = format!(r#"{{"address": "203.0.113.5", "port": 993, "host": "imap.example.org", "user": "bob", "password": "p w", "seconds": 30, {more}}}"#);
        serde_json::from_str::<Request>(&request).is_ok()
    }

    #[test]
    fn a_question_that_is_not_one_is_refused_before_the_server_hears_of_it() {
        for good in [
            r#""op": "test""#,
            r#""op": "list""#,
            r#""op": "list", "folder": "Work &AOk-", "since": "2026-12-24", "unread": true, "limit": 50"#,
            r#""op": "search", "words": "Grüße""#,
            r#""op": "read", "id": "4711-15""#,
            r#""op": "save", "id": "4711-15", "number": 20"#,
        ] {
            assert!(is_taken(good), "{good}");
        }
        for bad in [
            r#""op": "delete""#,
            r#""op": "test", "user": "bob\r\nT2 DELETE INBOX""#,
            r#""op": "list", "folder": "Grüße""#,
            r#""op": "list", "folder": " INBOX""#,
            r#""op": "list", "since": "2026-02-30""#,
            r#""op": "list", "limit": 51"#,
            r#""op": "search", "words": "a\u0000""#,
            r#""op": "search""#,
            r#""op": "read", "id": "4711""#,
            r#""op": "read", "id": "4711-99999999999""#,
            r#""op": "save", "id": "4711-15", "number": 0"#,
        ] {
            assert!(!is_taken(bad), "{bad}");
        }
    }

    #[test]
    fn whoever_asks_wrongly_is_told_what_would_be_right() {
        for (asked, why) in [
            (r#"{ "op": "list", "folder": "Grüße" }"#, "a folder is its name as bin/board mail folders lists it"),
            (r#"{ "op": "search", "words": "x", "since": "yesterday" }"#, "--since is a day, YYYY-MM-DD"),
            (r#"{ "op": "list", "limit": 0 }"#, "--limit is 1 to 50"),
            (r#"{ "op": "search", "words": " " }"#, "the words are one line of at most 200 characters"),
            (r#"{ "op": "read", "id": "4711" }"#, "an id is as bin/board mail list shows it, such as 4711-12"),
            (r#"{ "op": "save", "id": "1-2", "number": 21 }"#, "the number of an attachment is 1 to 20, as bin/board mail read shows it"),
        ] {
            assert_eq!(serde_json::from_value::<Question>(serde_json::from_str(asked).unwrap()).unwrap_err().to_string(), why);
        }
        // It goes on as it was understood, and nothing beside it does.
        let asked = serde_json::json!({ "op": "search", "words": " Plan ", "since": "2026-12-24", "ca": "/files/mine.pem" });
        let goes_on = serde_json::to_value(serde_json::from_value::<Question>(asked).unwrap()).unwrap();
        assert_eq!(goes_on, serde_json::json!({ "op": "search", "words": "Plan", "folder": "INBOX", "since": "2026-12-24", "unread": false, "limit": 20 }));
    }

    #[test]
    fn what_the_program_says_is_not_believed_as_it_is() {
        let said = |line: &str| read(line.as_bytes()).map(|(answer, file)| (serde_json::to_value(answer).unwrap(), file));
        let mail = |id: &str, subject: &str| serde_json::json!({ "id": id, "from": "a", "subject": subject, "date": "b", "unread": true, "bytes": 1 });
        let list = |messages: Vec<Value>| serde_json::json!({ "ok": true, "op": "list", "folder": "INBOX", "found": 70, "messages": messages }).to_string();
        let (answer, _) = said(&list(vec![mail("1-2", "one\u{202e}\ntwo"); 60])).unwrap();
        assert_eq!((answer["messages"].as_array().unwrap().len(), &answer["messages"][0]["subject"]), (MOST_MAILS, &"one two".into()));
        assert_eq!(said(r#"{"ok":true,"op":"folders","folders":["INBOX","INBOX"," x","Grüße"]}"#).unwrap().0["folders"], serde_json::json!(["INBOX", "x"]));
        assert_eq!(said("{\"ok\":true,\"op\":\"save\",\"name\":\"a\",\"type\":\"b\",\"bytes\":3}\na\nb").unwrap().1.unwrap(), b"a\nb");
        assert_eq!(said(r#"{"ok":false,"error":"auth"}"#).unwrap_err(), Fail::Auth);
        for bad in [
            String::new(),
            list(vec![mail("x", "s")]),
            "{\"ok\":true,\"op\":\"test\"}\nmore".to_owned(),
            "{\"ok\":true,\"op\":\"save\",\"name\":\"a\",\"type\":\"b\",\"bytes\":3}\nab".to_owned(),
            r#"{"ok":false,"error":"<b>"}"#.to_owned(),
        ] {
            assert_eq!(said(&bad).unwrap_err(), Fail::Protocol, "{bad}");
        }
    }

    #[test]
    fn a_strangers_text_is_shown_without_what_does_not_show() {
        assert_eq!(flat(" Hi\r\n\tBcc: all\u{1b}[31m\u{202e}evil ", 100), "Hi Bcc: all[31mevil");
        assert_eq!(flat("ab cd", 3), "ab ");
        assert_eq!(lines("\r\none \u{a0}\r\n\r\n\r\n\r\ntwo\u{200b}\rthree\u{7}\n"), ("one\n\ntwo\nthree".to_owned(), false));
        assert_eq!(lines(&"é".repeat(TEXT + 1)), ("é".repeat(TEXT), true));
    }
}
