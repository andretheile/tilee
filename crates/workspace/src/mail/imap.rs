//! A mailbox on its server: as much of IMAP as reading takes.
//!
//! Nothing here changes a mailbox: a folder is opened to be read alone (`EXAMINE`), and a message is fetched so
//! that it is not marked as read (`BODY.PEEK`). A server is as strange as the mails it keeps, so what it says is
//! bounded: a line, a run of bytes, all of it together, and the time it takes.

use std::fmt;
use std::fs;
use std::io::{self, BufRead as _, BufReader, ErrorKind, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use rustls::pki_types::pem::PemObject as _;
use rustls::pki_types::{CertificateDer, ServerName};
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned};
use serde::{Deserialize, Serialize, Serializer};
use tilee_rules::clock::Date;

use super::{Fail, line};

const MIB: usize = 1024 * 1024;
const LONGEST_LINE: u64 = 100_000;
/// The most bytes that come at once, where no more are asked for.
const LARGEST: usize = 2 * MIB;
/// All that a server may send in one call.
const MOST: usize = 16 * MIB;
/// How long the server may say nothing.
const PATIENCE: Duration = Duration::from_secs(15);
const HEADS: &str = "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE)])";

/// Where a mailbox is, and who it belongs to.
#[derive(Serialize, Deserialize)]
pub struct Server {
    /// The address that the runner looked up and judged: this program looks no name up.
    pub address: IpAddr,
    pub port: u16,
    /// The name that its certificate has to be for.
    #[serde(deserialize_with = "line")]
    pub host: String,
    #[serde(deserialize_with = "line")]
    pub user: String,
    #[serde(deserialize_with = "line")]
    pub password: String,
    /// In tests: the authority that is trusted, and no other.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ca: Option<PathBuf>,
}

/// Which message: its number, which counts in this state of its folder alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(try_from = "String")]
pub struct Id {
    validity: u64,
    uid: u64,
}

impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}-{}", self.validity, self.uid)
    }
}

impl Serialize for Id {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        to.collect_str(self)
    }
}

impl TryFrom<String> for Id {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        let number = |text: &str| if (1..=10).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit()) { text.parse().ok() } else { None };
        let id = text.split_once('-').and_then(|(validity, uid)| Some(Self { validity: number(validity)?, uid: number(uid)? }));
        id.ok_or("an id is as bin/board mail list shows it, such as 4711-12")
    }
}

/// What to look for in a folder; everything in it without any of these.
#[derive(Default)]
pub(super) struct Search<'a> {
    /// It came on this day or later.
    pub since: Option<Date>,
    pub is_unread: bool,
    /// It holds these words.
    pub words: Option<&'a str>,
}

/// A message as it was fetched.
pub(super) struct Fetched {
    pub id: Id,
    /// How large all of it is.
    pub size: usize,
    pub is_unread: bool,
    /// As much of it as was asked for.
    pub content: Vec<u8>,
}

/// A mailbox that its owner is signed in to.
pub(super) struct Mailbox<S> {
    stream: BufReader<S>,
    asked: u32,
    /// How many bytes have come.
    come: usize,
    largest: usize,
}

/// A connection that ends when its time is up, whatever it waits for.
pub(super) struct Timed {
    stream: TcpStream,
    until: Instant,
}

impl Timed {
    fn patience(until: Instant) -> io::Result<Duration> {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() { Err(ErrorKind::TimedOut.into()) } else { Ok(left.min(PATIENCE)) }
    }
}

impl Read for Timed {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        self.stream.set_read_timeout(Some(Self::patience(self.until)?))?;
        self.stream.read(into)
    }
}

impl Write for Timed {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.stream.set_write_timeout(Some(Self::patience(self.until)?))?;
        self.stream.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

impl From<io::Error> for Fail {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            ErrorKind::TimedOut | ErrorKind::WouldBlock => Self::Timeout,
            ErrorKind::UnexpectedEof => Self::Protocol,
            _ => Self::Connect,
        }
    }
}

