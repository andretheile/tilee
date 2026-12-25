//! Carrying the bytes of a connection between the two ends.

use std::io;
use std::time::Duration;

use socket2::{SockRef, TcpKeepalive};
use tokio::io::{AsyncRead, AsyncWrite, copy_bidirectional_with_sizes};
use tokio::net::TcpStream;

const BUFFER: usize = 16 * 1024;

/// How long the other machine may be silent to our questions, or leave what we sent unanswered, before a
/// connection counts as cut. The hub believes meanwhile that the workspaces behind it are there.
const SILENT: Duration = Duration::from_secs(30);

/// Sets a connection between the two machines up to notice when the other one is gone.
pub(crate) fn notice_loss(socket: &TcpStream) -> io::Result<()> {
    socket.set_nodelay(true)?;
    let socket = SockRef::from(socket);
    socket.set_tcp_keepalive(&TcpKeepalive::new().with_time(SILENT / 2).with_interval(SILENT / 6).with_retries(3))?;
    socket.set_tcp_user_timeout(Some(SILENT))
}

/// Carries everything both ways until both sides have ended, or one of them broke.
pub async fn carry<A, B>(mut a: A, mut b: B) -> io::Result<()>
where
    A: AsyncRead + AsyncWrite + Unpin,
    B: AsyncRead + AsyncWrite + Unpin,
{
    copy_bidirectional_with_sizes(&mut a, &mut b, BUFFER, BUFFER).await.map(|_| ())
}
