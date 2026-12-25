//! What is said on a connection to the relay, and its replies.

use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::time::timeout;

use super::{Against, MailFailure, RelayAnswer};
use crate::connect::{Stream, code_of};

const LINE_MOST: usize = 2000;
const LINES_MOST: usize = 100;

/// A step on the way to a mail handed over.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Step {
    Connect,
    Greeting,
    Ehlo,
    StartTls,
    Tls,
    Auth,
    Mail,
    Rcpt,
    Data,
    Message,
}

impl Step {
    fn name(self) -> &'static str {
        match self {
            Self::Connect => "connect",
            Self::Greeting => "greeting",
            Self::Ehlo => "ehlo",
            Self::StartTls => "starttls",
            Self::Tls => "tls",
            Self::Auth => "auth",
            Self::Mail => "mail",
            Self::Rcpt => "rcpt",
            Self::Data => "data",
            Self::Message => "message",
        }
    }

    fn against(self) -> Against {
        if matches!(self, Self::Mail | Self::Rcpt | Self::Data | Self::Message) { Against::Mail } else { Against::Relay }
    }

    /// It failed without a word of the relay's.
    pub fn failed(self, code: impl Into<String>) -> MailFailure {
        MailFailure { step: self.name(), answer: RelayAnswer { code: code.into(), words: Vec::new() }, against: self.against() }
    }

    fn refused(self, reply: Reply) -> MailFailure {
        let against = if self == Self::Rcpt && reply.code >= 500 { Against::Recipient } else { self.against() };
        MailFailure { step: self.name(), answer: reply.into(), against }
    }
}

/// A whole reply: its lines have one code, and each begins with it.
pub(super) struct Reply {
    pub code: u16,
    pub lines: Vec<String>,
}

impl From<Reply> for RelayAnswer {
    fn from(Reply { code, lines }: Reply) -> Self {
        let finer = lines.last().and_then(|line| finer_code(line.get(4..)?));
        Self { code: finer.map_or_else(|| code.to_string(), |finer| format!("{code} {finer}")), words: lines }
    }
}

/// `5.7.8` at the beginning of the relay's words (RFC 3463).
fn finer_code(words: &str) -> Option<&str> {
    let first = words.split(' ').next()?;
    let (class, rest) = first.split_once('.')?;
    let (subject, detail) = rest.split_once('.')?;
    let is_number = |part: &str| (1..=3).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit());
    (matches!(class, "2" | "4" | "5") && is_number(subject) && is_number(detail)).then_some(first)
}

pub(super) struct Talk {
    stream: Box<dyn Stream>,
    read: Vec<u8>,
    /// How long the relay may take for each reply.
    patience: Duration,
}

impl Talk {
    pub fn new(stream: Box<dyn Stream>, patience: Duration) -> Self {
        Self { stream, read: Vec::new(), patience }
    }

    /// Sends a line and reads the reply, which must have one of these codes.
    pub async fn command(&mut self, step: Step, line: &str, expected: &[u16]) -> Result<Reply, MailFailure> {
        let said = async {
            self.stream.write_all(line.as_bytes()).await?;
            self.stream.write_all(b"\r\n").await?;
            self.stream.flush().await
        };
        match timeout(self.patience, said).await {
            // A relay may refuse and close before it was sent everything. Its reply tells more than that.
            Ok(_) => self.reply(step, expected).await,
            Err(_) => Err(step.failed("ETIMEDOUT")),
        }
    }

    pub async fn reply(&mut self, step: Step, expected: &[u16]) -> Result<Reply, MailFailure> {
        let reply = timeout(self.patience, self.whole_reply()).await.unwrap_or(Err("ETIMEDOUT")).map_err(|code| step.failed(code))?;
        if expected.contains(&reply.code) { Ok(reply) } else { Err(step.refused(reply)) }
    }

    /// Lines of `250-…` up to one of `250 …`.
    async fn whole_reply(&mut self) -> Result<Reply, &'static str> {
        let mut lines: Vec<String> = Vec::new();
        loop {
            let mut line = self.line().await?;
            // A code alone is one with nothing behind it.
            if line.len() == 3 {
                line.push(' ');
            }
            let (code, more) = match line.as_bytes() {
                [a, b, c, mark @ (b' ' | b'-'), ..] if [a, b, c].iter().all(|b| b.is_ascii_digit()) => (&line[..3], *mark == b'-'),
                _ => return Err("not_smtp"),
            };
            if lines.first().is_some_and(|first| first[..3] != *code) {
                return Err("not_smtp");
            }
            let code = code.parse().map_err(|_| "not_smtp")?;
            lines.push(line);
            if !more {
                return Ok(Reply { code, lines });
            }
            if lines.len() == LINES_MOST {
                return Err("reply_too_long");
            }
        }
    }

    async fn line(&mut self) -> Result<String, &'static str> {
        loop {
            if let Some(end) = self.read.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = self.read.drain(..=end).collect();
                let line = line[..end].strip_suffix(b"\r").unwrap_or(&line[..end]);
                return if line.len() > LINE_MOST { Err("reply_too_long") } else { Ok(String::from_utf8_lossy(line).into_owned()) };
            }
            if self.read.len() > LINE_MOST {
                return Err("reply_too_long");
            }
            if self.stream.read_buf(&mut self.read).await.map_err(|error| code_of(&error))? == 0 {
                return Err("ECONNRESET");
            }
        }
    }

    /// The connection itself, unless the relay said more than was asked.
    pub(crate) fn into_stream(self) -> Option<Box<dyn Stream>> {
        self.read.is_empty().then_some(self.stream)
    }

    pub async fn close(&mut self) {
        self.stream.shutdown().await.ok();
    }
}
