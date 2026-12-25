//! The server's protocol, as far as the workspace's own programs need it: its owner's, which send one text of statements
//! after another, and the runner's, which also sends one query with its values. Everything goes as text. The server
//! knows both by their user ids and asks for no password.

use std::io::{self, BufReader, Read, Write as _};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

use super::SOCKETS;
use super::server::SOCKET;
use crate::exec;
use crate::refusal::{About as _, Refusal, Result};

/// A session of the server's owner finds nothing of the workspace's by a name without its schema.
const OWNERS: [(&str, &str); 3] = [("user", "db"), ("application_name", "board-db"), ("options", "-c search_path=pg_catalog,pg_temp")];
const RUNNERS: [(&str, &str); 7] = [
    ("user", "runner"),
    ("application_name", "board-runner"),
    ("search_path", "public"),
    ("client_encoding", "UTF8"),
    ("TimeZone", "UTC"),
    ("DateStyle", "ISO, YMD"),
    ("IntervalStyle", "iso_8601"),
];
/// No message is longer, unless the session is told otherwise.
const LONGEST: usize = 64 << 20;
/// The one statement of a session that is prepared, by a name: one without is gone after the next text of statements.
const PREPARED: &[u8] = b"asked\0";

pub type Row = Vec<Option<String>>;

pub struct Session {
    stream: BufReader<Line>,
    longest: usize,
    /// What the server has said beside its answers.
    pub(super) notices: Vec<String>,
}

/// What a prepared query takes and gives.
pub struct Described {
    pub parameters: usize,
    /// None when the statement gives no rows.
    pub columns: Option<Vec<Column>>,
}

pub struct Column {
    pub name: String,
    /// The server's number of its type.
    pub kind: u32,
    /// What the type says further, such as a length. Below zero when it says nothing.
    pub modifier: i32,
}

/// The way to the server.
struct Line {
    stream: UnixStream,
    /// Nothing is read after it. Without one the server may be silent for so long as the stream says, before each answer.
    end: Option<Instant>,
}

impl Read for Line {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        if let Some(end) = self.end {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            self.stream.set_read_timeout(Some(left))?;
        }
        self.stream.read(into)
    }
}

impl Session {
    /// The server's owner's own. `patience` is how long the server may be silent before an answer.
    pub(super) fn open(socket: &Path, database: &str, patience: Duration) -> Result<Self> {
        let stream = UnixStream::connect(socket)?;
        stream.set_read_timeout(Some(patience))?;
        stream.set_write_timeout(Some(patience))?;
        Self::greet(Line { stream, end: None }, &OWNERS, database)
    }

    /// The runner's, which reads what a tile's viewer may read. At `end` it is over: what has no answer by then fails
    /// with `ETIMEDOUT`.
    pub fn of_the_runner(end: Instant) -> Result<Self> {
        let stream = exec::connect(&Path::new(SOCKETS).join(SOCKET))?;
        stream.set_write_timeout(Some(end.saturating_duration_since(Instant::now()).max(Duration::from_millis(1))))?;
        Self::greet(Line { stream, end: Some(end) }, &RUNNERS, "board")
    }

    fn greet(line: Line, settings: &[(&str, &str)], database: &str) -> Result<Self> {
        let mut session = Self { stream: BufReader::new(line), longest: LONGEST, notices: Vec::new() };
        let mut hello = 196_608_u32.to_be_bytes().to_vec();
        for text in settings.iter().copied().chain([("database", database)]).flat_map(|(name, value)| [name, value]) {
            hello.extend_from_slice(text.as_bytes());
            hello.push(0);
        }
        hello.push(0);
        session.send(&message(b"", &[&hello]))?;
        session.rows()?;
        Ok(session)
    }

    /// Runs the statements, as one transaction unless they say otherwise, and answers every row of all of them. An
    /// error of the server's has its code (`42501`). After an error of the socket the session is of no use.
    pub fn query(&mut self, statements: &str) -> Result<Vec<Row>> {
        self.send(&message(b"Q", &[&text(statements)?]))?;
        self.rows()
    }

    /// The first value of the first row, which has to be there.
    pub fn value(&mut self, statement: &str) -> Result<String> {
        self.query(statement)?.into_iter().next().and_then(|row| row.into_iter().next()?).ok_or_else(|| Refusal::new("02000", "the server answered nothing"))
    }

