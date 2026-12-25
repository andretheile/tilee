//! What the hub and the front tell each other besides the requests: a stream of frames on the Unix socket
//! `link.sock`, each a length (four bytes, the largest first), a kind (one byte) and what belongs to it.
//! The hub's side is `hub/src/front.ts`. Both sides come from one build, so there are no versions.

use std::io;

use bytes::{Buf, Bytes, BytesMut};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::files::Shell;

/// The number the hub gave a live connection. No number comes twice while the front runs, and each is
/// larger than the ones before.
pub type StreamId = u32;

/// From the hub.
#[derive(Debug)]
pub enum Order {
    /// The first frame: where to listen.
    Listen(Listen),
    /// A live connection begins; the hub's answer to its request names it.
    Open(StreamId),
    /// The same bytes for each of these connections.
    Send(Vec<StreamId>, Bytes),
    /// A connection ends, once what was sent to it is written.
    End(StreamId),
    /// An account is deleted: nothing of its documents stays here.
    Forget(String),
    /// The hub stops: no new request, and an end.
    Stop,
}

/// To the hub.
#[derive(Debug, PartialEq, Eq)]
pub enum Report {
    /// Both ports answer.
    Listening,
    /// One of them does not, and the front ends.
    Refused(Refused),
    /// A live connection is over from this side: its reader left, or fell behind.
    Gone(StreamId),
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Listen {
    pub host: String,
    /// The port of the page and the API.
    pub page: u16,
    /// The port of the tiles' documents.
    pub tiles: u16,
    /// How long a request's headers may take.
    pub headers_ms: u64,
    /// The files of the page; none in development, where they come from Vite.
    pub shell: Option<Shell>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Refused {
    /// The system's name for the reason, such as `EADDRINUSE`; empty for one without a name here.
    pub code: &'static str,
    pub message: String,
}

const LISTEN: u8 = 1;
const OPEN: u8 = 2;
const SEND: u8 = 3;
const END: u8 = 4;
const STOP: u8 = 5;
const FORGET: u8 = 6;

const LISTENING: u8 = 1;
const REFUSED: u8 = 2;
const GONE: u8 = 3;

/// The next order, or `None` when the hub closed the link.
pub async fn read_order(from: &mut (impl AsyncRead + Unpin)) -> io::Result<Option<Order>> {
    let length = match from.read_u32().await {
        Ok(length) => length as usize,
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut frame = BytesMut::with_capacity(length);
    while frame.len() < length {
        // Never more than the frame: what follows it stays with the reader.
        if from.take((length - frame.len()) as u64).read_buf(&mut frame).await? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
    }
    parse(frame.freeze()).map(Some)
}

fn parse(mut frame: Bytes) -> io::Result<Order> {
    let short = |_| io::Error::new(io::ErrorKind::InvalidData, "a frame of the hub is too short");
    match frame.try_get_u8().map_err(short)? {
        LISTEN => Ok(Order::Listen(serde_json::from_slice(&frame)?)),
        OPEN => Ok(Order::Open(frame.try_get_u32().map_err(short)?)),
        SEND => {
            let count = frame.try_get_u32().map_err(short)?;
            let ids = (0..count).map(|_| frame.try_get_u32()).collect::<Result<_, _>>().map_err(short)?;
            Ok(Order::Send(ids, frame))
        }
        END => Ok(Order::End(frame.try_get_u32().map_err(short)?)),
        STOP => Ok(Order::Stop),
        FORGET => Ok(Order::Forget(String::from_utf8_lossy(&frame).into_owned())),
        kind => Err(io::Error::new(io::ErrorKind::InvalidData, format!("a frame of an unknown kind, {kind}"))),
    }
}

pub async fn write_report(to: &mut (impl AsyncWrite + Unpin), report: &Report) -> io::Result<()> {
    let (kind, body) = match report {
        Report::Listening => (LISTENING, Vec::new()),
        Report::Refused(refused) => (REFUSED, serde_json::to_vec(refused)?),
        Report::Gone(id) => (GONE, id.to_be_bytes().to_vec()),
    };
    let mut frame = Vec::with_capacity(5 + body.len());
    frame.extend_from_slice(&(1 + body.len() as u32).to_be_bytes());
    frame.push(kind);
    frame.extend_from_slice(&body);
    to.write_all(&frame).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(kind: u8, body: &[u8]) -> Vec<u8> {
        [&(1 + body.len() as u32).to_be_bytes()[..], &[kind], body].concat()
    }

    #[tokio::test]
    async fn orders_are_read_one_after_the_other() {
        let wire = [
            frame(LISTEN, br#"{"host":"127.0.0.1","page":4400,"tiles":4401,"headersMs":30000}"#),
            frame(OPEN, &7u32.to_be_bytes()),
            frame(SEND, &[&2u32.to_be_bytes()[..], &7u32.to_be_bytes(), &9u32.to_be_bytes(), b"data: 1\n\n"].concat()),
            frame(END, &7u32.to_be_bytes()),
            frame(FORGET, b"alice"),
            frame(STOP, b""),
        ]
        .concat();
        let mut from = &wire[..];
        let mut next = async || read_order(&mut from).await.unwrap();
        assert!(matches!(next().await, Some(Order::Listen(Listen { page: 4400, tiles: 4401, headers_ms: 30_000, .. }))));
        assert!(matches!(next().await, Some(Order::Open(7))));
        let Some(Order::Send(ids, bytes)) = next().await else { panic!("not a send") };
        assert_eq!((ids, &bytes[..]), (vec![7, 9], &b"data: 1\n\n"[..]));
        assert!(matches!(next().await, Some(Order::End(7))));
        assert!(matches!(next().await, Some(Order::Forget(account)) if account == "alice"));
        assert!(matches!(next().await, Some(Order::Stop)));
        assert!(next().await.is_none());
    }

    #[tokio::test]
    async fn a_frame_that_makes_no_sense_is_an_error() {
        for wire in [frame(OPEN, &[1, 2]), frame(SEND, &3u32.to_be_bytes()), frame(99, b""), frame(LISTEN, b"{}"), vec![0, 0, 0, 0], vec![0, 0, 0, 9, STOP]] {
            assert!(read_order(&mut &wire[..]).await.is_err(), "{wire:?}");
        }
    }

    #[tokio::test]
    async fn reports_are_written_as_the_hub_reads_them() {
        let mut wire = Vec::new();
        write_report(&mut wire, &Report::Listening).await.unwrap();
        write_report(&mut wire, &Report::Gone(258)).await.unwrap();
        assert_eq!(wire, [0, 0, 0, 1, LISTENING, 0, 0, 0, 5, GONE, 0, 0, 1, 2]);
    }
}
