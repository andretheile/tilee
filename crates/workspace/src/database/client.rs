//! The server's protocol, as far as its own user needs it: one text of statements after another, over its socket,
//! and everything as text. The server knows `db` by its user id and asks for no password.

use std::io::{self, BufReader, Read as _, Write as _};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

use crate::refusal::{About as _, Refusal, Result};

/// A session finds nothing of the workspace's by a name without its schema.
const OPTIONS: [(&str, &str); 3] = [("user", "db"), ("application_name", "board-db"), ("options", "-c search_path=pg_catalog,pg_temp")];
/// No message to `db` is longer.
const LONGEST: usize = 64 << 20;

pub type Row = Vec<Option<String>>;

pub struct Session {
    stream: BufReader<UnixStream>,
    /// What the server has said beside its answers.
    pub notices: Vec<String>,
}

impl Session {
    /// `patience` is how long the server may be silent before an answer.
    pub fn open(socket: &Path, database: &str, patience: Duration) -> Result<Self> {
        let stream = UnixStream::connect(socket)?;
        stream.set_read_timeout(Some(patience))?;
        stream.set_write_timeout(Some(patience))?;
        let mut session = Self { stream: BufReader::new(stream), notices: Vec::new() };
        let mut hello = 196_608_u32.to_be_bytes().to_vec();
        for text in OPTIONS.into_iter().chain([("database", database)]).flat_map(|(name, value)| [name, value]) {
            hello.extend_from_slice(text.as_bytes());
            hello.push(0);
        }
        hello.push(0);
        session.send(b"", &hello)?;
        session.rows()?;
        Ok(session)
    }

    /// Runs the statements, as one transaction unless they say otherwise, and answers every row of all of them. An
    /// error of the server's has its code (`42501`). After an error of the socket the session is of no use.
    pub fn query(&mut self, statements: &str) -> Result<Vec<Row>> {
        if statements.contains('\0') {
            return Err(Refusal::new("22021", "a statement holds no zero byte"));
        }
        self.send(b"Q", &[statements.as_bytes(), b"\0"].concat())?;
        self.rows()
    }

    /// The first value of the first row, which has to be there.
    pub fn value(&mut self, statement: &str) -> Result<String> {
        self.query(statement)?.into_iter().next().and_then(|row| row.into_iter().next()?).ok_or_else(|| Refusal::new("02000", "the server answered nothing"))
    }

    /// Only the first message of a session has no kind.
    fn send(&mut self, kind: &[u8], body: &[u8]) -> io::Result<()> {
        let length = u32::try_from(body.len() + 4).map_err(|_| io::Error::other("the statement is too long"))?;
        self.stream.get_mut().write_all(&[kind, &length.to_be_bytes(), body].concat())
    }

    fn message(&mut self) -> Result<(u8, Vec<u8>)> {
        let mut head = [0; 5];
        let mut body = Vec::new();
        let read = self.stream.read_exact(&mut head).and_then(|()| {
            let [_, length @ ..] = head;
            let length = usize::try_from(u32::from_be_bytes(length)).unwrap_or(usize::MAX).saturating_sub(4);
            if length > LONGEST {
                return Err(io::Error::other("the server sent more than it should"));
            }
            body.resize(length, 0);
            self.stream.read_exact(&mut body)
        });
        match read {
            Ok(()) => Ok((head[0], body)),
            Err(error) if matches!(error.kind(), io::ErrorKind::UnexpectedEof | io::ErrorKind::ConnectionReset) => Err(Refusal::new("08006", "the server closed the connection")),
            Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => Err(Refusal::new("ETIMEDOUT", "the server did not answer in time")),
            Err(error) => Err(error.into()),
        }
    }

    /// Reads until the server takes the next statements.
    fn rows(&mut self) -> Result<Vec<Row>> {
        let mut rows = Vec::new();
        let mut error = None;
        loop {
            let (kind, body) = self.message()?;
            match kind {
                b'R' if body != [0; 4] => return Err(Refusal::new("28000", "the server asks for a sign-in, which it never should")),
                b'D' => rows.push(row(&body).ok_or_else(|| Refusal::new("08P01", "the server's answer cannot be read"))?),
                b'E' => error = Some(Refusal::new(&field(&body, b'C'), field(&body, b'M'))),
                b'N' => self.notices.push(field(&body, b'M')),
                b'Z' => return error.map_or(Ok(rows), Err),
                _ => {}
            }
        }
    }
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
        [&[kind][..], &u32::try_from(body.len() + 4).unwrap().to_be_bytes(), body].concat()
    }

    /// What a session makes of a server that says this, once it is asked something.
    fn asked(says: Vec<u8>) -> (Result<Vec<Row>>, Vec<String>) {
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
        let answer = session.query("select 1");
        server.join().unwrap();
        (answer, session.notices)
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
        assert!(refused(b"D\xff\xff\xff\xff".to_vec()).message.contains("more than it should"));
        assert!(refused(b"D\0\0".to_vec()).is("08006"));
    }
}