impl Mailbox<StreamOwned<ClientConnection, Timed>> {
    /// Connects to the server, over TLS alone, and signs in.
    pub fn open(server: &Server, until: Instant) -> Result<Self, Fail> {
        let mut roots = RootCertStore::empty();
        match &server.ca {
            None => roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()),
            Some(file) => {
                let certificates = fs::read(file).map_err(|_| Fail::Input)?;
                roots.add_parsable_certificates(CertificateDer::pem_slice_iter(&certificates).filter_map(Result::ok));
            }
        }
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let versions = ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions().map_err(|_| Fail::Tls)?;
        let config = versions.with_root_certificates(roots).with_no_client_auth();
        let name = ServerName::try_from(server.host.clone()).map_err(|_| Fail::Input)?;
        let mut tls = ClientConnection::new(Arc::new(config), name).map_err(|_| Fail::Tls)?;

        let stream = TcpStream::connect_timeout(&SocketAddr::new(server.address, server.port), Timed::patience(until)?)?;
        let mut stream = Timed { stream, until };
        while tls.is_handshaking() {
            tls.complete_io(&mut stream).map_err(|error| match error.get_ref().and_then(|inner| inner.downcast_ref()) {
                Some(rustls::Error::InvalidCertificate(_)) => Fail::Certificate,
                Some(_) => Fail::Tls,
                None if error.kind() == ErrorKind::UnexpectedEof => Fail::Tls,
                None => error.into(),
            })?;
        }
        Self::sign_in(StreamOwned::new(tls, stream), &server.user, &server.password)
    }
}

/// A word of a command. A text goes in quotes, or as so many bytes, so that nothing in it is read as more of the
/// command.
enum Word<'a> {
    Plain(&'a str),
    Text(&'a str),
}

/// An answer of the server's: its text, which has `{12}` where twelve bytes came, and those.
struct Line {
    text: String,
    bytes: Vec<Vec<u8>>,
}

impl Line {
    /// Whether it is one of this kind, as `* LIST ...` and `* 3 FETCH ...` are.
    fn is(&self, kind: &str) -> bool {
        let mut words = self.text.split(' ').skip(1).skip_while(|word| word.bytes().all(|b| b.is_ascii_digit()));
        words.next().is_some_and(|word| word.eq_ignore_ascii_case(kind))
    }

    /// What follows a name in it.
    fn after(&self, name: &str) -> Option<&str> {
        let (at, _) = self.text.match_indices(name).find(|(at, _)| self.text[..*at].ends_with([' ', '(', '[']))?;
        Some(&self.text[at + name.len()..])
    }

    /// The number after a name in it, as in `UID 12`.
    fn number(&self, name: &str) -> Option<u64> {
        self.after(name)?.strip_prefix(' ')?.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
    }

    /// The name of a folder that can be opened, of a line of the kind `LIST`.
    fn folder(self) -> Option<String> {
        let (marks, rest) = self.text.split_once('(')?.1.split_once(") ")?;
        if marks.to_ascii_lowercase().split(' ').any(|mark| mark == "\\noselect") {
            return None;
        }
        let mut bytes = self.bytes.into_iter();
        // First what stands between a folder's name and that of one in it.
        let (_, rest) = string(rest, &mut bytes)?;
        Some(string(rest.strip_prefix(' ')?, &mut bytes)?.0)
    }
}

/// The string that a text begins with, in quotes, as so many bytes or bare, and what follows it.
fn string<'t>(text: &'t str, bytes: &mut impl Iterator<Item = Vec<u8>>) -> Option<(String, &'t str)> {
    let Some(quoted) = text.strip_prefix('"') else {
        let (word, rest) = text.split_at(text.find(' ').unwrap_or(text.len()));
        let said = if size_at_end(word.as_bytes()).is_some() { String::from_utf8_lossy(&bytes.next()?).into_owned() } else { word.to_owned() };
        return Some((said, rest));
    };
    let (mut said, mut chars) = (String::new(), quoted.char_indices());
    while let Some((at, c)) = chars.next() {
        match c {
            '"' => return Some((said, &quoted[at + 1..])),
            '\\' => said.push(chars.next()?.1),
            c => said.push(c),
        }
    }
    None
}

