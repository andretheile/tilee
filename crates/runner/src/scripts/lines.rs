//! What a script says, line by line.

use tokio::io::AsyncReadExt as _;
use tokio::net::unix::pipe::Receiver;

/// A longer line is none that anybody waits for.
const LINE_MAX: usize = 16 * 1024;

/// The lines that a script says.
pub struct Lines {
    says: Receiver,
    /// What was read and not given yet.
    read: Vec<u8>,
    /// It is in the middle of a line that is too long.
    skips: bool,
    is_over: bool,
}

impl Lines {
    pub fn of(says: Receiver) -> Self {
        Self { says, read: Vec::new(), skips: false, is_over: false }
    }

    /// The next one, or none any more. Nothing is lost of one whose waiting is given up.
    pub async fn next(&mut self) -> Option<String> {
        loop {
            if let Some(end) = self.read.iter().position(|&byte| byte == b'\n') {
                let line: Vec<u8> = self.read.drain(..=end).collect();
                if !std::mem::take(&mut self.skips) {
                    return Some(String::from_utf8_lossy(&line).into_owned());
                }
                continue;
            }
            if self.is_over {
                let last = std::mem::take(&mut self.read);
                return (!last.is_empty() && !self.skips).then(|| String::from_utf8_lossy(&last).into_owned());
            }
            if self.read.len() > LINE_MAX {
                self.read.clear();
                self.skips = true;
            }
            let mut piece = [0; 4096];
            match self.says.read(&mut piece).await {
                Ok(got @ 1..) => self.read.extend_from_slice(&piece[..got]),
                _ => self.is_over = true,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::time::timeout;

    use super::*;

    #[tokio::test]
    async fn lines_are_whole_and_bounded() {
        use tokio::io::AsyncWriteExt as _;
        let (mut to, from) = tokio::net::unix::pipe::pipe().unwrap();
        let mut lines = Lines::of(from);
        to.write_all(b"one\ntw").await.unwrap();
        assert_eq!(lines.next().await.as_deref(), Some("one\n"));
        assert!(timeout(Duration::from_millis(20), lines.next()).await.is_err());
        to.write_all(b"o\n").await.unwrap();
        assert_eq!(lines.next().await.as_deref(), Some("two\n"));
        let writing = tokio::spawn(async move {
            to.write_all(&[b'x'; 3 * LINE_MAX]).await.unwrap();
            to.write_all(b"\nlast").await.unwrap();
        });
        assert_eq!((lines.next().await.as_deref(), lines.next().await), (Some("last"), None));
        writing.await.unwrap();
    }
}
