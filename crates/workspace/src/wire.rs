//! One line of JSON over a socket, with open files beside it.

use std::ffi::{OsStr, OsString};
use std::io::{self, IoSlice, IoSliceMut, Write as _};
use std::mem::MaybeUninit;
use std::os::fd::{AsFd, BorrowedFd, OwnedFd};
use std::os::unix::ffi::{OsStrExt as _, OsStringExt as _};
use std::os::unix::net::UnixStream;

use rustix::net::{RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags, SendAncillaryBuffer, SendAncillaryMessage, SendFlags, recvmsg, sendmsg};
use serde::de::{DeserializeOwned, Visitor};
use serde::ser::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::value::RawValue;

/// The longest line that is taken.
pub const MAX_LINE: usize = 1 << 20;
/// The kernel takes no more open files in one message.
pub const MAX_FILES: usize = 253;

/// Sends a line, and with it the files, which the other side then has open too.
pub fn send(mut socket: &UnixStream, message: &impl Serialize, files: &[BorrowedFd<'_>]) -> io::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    let mut sent = 0;
    if !files.is_empty() {
        let beside = SendAncillaryMessage::ScmRights(files);
        let mut space = vec![MaybeUninit::uninit(); beside.size()];
        let mut ancillary = SendAncillaryBuffer::new(&mut space);
        ancillary.push(beside);
        // The files go with the first byte that goes.
        sent = rustix::io::retry_on_intr(|| sendmsg(socket, &[IoSlice::new(&line)], &mut ancillary, SendFlags::NOSIGNAL))?;
    }
    socket.write_all(&line[sent..])
}

/// A line that is on its way, and the files that came with it so far.
#[derive(Default)]
pub struct Incoming {
    line: Vec<u8>,
    files: Vec<OwnedFd>,
}

impl Incoming {
    /// Takes in what has come. True once the line is whole; an error when the other side ended before, or
    /// sent more than anybody may.
    pub fn take(&mut self, socket: &UnixStream) -> io::Result<bool> {
        let mut data = [0; 16 * 1024];
        let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(MAX_FILES))];
        let mut ancillary = RecvAncillaryBuffer::new(&mut space);
        let got = rustix::io::retry_on_intr(|| recvmsg(socket, &mut [IoSliceMut::new(&mut data)], &mut ancillary, RecvFlags::CMSG_CLOEXEC))?;
        for message in ancillary.drain() {
            if let RecvAncillaryMessage::ScmRights(files) = message {
                self.files.extend(files);
            }
        }
        self.line.extend_from_slice(&data[..got.bytes]);
        if got.bytes == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        if self.line.len() > MAX_LINE || self.files.len() > MAX_FILES {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "more than one request may hold"));
        }
        Ok(self.line.ends_with(b"\n"))
    }

    pub fn read<T: DeserializeOwned>(self) -> (serde_json::Result<T>, Vec<OwnedFd>) {
        (serde_json::from_slice(&self.line), self.files)
    }
}

/// Waits for one whole line.
pub fn receive<T: DeserializeOwned>(socket: &UnixStream) -> io::Result<(T, Vec<OwnedFd>)> {
    let mut incoming = Incoming::default();
    while !incoming.take(socket)? {}
    let (message, files) = incoming.read();
    Ok((message?, files))
}

/// All of them, for [`send`].
pub fn borrowed<F: AsFd>(files: &[F]) -> Vec<BorrowedFd<'_>> {
    files.iter().map(AsFd::as_fd).collect()
}

/// Text of the kernel's, which is any bytes but zero: an argument, a value of the environment, a path. JSON
/// has no such text; a byte that is no part of UTF-8 stands there as Python writes it, as the lone half of a
/// pair from U+DC80 to U+DCFF.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Bytes(pub OsString);

impl Bytes {
    pub fn has_zero(&self) -> bool {
        self.0.as_bytes().contains(&0)
    }
}

impl<T: Into<OsString>> From<T> for Bytes {
    fn from(text: T) -> Self {
        Self(text.into())
    }
}

impl AsRef<OsStr> for Bytes {
    fn as_ref(&self) -> &OsStr {
        &self.0
    }
}