    /// Reads one statement, and nothing is run yet. More than one is an error of the server's.
    pub fn prepare(&mut self, statement: &str) -> Result<Described> {
        let parse = message(b"P", &[PREPARED, &text(statement)?, &[0; 2]]);
        self.send(&[parse, message(b"D", &[b"S", PREPARED]), message(b"S", &[])].concat())?;
        let mut described = Described { parameters: 0, columns: None };
        self.answers(|kind, mut body| {
            match kind {
                b't' => described.parameters = usize::from(u16::from_be_bytes(take(&mut body)?)),
                b'T' => described.columns = Some(columns(body)?),
                _ => {}
            }
            Some(Ok(()))
        })?;
        Ok(described)
    }

    /// Runs what was prepared, with these values. Each row goes to `give` as it comes, whose error ends the session.
    /// True when there are more than `most`.
    pub fn execute(&mut self, values: &[Option<String>], most: u32, mut give: impl FnMut(Row) -> Result<()>) -> Result<bool> {
        let count = u16::try_from(values.len()).map_err(|_| Refusal::new("54023", "too many values"))?;
        let mut bind = [b"\0", PREPARED, &[0; 2], &count.to_be_bytes()].concat();
        for value in values {
            match value {
                Some(value) => {
                    let length = i32::try_from(value.len()).map_err(|_| Refusal::new("54000", "a value is too long"))?;
                    bind.extend_from_slice(&length.to_be_bytes());
                    bind.extend_from_slice(value.as_bytes());
                }
                None => bind.extend_from_slice(&(-1_i32).to_be_bytes()),
            }
        }
        bind.extend_from_slice(&[0; 2]);
        self.send(&[message(b"B", &[&bind]), message(b"E", &[b"\0", &most.to_be_bytes()]), message(b"S", &[])].concat())?;
        let mut more = false;
        self.answers(|kind, body| {
            match kind {
                b'D' => return Some(give(row(body)?)),
                b's' => more = true,
                _ => {}
            }
            Some(Ok(()))
        })?;
        Ok(more)
    }

    /// From here on a longer message of the server's is refused with `EMSGSIZE`, before it is read.
    pub fn takes_at_most(&mut self, bytes: usize) {
        self.longest = bytes;
    }

    fn send(&mut self, messages: &[u8]) -> io::Result<()> {
        self.stream.get_mut().stream.write_all(messages)
    }

    fn message(&mut self) -> Result<(u8, Vec<u8>)> {
        let mut head = [0; 5];
        self.stream.read_exact(&mut head).map_err(of_the_line)?;
        let [kind, length @ ..] = head;
        let length = usize::try_from(u32::from_be_bytes(length)).unwrap_or(usize::MAX).saturating_sub(4);
        if length > self.longest {
            return Err(Refusal::new("EMSGSIZE", "the server sent more than it should"));
        }
        let mut body = vec![0; length];
        self.stream.read_exact(&mut body).map_err(of_the_line)?;
        Ok((kind, body))
    }

    fn rows(&mut self) -> Result<Vec<Row>> {
        let mut rows = Vec::new();
        self.answers(|kind, body| {
            if kind == b'D' {
                rows.push(row(body)?);
            }
            Some(Ok(()))
        })?;
        Ok(rows)
    }

    /// Reads until the server takes the next statements. `take` gets each message that is an answer, and gives nothing
    /// for one that cannot be read.
    fn answers(&mut self, mut take: impl FnMut(u8, &[u8]) -> Option<Result<()>>) -> Result<()> {
        let mut error = None;
        loop {
            let (kind, body) = self.message()?;
            match kind {
                b'R' if body != [0; 4] => return Err(Refusal::new("28000", "the server asks for a sign-in, which it never should")),
                b'E' => error = Some(Refusal::new(&field(&body, b'C'), field(&body, b'M'))),
                b'N' => self.notices.push(field(&body, b'M')),
                b'Z' => return error.map_or(Ok(()), Err),
                _ => take(kind, &body).unwrap_or_else(|| Err(Refusal::new("08P01", "the server's answer cannot be read")))?,
            }
        }
    }
}

