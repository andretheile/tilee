//! What a person, or the program that stands between, answers: one line each time.

use std::io::ErrorKind;
use std::sync::mpsc::{Sender, channel};

use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

/// A thread of its own reads the lines, as nothing can end that from here. It reads none before it is asked to, and no byte
/// more: what comes next may be for a program that is started here.
pub struct Input {
    asks: Sender<()>,
    lines: UnboundedReceiver<Option<String>>,
    is_asked: bool,
}

impl Input {
    pub fn new() -> Self {
        let (asks, asked) = channel();
        let (tells, lines) = unbounded_channel();
        std::thread::spawn(move || asked.iter().try_for_each(|()| tells.send(read())));
        Self { asks, lines, is_asked: false }
    }

    /// The next line, without its end. None once there is nobody any more. Whoever does not wait for it gets it the next time.
    pub async fn line(&mut self) -> Option<String> {
        if !self.is_asked {
            self.asks.send(()).ok()?;
            self.is_asked = true;
        }
        let line = self.lines.recv().await.flatten();
        self.is_asked = false;
        line
    }
}

fn read() -> Option<String> {
    let (mut line, mut byte) = (vec![], [0]);
    loop {
        match rustix::io::read(rustix::stdio::stdin(), &mut byte) {
            Ok(1..) if byte[0] != b'\n' => line.push(byte[0]),
            Err(error) if std::io::Error::from(error).kind() == ErrorKind::Interrupted => {}
            // The last line may have no end.
            Ok(0) | Err(_) if line.is_empty() => return None,
            _ => return Some(String::from_utf8_lossy(&line).into_owned()),
        }
    }
}