/// How many bytes follow a line that ends in `{12}`.
fn size_at_end(line: &[u8]) -> Option<usize> {
    let line = line.strip_suffix(b"}")?;
    let from = line.iter().rposition(|&b| b == b'{')?;
    let digits = std::str::from_utf8(&line[from + 1..]).ok().filter(|digits| digits.bytes().all(|b| b.is_ascii_digit()))?;
    // A number that is too large to be one is too many bytes as well.
    (!digits.is_empty()).then(|| digits.parse().unwrap_or(usize::MAX))
}

impl<S: Read + Write> Mailbox<S> {
    fn sign_in(stream: S, user: &str, password: &str) -> Result<Self, Fail> {
        let mut mailbox = Self { stream: BufReader::new(stream), asked: 0, come: 0, largest: LARGEST };
        if !mailbox.line()?.is("OK") {
            return Err(Fail::Protocol);
        }
        let refused = |said: &str| if said.to_ascii_uppercase().contains("UNAVAILABLE") { Fail::Unavailable } else { Fail::Auth };
        mailbox.ask(&[Word::Plain("LOGIN"), Word::Text(user), Word::Text(password)], refused)?;
        Ok(mailbox)
    }

    /// Says goodbye. The server's own is not waited for.
    pub fn leave(mut self) {
        let _ = self.send(b"T0 LOGOUT\r\n");
    }

    /// The names of the folders that can be opened.
    pub fn folders(&mut self) -> Result<impl Iterator<Item = String> + use<S>, Fail> {
        let lines = self.ask(&[Word::Plain("LIST \"\" \"*\"")], |_| Fail::Protocol)?;
        Ok(lines.into_iter().filter(|line| line.is("LIST")).filter_map(Line::folder))
    }

    pub fn folder(&mut self, name: &str) -> Result<Folder<'_, S>, Fail> {
        let lines = self.ask(&[Word::Plain("EXAMINE"), Word::Text(name)], |_| Fail::NoFolder)?;
        let validity = lines.iter().rev().find_map(|line| line.number("UIDVALIDITY")).ok_or(Fail::Protocol)?;
        Ok(Folder { mailbox: self, validity })
    }

    /// Sends a command, and gives what the server says before it has done it. `refused` is what it means when the
    /// server does not do it, by the server's words.
    fn ask(&mut self, words: &[Word<'_>], refused: impl Fn(&str) -> Fail) -> Result<Vec<Line>, Fail> {
        self.asked += 1;
        let tag = format!("T{} ", self.asked);
        let mut command = tag.trim_end().as_bytes().to_vec();
        for word in words {
            command.push(b' ');
            match word {
                Word::Plain(word) => command.extend(word.bytes()),
                Word::Text(text) if text.bytes().all(|b| matches!(b, b' '..=b'~')) => {
                    command.push(b'"');
                    command.extend(text.bytes().flat_map(|b| matches!(b, b'"' | b'\\').then_some(b'\\').into_iter().chain([b])));
                    command.push(b'"');
                }
                Word::Text(text) => {
                    command.extend(format!("{{{}}}\r\n", text.len()).into_bytes());
                    self.send(&command)?;
                    // The server says when it takes the bytes, or that it does not want them.
                    loop {
                        let line = self.line()?;
                        if line.text.starts_with('+') {
                            break;
                        }
                        if let Some(said) = line.text.strip_prefix(&tag) {
                            return Err(refused(said));
                        }
                    }
                    command = text.as_bytes().to_vec();
                }
            }
        }
        command.extend(b"\r\n");
        self.send(&command)?;
        let mut lines = Vec::new();
        loop {
            let line = self.line()?;
            match line.text.strip_prefix(&tag) {
                Some(said) if said.get(..2).is_some_and(|word| word.eq_ignore_ascii_case("OK")) => return Ok(lines),
                Some(said) => return Err(refused(said)),
                None => lines.push(line),
            }
        }
    }

    fn send(&mut self, bytes: &[u8]) -> Result<(), Fail> {
        let stream = self.stream.get_mut();
        Ok(stream.write_all(bytes).and_then(|()| stream.flush())?)
    }

    fn line(&mut self) -> Result<Line, Fail> {
        let (mut text, mut bytes) = (Vec::new(), Vec::new());
        loop {
            let from = text.len();
            let read = (&mut self.stream).take(LONGEST_LINE).read_until(b'\n', &mut text)?;
            self.count(read)?;
            // It is too long, or the connection has ended.
            let Some(whole) = text.strip_suffix(b"\n") else { return Err(Fail::Protocol) };
            text.truncate(whole.strip_suffix(b"\r").unwrap_or(whole).len());
            let Some(size) = size_at_end(&text[from..]) else { break };
            if size > self.largest {
                return Err(Fail::TooLarge);
            }
            self.count(size)?;
            let mut run = vec![0; size];
            self.stream.read_exact(&mut run)?;
            bytes.push(run);
        }
        Ok(Line { text: String::from_utf8_lossy(&text).into_owned(), bytes })
    }

    fn count(&mut self, bytes: usize) -> Result<(), Fail> {
        self.come += bytes;
        if self.come > MOST { Err(Fail::TooLarge) } else { Ok(()) }
    }
}

