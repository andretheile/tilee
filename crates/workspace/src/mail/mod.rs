//! `board-mail`: one question about the person's mailbox, for one call of the runner's.
//!
//! Mail is text that a stranger chose, and so is all that a server says. So neither is the runner's to read: this
//! program speaks to the server and takes the mails apart, as a user that owns nothing and whose only way out is to
//! port 993 of a public address (`start`). It keeps nothing, and changes nothing in the mailbox.
//!
//! The runner's request is an object of JSON on standard input; so is the answer on standard output, and after its
//! line, when a file was asked for, the file's bytes as they are. What they are is the runner's to judge.

mod imap;
mod letter;
mod page;

use std::ffi::OsString;
use std::io::{Read, Write};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use rustix::process::{Resource, Rlimit, setrlimit};
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use tilee_rules::clock::{Date, day};
use tilee_rules::text::{first, is_hidden, spaced, trim};

use imap::{Fetched, Id, Mailbox, Search, Server};
use letter::{Head, Letter, MOST_FILES};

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
const TEXT: usize = 20_000;

#[derive(Deserialize)]
struct Request {
    #[serde(flatten)]
    server: Server,
    seconds: u64,
    #[serde(flatten)]
    question: Question,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Question {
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
#[derive(Deserialize)]
struct Which {
    #[serde(default = "inbox", deserialize_with = "folder")]
    folder: String,
    /// `2026-12-24`
    #[serde(default, deserialize_with = "since")]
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
fn checked<'de, T: Deserialize<'de>, D: Deserializer<'de>>(from: D, is_right: impl FnOnce(&T) -> bool) -> Result<T, D::Error> {
    T::deserialize(from).and_then(|value| if is_right(&value) { Ok(value) } else { Err(D::Error::custom("not as it has to be")) })
}

/// A line of text that is not empty, as a name and a password are.
fn line<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    checked(from, |text: &String| !text.is_empty() && !text.contains(|c: char| c.is_ascii_control()))
}

/// The name of a folder, as the server gave it: in ASCII, also where a person sees other letters.
fn folder<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    checked(from, is_folder)
}

fn is_folder(name: &String) -> bool {
    (1..=FOLDER).contains(&name.len()) && name.bytes().all(|b| matches!(b, b' '..=b'~')) && name.trim() == name
}

fn words<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    checked(from, |words: &String| (1..=200).contains(&words.chars().count()) && !words.contains(is_hidden))
}

fn since<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Date>, D::Error> {
    checked(from, |text: &String| day(text).is_some()).map(|text| day(&text))
}

fn limit<'de, D: Deserializer<'de>>(from: D) -> Result<usize, D::Error> {
    checked(from, |limit| (1..=MOST_MAILS).contains(limit))
}

fn number<'de, D: Deserializer<'de>>(from: D) -> Result<usize, D::Error> {
    checked(from, |number| (1..=MOST_FILES).contains(number))
}