impl Serialize for Bytes {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if let Some(text) = self.0.to_str() {
            return serializer.serialize_str(text);
        }
        let mut json = String::from("\"");
        for part in self.0.as_bytes().utf8_chunks() {
            let valid = serde_json::to_string(part.valid()).map_err(S::Error::custom)?;
            json.push_str(&valid[1..valid.len() - 1]);
            json.extend(part.invalid().iter().map(|byte| format!("\\udc{byte:02x}")));
        }
        json.push('"');
        RawValue::from_string(json).map_err(S::Error::custom)?.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for Bytes {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Text;
        impl Visitor<'_> for Text {
            type Value = Bytes;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("text")
            }

            fn visit_str<E>(self, text: &str) -> Result<Bytes, E> {
                Ok(text.into())
            }

            // Where bytes are asked for, serde_json gives a lone half as the three bytes that its number has in
            // the pattern of UTF-8, ED B2 80 to ED B3 BF, which no character has.
            fn visit_bytes<E>(self, text: &[u8]) -> Result<Bytes, E> {
                let mut bytes = Vec::with_capacity(text.len());
                let mut rest = text;
                while let Some((&first, after)) = rest.split_first() {
                    rest = match *rest {
                        [0xed, high @ 0xb2..=0xb3, low, ref after @ ..] => {
                            bytes.push((high & 0x03) << 6 | (low & 0x3f));
                            after
                        }
                        _ => {
                            bytes.push(first);
                            after
                        }
                    };
                }
                Ok(OsString::from_vec(bytes).into())
            }
        }
        deserializer.deserialize_bytes(Text)
    }
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::io::{Read as _, Seek as _};

    use super::*;

    #[test]
    fn a_line_comes_whole_with_its_files_however_long_it_is() {
        let (here, there) = UnixStream::pair().unwrap();
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(b"in the file").unwrap();
        file.rewind().unwrap();
        let long = "x".repeat(MAX_LINE - 100);
        let text = long.clone();
        let sender = std::thread::spawn(move || send(&here, &text, &[file.as_fd(), file.as_fd()]).unwrap());
        let (message, files) = receive::<String>(&there).unwrap();
        sender.join().unwrap();
        assert_eq!((message == long, files.len()), (true, 2));
        let mut read = String::new();
        File::from(files.into_iter().next().unwrap()).read_to_string(&mut read).unwrap();
        assert_eq!(read, "in the file");
    }

    #[test]
    fn what_is_too_long_or_ends_early_is_an_error() {
        let (here, there) = UnixStream::pair().unwrap();
        let sender = std::thread::spawn(move || drop(send(&here, &"x".repeat(2 * MAX_LINE), &[])));
        assert_eq!(receive::<String>(&there).unwrap_err().kind(), io::ErrorKind::InvalidData);
        drop(there);
        sender.join().unwrap();
        let (mut here, there) = UnixStream::pair().unwrap();
        here.write_all(b"{\"half\":").unwrap();
        drop(here);
        assert_eq!(receive::<String>(&there).unwrap_err().kind(), io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn text_that_is_no_utf_8_stays_what_it_is() {
        let all: Vec<u8> = (1..=255).collect();
        for bytes in [&b"plain \"quoted\" \\ \n"[..], "größer 🙂".as_bytes(), b"\xff", b"a\x80\xc3(\xe2\x82", b"\xed\xb2\x80", &all] {
            let text = Bytes(OsString::from_vec(bytes.to_vec()));
            let json = serde_json::to_string(&text).unwrap();
            assert_eq!(serde_json::from_str::<Bytes>(&json).unwrap(), text, "{json}");
        }
        // As Python writes it: json.dumps(b"a\xff\xe9".decode("utf-8", "surrogateescape")).
        assert_eq!(serde_json::from_str::<Bytes>(r#""a\udcff\udce9""#).unwrap().0.as_bytes(), b"a\xff\xe9");
        assert_eq!(serde_json::to_string(&Bytes(OsString::from_vec(b"a\xff\xe9".to_vec()))).unwrap(), r#""a\udcff\udce9""#);
    }
}