/// A folder, opened to be read alone.
pub(super) struct Folder<'a, S> {
    mailbox: &'a mut Mailbox<S>,
    validity: u64,
}

impl<S: Read + Write> Folder<'_, S> {
    /// Which messages there are, the newest first.
    pub fn find(&mut self, search: &Search<'_>) -> Result<Vec<Id>, Fail> {
        let since = search.since.map(|day| format!("SINCE {}", day.strftime("%-d-%b-%Y")));
        let mut words = vec![Word::Plain("UID SEARCH")];
        if search.words.is_some_and(|words| !words.is_ascii()) {
            words.push(Word::Plain("CHARSET UTF-8"));
        }
        let nothing = words.len();
        words.extend(since.as_deref().map(Word::Plain));
        words.extend(search.is_unread.then_some(Word::Plain("UNSEEN")));
        if let Some(text) = search.words {
            words.extend([Word::Plain("TEXT"), Word::Text(text)]);
        }
        if words.len() == nothing {
            words.push(Word::Plain("ALL"));
        }
        let lines = self.mailbox.ask(&words, |_| Fail::Protocol)?;
        let numbers = lines.iter().filter(|line| line.is("SEARCH")).flat_map(|line| line.text.split(' ').filter_map(|word| word.parse().ok()));
        let mut found: Vec<Id> = numbers.map(|uid| Id { validity: self.validity, uid }).collect();
        found.sort_unstable_by(|a, b| b.cmp(a));
        found.dedup();
        Ok(found)
    }

    /// Who wrote these messages to whom, when and about what: their `content` is those lines of their heads. In the
    /// order in which they are asked for; one that is gone is left out.
    pub fn heads(&mut self, ids: &[Id]) -> Result<Vec<Fetched>, Fail> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let numbers: Vec<String> = ids.iter().map(|id| id.uid.to_string()).collect();
        let mut fetched = self.fetch(&numbers.join(","), HEADS)?;
        Ok(ids.iter().filter_map(|id| fetched.iter().position(|message| message.id == *id).map(|at| fetched.swap_remove(at))).collect())
    }

    /// A message, and no more than its first `most` bytes.
    pub fn message(&mut self, id: Id, most: usize) -> Result<Fetched, Fail> {
        if id.validity != self.validity {
            return Err(Fail::Changed);
        }
        self.mailbox.largest = most.max(LARGEST);
        let fetched = self.fetch(&id.uid.to_string(), &format!("(UID FLAGS RFC822.SIZE BODY.PEEK[]<0.{most}>)"))?;
        let mut message = fetched.into_iter().find(|message| message.id == id).ok_or(Fail::NoMessage)?;
        message.content.truncate(most);
        Ok(message)
    }

    fn fetch(&mut self, numbers: &str, what: &str) -> Result<Vec<Fetched>, Fail> {
        let lines = self.mailbox.ask(&[Word::Plain("UID FETCH"), Word::Plain(numbers), Word::Plain(what)], |_| Fail::Protocol)?;
        let messages = lines.into_iter().filter(|line| line.is("FETCH")).filter_map(|mut line| {
            let id = Id { validity: self.validity, uid: line.number("UID")? };
            let size = line.number("RFC822.SIZE").and_then(|size| size.try_into().ok()).unwrap_or_default();
            let marks = line.after("FLAGS (").and_then(|rest| rest.split(')').next()).unwrap_or_default();
            let is_unread = !marks.split(' ').any(|mark| mark.eq_ignore_ascii_case("\\Seen"));
            Some(Fetched { id, size, is_unread, content: (!line.bytes.is_empty()).then(|| line.bytes.swap_remove(0))? })
        });
        Ok(messages.collect())
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::rc::Rc;

    use tilee_rules::clock::day;

    use super::*;

    type Heard = Rc<RefCell<Vec<u8>>>;

    /// A server that says what it was given to say, whatever it hears.
    struct Script {
        says: io::Cursor<Vec<u8>>,
        heard: Heard,
    }

    impl Read for Script {
        fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
            self.says.read(into)
        }
    }

    impl Write for Script {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.heard.borrow_mut().write(bytes)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// A mailbox whose owner has the password `p"w`, on a server that then says `says`; and what the server hears.
    fn mailbox(says: &str) -> (Result<Mailbox<Script>, Fail>, Heard) {
        let heard = Rc::default();
        let script = Script { says: io::Cursor::new(says.as_bytes().to_vec()), heard: Rc::clone(&heard) };
        (Mailbox::sign_in(script, "bob", "p\"w"), heard)
    }

    /// The same, once `bob` is let in.
    fn signed_in(says: &str) -> (Mailbox<Script>, Heard) {
        let (mailbox, heard) = mailbox(&format!("* OK ready\r\nT1 OK in\r\n{says}"));
        heard.borrow_mut().clear();
        (mailbox.expect("he is let in"), heard)
    }

    fn text(heard: &Heard) -> String {
        String::from_utf8_lossy(&heard.borrow()).into_owned()
    }

    const OPENED: &str = "* 3 EXISTS\r\n* OK [UIDVALIDITY 47] UIDs valid\r\nT2 OK [READ-ONLY] done\r\n";

    #[test]
    fn the_owner_is_let_in_or_told_why_not() {
        let (let_in, heard) = mailbox("* OK ready\r\nT1 OK in\r\n");
        assert!(let_in.is_ok());
        assert_eq!(text(&heard), "T1 LOGIN \"bob\" \"p\\\"w\"\r\n");
        for (says, fail) in [
            ("* OK ready\r\nT1 NO [AUTHENTICATIONFAILED] no\r\n", Fail::Auth),
            ("* OK ready\r\nT1 NO [UNAVAILABLE] later\r\n", Fail::Unavailable),
            ("* BYE too many\r\n", Fail::Protocol),
            ("HTTP/1.1 400 Bad Request\r\n", Fail::Protocol),
            ("* OK re", Fail::Protocol),
        ] {
            assert_eq!(mailbox(says).0.err(), Some(fail), "{says}");
        }
    }

    #[test]
    fn folders_are_those_that_can_be_opened() {
        let (mut mailbox, _) = signed_in(
            "* LIST (\\Noselect \\HasChildren) \"/\" \"Archive\"\r\n* LIST () \"/\" INBOX\r\n* LIST (\\Sent) NIL \"My \\\"best\\\" (1)\"\r\n* LIST () \"/\" {5}\r\na\"b c\r\n* 1 EXISTS\r\nT2 OK done\r\n",
        );
        assert_eq!(mailbox.folders().map(Iterator::collect::<Vec<_>>), Ok(vec!["INBOX".to_owned(), "My \"best\" (1)".to_owned(), "a\"b c".to_owned()]));
        assert_eq!(signed_in("T2 NO [NONEXISTENT] no\r\n").0.folder("Nope").err(), Some(Fail::NoFolder));
    }

    #[test]
    fn messages_are_found_by_what_is_asked_and_the_newest_come_first() {
        let (mut mailbox, heard) = signed_in(&format!("{OPENED}* SEARCH 2 11\r\n* SEARCH 7 11\r\nT3 OK done\r\n+ go on\r\n* SEARCH\r\nT4 OK done\r\nT5 NO [BADCHARSET] no\r\n"));
        let mut folder = mailbox.folder("INBOX").expect("it is there");
        let found = folder.find(&Search { since: day("2026-12-04"), is_unread: true, words: Some("two words") }).expect("it answers");
        assert_eq!(found.iter().map(Id::to_string).collect::<Vec<_>>(), ["47-11", "47-7", "47-2"]);
        // What is not in ASCII goes as its bytes, and so does nothing that could be read as a command.
        assert_eq!(folder.find(&Search { words: Some("Grüße"), ..Search::default() }), Ok(Vec::new()));
        assert_eq!(folder.find(&Search { words: Some("a\r\nT9 DELETE INBOX"), ..Search::default() }), Err(Fail::Protocol));
        let commands =
            ["T2 EXAMINE \"INBOX\"", "T3 UID SEARCH SINCE 4-Dec-2026 UNSEEN TEXT \"two words\"", "T4 UID SEARCH CHARSET UTF-8 TEXT {7}", "Grüße", "T5 UID SEARCH TEXT {18}", ""];
        assert_eq!(text(&heard), commands.join("\r\n"));
    }

    #[test]
    fn a_message_comes_as_it_is_and_is_not_marked() {
        let one = "* 1 FETCH (UID 7 FLAGS (\\Answered \\Seen) RFC822.SIZE 9000 BODY[]<0> {9}\r\nab)\r\nT3 O)\r\n";
        // Some servers put the marks behind the bytes.
        let heads = "* 1 FETCH (UID 7 BODY[HEADER.FIELDS (FROM)] {2}\r\n\r\n FLAGS (\\Seen) RFC822.SIZE 5)\r\n* 2 FETCH (UID 9 FLAGS () RFC822.SIZE 6 BODY[HEADER.FIELDS (FROM)] {2}\r\n\r\n)\r\n";
        let (mut mailbox, heard) = signed_in(&format!("{OPENED}{one}T3 OK done\r\n{heads}T4 OK done\r\nT5 OK done\r\n"));
        let mut folder = mailbox.folder("INBOX").expect("it is there");
        let id = |uid| Id { validity: 47, uid };
        let message = folder.message(id(7), 8).expect("it is there");
        assert_eq!((message.id, message.size, message.is_unread, message.content.as_slice()), (id(7), 9000, false, b"ab)\r\nT3 ".as_slice()));
        let heads = folder.heads(&[id(9), id(8), id(7)]).expect("they are there");
        assert_eq!(heads.iter().map(|head| (head.id, head.size, head.is_unread)).collect::<Vec<_>>(), [(id(9), 6, true), (id(7), 5, false)]);
        assert_eq!(folder.message(id(8), 8).err(), Some(Fail::NoMessage));
        assert_eq!(folder.message(Id { validity: 46, uid: 7 }, 8).err(), Some(Fail::Changed));
        assert_eq!(folder.heads(&[]).map(|heads| heads.len()), Ok(0));
        assert!(text(&heard).contains("T3 UID FETCH 7 (UID FLAGS RFC822.SIZE BODY.PEEK[]<0.8>)\r\n"));
    }

    #[test]
    fn a_server_that_says_too_much_is_not_listened_to() {
        let long = "x".repeat(200_000);
        let endless = format!("* {}\r\n", "x".repeat(90_000)).repeat(200);
        for (says, fail) in [
            ("* 1 FETCH (UID 7 BODY[]<0> {999999999999999999999}\r\n", Fail::TooLarge),
            ("* 1 FETCH (UID 7 BODY[]<0> {2097153}\r\n", Fail::TooLarge),
            (&long, Fail::Protocol),
            (&endless, Fail::TooLarge),
        ] {
            let (mut mailbox, _) = signed_in(&format!("{OPENED}{says}"));
            let mut folder = mailbox.folder("INBOX").expect("it is there");
            assert_eq!(folder.message(Id { validity: 47, uid: 7 }, 1000).err(), Some(fail));
        }
    }
}