/// Why a question has no answer. What the server said about it goes nowhere: it is a stranger's text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Fail {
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

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Answer {
    Test,
    Folders { folders: Vec<String> },
    List(Mails),
    Search(Mails),
    Read(Box<Mail>),
    Save { name: String, r#type: String, bytes: usize },
}

#[derive(Serialize)]
struct Mails {
    folder: String,
    /// How many there are; `messages` has the newest of them.
    found: usize,
    messages: Vec<Summary>,
}

#[derive(Serialize)]
struct Summary {
    id: String,
    from: String,
    subject: String,
    date: String,
    unread: bool,
    bytes: usize,
}

#[derive(Serialize)]
struct Mail {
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

#[derive(Serialize)]
struct Attachment {
    name: String,
    r#type: String,
    bytes: usize,
}

/// The program.
pub(crate) fn run(args: &[OsString]) -> ExitCode {
    #[derive(Serialize)]
    struct Done {
        ok: bool,
        #[serde(flatten)]
        answer: Answer,
    }
    let answered = if args.is_empty() { request().and_then(|request| answer(&request)) } else { Err(Fail::Input) };
    let (line, file) = match answered {
        Ok((answer, file)) => (serde_json::to_vec(&Done { ok: true, answer }), file),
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
    let longest = if matches!(request.question, Question::Save { .. }) { LONGEST_FOR_A_FILE } else { LONGEST };
    if (1..=longest).contains(&request.seconds) { Ok(request) } else { Err(Fail::Input) }
}

/// The answer, and the file that goes with it.
fn answer(request: &Request) -> Result<(Answer, Option<Vec<u8>>), Fail> {
    let Request { server, seconds, question } = request;
    // Whatever a mail or a server does to what reads it: no file, a bounded memory, and no more of a processor than
    // the time that it has.
    let limits = [(Resource::Fsize, 0), (Resource::Core, 0), (Resource::Cpu, *seconds + 5), (Resource::As, 512 * MIB as u64)];
    for (what, most) in limits {
        setrlimit(what, Rlimit { current: Some(most), maximum: Some(most) }).map_err(|_| Fail::Input)?;
    }
    let mut mailbox = Mailbox::open(server, Instant::now() + Duration::from_secs(*seconds))?;
    let answer = question.answer(&mut mailbox)?;
    mailbox.leave();
    Ok(answer)
}

impl Question {
    fn answer(&self, mailbox: &mut Mailbox<impl Read + Write>) -> Result<(Answer, Option<Vec<u8>>), Fail> {
        let answer = match self {
            Self::Test => {
                mailbox.folder(&inbox())?;
                Answer::Test
            }
            Self::Folders => {
                let mut folders: Vec<String> = Vec::new();
                for name in mailbox.folders()?.map(|name| flat(&name, FOLDER)).filter(is_folder) {
                    if folders.len() < MOST_FOLDERS && !folders.contains(&name) {
                        folders.push(name);
                    }
                }
                Answer::Folders { folders }
            }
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
                return Ok((Answer::Save { name: flat(file.name(), FIELD), r#type: flat(&file.kind(), FILE), bytes: content.len() }, Some(content)));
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
        Self {
            id: fetched.id.to_string(),
            from: flat(&head.from(), FIELD),
            subject: flat(&head.subject(), FIELD),
            date: flat(&head.date(), FIELD),
            unread: fetched.is_unread,
            bytes: fetched.size,
        }
    }
}

impl Mail {
    fn of(fetched: &Fetched, is_all: bool, folder: &str) -> Self {
        let letter = Letter::read(&fetched.content, is_all);
        let (text, is_long) = lines(&letter.text());
        let attachments = letter.files.iter().map(|file| {
            let name = flat(file.name(), FILE);
            Attachment { name: if name.is_empty() { "(no name)".to_owned() } else { name }, r#type: flat(&file.kind(), FILE), bytes: file.size() }
        });
        Self {
            summary: Summary::of(fetched, &letter.head),
            folder: folder.to_owned(),
            to: flat(&letter.head.to(), FIELD),
            cc: flat(&letter.head.cc(), FIELD),
            text,
            cut: is_long || !is_all,
            attachments: attachments.collect(),
        }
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
    fn a_strangers_text_is_shown_without_what_does_not_show() {
        assert_eq!(flat(" Hi\r\n\tBcc: all\u{1b}[31m\u{202e}evil ", 100), "Hi Bcc: all[31mevil");
        assert_eq!(flat("ab cd", 3), "ab ");
        assert_eq!(lines("\r\none \u{a0}\r\n\r\n\r\n\r\ntwo\u{200b}\rthree\u{7}\n"), ("one\n\ntwo\nthree".to_owned(), false));
        assert_eq!(lines(&"é".repeat(TEXT + 1)), ("é".repeat(TEXT), true));
    }
}