fn of_the_line(error: io::Error) -> Refusal {
    match error.kind() {
        io::ErrorKind::UnexpectedEof | io::ErrorKind::ConnectionReset => Refusal::new("08006", "the server closed the connection"),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut => Refusal::new("ETIMEDOUT", "the server did not answer in time"),
        _ => error.into(),
    }
}

/// Only the first message of a session has no kind.
fn message(kind: &[u8], parts: &[&[u8]]) -> Vec<u8> {
    let body = parts.concat();
    // The kernel would not take one that is longer than a length can say either.
    let length = u32::try_from(body.len() + 4).unwrap_or(u32::MAX);
    [kind, &length.to_be_bytes(), &body].concat()
}

/// A text as the server reads it, up to a zero byte.
fn text(text: &str) -> Result<Vec<u8>> {
    if text.contains('\0') {
        return Err(Refusal::new("22021", "a statement holds no zero byte"));
    }
    Ok([text.as_bytes(), b"\0"].concat())
}

fn columns(mut body: &[u8]) -> Option<Vec<Column>> {
    let mut columns = Vec::new();
    for _ in 0..u16::from_be_bytes(take(&mut body)?) {
        let end = body.iter().position(|&byte| byte == 0)?;
        let (name, rest) = body.split_at_checked(end)?;
        body = rest.get(1..)?;
        // The table and the number in it come first, and the size of the type after its number.
        let _: [u8; 6] = take(&mut body)?;
        let kind = u32::from_be_bytes(take(&mut body)?);
        let _: [u8; 2] = take(&mut body)?;
        let modifier = i32::from_be_bytes(take(&mut body)?);
        let _: [u8; 2] = take(&mut body)?;
        columns.push(Column { name: String::from_utf8_lossy(name).into_owned(), kind, modifier });
    }
    Some(columns)
}

fn row(mut body: &[u8]) -> Option<Row> {
    let mut row = Vec::new();
    for _ in 0..u16::from_be_bytes(take(&mut body)?) {
        // A length below zero stands for no value.
        row.push(match usize::try_from(i32::from_be_bytes(take(&mut body)?)) {
            Ok(length) => {
                let (value, rest) = body.split_at_checked(length)?;
                body = rest;
                Some(String::from_utf8_lossy(value).into_owned())
            }
            Err(_) => None,
        });
    }
    Some(row)
}

fn take<const N: usize>(body: &mut &[u8]) -> Option<[u8; N]> {
    let (first, rest) = body.split_first_chunk()?;
    *body = rest;
    Some(*first)
}

/// A part of an error or a notice: each has a letter and ends with a zero byte.
fn field(body: &[u8], letter: u8) -> String {
    let value = body.split(|&byte| byte == 0).find_map(|part| part.strip_prefix(&[letter]));
    String::from_utf8_lossy(value.unwrap_or(b"error")).into_owned()
}

/// A constant of a statement.
pub fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// A name in a statement.
pub fn name(text: &str) -> String {
    format!("\"{}\"", text.replace('"', "\"\""))
}

/// The value of a function of the image's that answers in JSON.
pub fn json<T: serde::de::DeserializeOwned>(session: &mut Session, call: &str) -> Result<T> {
    let value = session.value(&format!("select {call}::text"))?;
    serde_json::from_str(&value).map_err(|error| Refusal::new("EIO", error.to_string())).about(call.split('(').next().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;

    use super::*;

    fn message(kind: u8, body: &[u8]) -> Vec<u8> {
        super::message(&[kind], &[body])
    }

    /// What a session makes of a server that says this, once it is asked something.
    fn told<T>(says: Vec<u8>, ask: impl FnOnce(&mut Session) -> T) -> (T, Vec<String>) {
        let folder = tempfile::tempdir().unwrap();
        let socket = folder.path().join("socket");
        let listener = UnixListener::bind(&socket).unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut heard = [0; 1024];
            let _ = stream.read(&mut heard).unwrap();
            stream.write_all(&[message(b'R', &[0; 4]), message(b'Z', b"I")].concat()).unwrap();
            let _ = stream.read(&mut heard).unwrap();
            stream.write_all(&says).unwrap();
        });
        let mut session = Session::open(&socket, "board", Duration::from_secs(5)).unwrap();
        let answer = ask(&mut session);
        server.join().unwrap();
        (answer, session.notices)
    }

    fn asked(says: Vec<u8>) -> (Result<Vec<Row>>, Vec<String>) {
        told(says, |session| session.query("select 1"))
    }

    #[test]
    fn rows_errors_and_notices_are_read_and_nonsense_is_refused() {
        let ready = message(b'Z', b"I");
        let row = message(b'D', b"\0\x02\0\0\0\x02ab\xff\xff\xff\xff");
        let (rows, notices) = asked([message(b'N', b"SNOTICE\0Mit is so\0\0"), row.clone(), message(b'C', b"SELECT 1\0"), ready.clone()].concat());
        assert_eq!((rows.unwrap(), notices), (vec![vec![Some("ab".to_owned()), None]], vec!["it is so".to_owned()]));
        let refused = |says: Vec<u8>| asked(says).0.unwrap_err();
        assert_eq!(refused([row, message(b'E', b"SERROR\0C42501\0Mno\0\0"), ready].concat()), Refusal::new("42501", "no"));
        assert!(refused(message(b'D', b"\0\x02\0\0\0\x09ab")).is("08P01"));
        assert!(refused(b"D\xff\xff\xff\xff".to_vec()).is("EMSGSIZE"));
        assert!(refused(b"D\0\0".to_vec()).is("08006"));
    }

    #[test]
    fn a_prepared_query_says_what_it_takes_and_gives() {
        let ready = message(b'Z', b"I");
        let column = [&b"\0\x01note\0"[..], &[0; 6], &1043_u32.to_be_bytes(), &[0xff; 2], &24_i32.to_be_bytes(), &[0; 2]].concat();
        let says = [message(b'1', b""), message(b't', b"\0\x02\0\0\0\x19\0\0\0\x17"), message(b'T', &column), ready.clone()].concat();
        let described = told(says, |session| session.prepare("select 1")).0.unwrap();
        let columns: Vec<_> = described.columns.unwrap().into_iter().map(|column| (column.name, column.kind, column.modifier)).collect();
        assert_eq!((described.parameters, columns), (2, vec![("note".to_owned(), 1043, 24)]));
        let nothing = told([message(b'n', b""), ready.clone()].concat(), |session| session.prepare("set x to 1")).0.unwrap();
        assert!(nothing.columns.is_none());
        assert!(told(message(b'T', &column[..column.len() - 1]), |session| session.prepare("select 1").map(drop)).0.unwrap_err().is("08P01"));

        let rows = || [message(b'2', b""), message(b'D', b"\0\x01\0\0\0\x01a"), message(b'D', b"\0\x01\0\0\0\x01b"), message(b's', b""), message(b'Z', b"I")].concat();
        let mut given = Vec::new();
        let more = told(rows(), |session| {
            session.execute(&[None, Some("x".to_owned())], 2, |row| {
                given.extend(row);
                Ok(())
            })
        });
        assert_eq!((more.0.unwrap(), given), (true, vec![Some("a".to_owned()), Some("b".to_owned())]));
        let enough = told(rows(), |session| session.execute(&[], 2, |_| Err(Refusal::new("54000", "enough"))));
        assert!(enough.0.unwrap_err().is("54000"));
        let long = told(rows(), |session| {
            session.takes_at_most(6);
            session.execute(&[], 2, |_| Ok(()))
        });
        assert!(long.0.unwrap_err().is("EMSGSIZE"));
    }

    #[test]
    fn a_session_that_has_an_end_is_over_then_however_much_the_server_says() {
        let (mut server, stream) = UnixStream::pair().unwrap();
        let end = Instant::now() + Duration::from_millis(300);
        let talks = std::thread::spawn(move || {
            server.write_all(&[message(b'R', &[0; 4]), message(b'Z', b"I")].concat()).unwrap();
            while server.write_all(&message(b'N', b"Mstill at it\0\0")).is_ok() {
                std::thread::sleep(Duration::from_millis(20));
            }
        });
        let mut session = Session::greet(Line { stream, end: Some(end) }, &RUNNERS, "board").unwrap();
        assert!(session.query("select 1").unwrap_err().is("ETIMEDOUT"));
        assert!(Instant::now() - end < Duration::from_secs(2));
        drop(session);
        talks.join().unwrap();
    }
}
