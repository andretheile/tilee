//! The connections of the browsers, the workspaces and the proxy.

use std::convert::Infallible;
use std::io;
use std::net::SocketAddr;
use std::pin::{Pin, pin};
use std::sync::Arc;
use std::task::{Context, Poll, ready};
use std::time::Duration;

use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use tilee_log::Log;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, watch};
use tokio::time::{Instant, Sleep, sleep};

use crate::pass::Hub;

/// A connection whose reader takes nothing at all for this long is cut.
const STUCK: Duration = Duration::from_secs(120);
/// The most that is kept of a request's headers, and of an answer on its way out. The hub's own limit for
/// headers is smaller, and its refusal is the one a caller gets.
const BUFFER: usize = 128 * 1024;
/// How long to wait when the system gives no connection (too many open files).
const NO_CONNECTION: Duration = Duration::from_millis(200);

/// Answers on `listener` until the hub stops.
pub async fn accept(listener: TcpListener, hub: Hub, headers: Duration, mut stopping: watch::Receiver<()>, log: Log) {
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            _ = stopping.changed() => return,
        };
        match accepted {
            Ok((connection, peer)) => {
                tokio::spawn(serve(connection, peer, hub.clone(), headers, stopping.clone()));
            }
            // One caller's connection that broke before it was taken says nothing about the next.
            Err(error) if matches!(error.kind(), io::ErrorKind::ConnectionAborted | io::ErrorKind::ConnectionReset) => {}
            Err(error) => {
                log.seldom("connection.refused", &[("error", &error)]);
                sleep(NO_CONNECTION).await;
            }
        }
    }
}

async fn serve(connection: TcpStream, peer: SocketAddr, hub: Hub, headers: Duration, mut stopping: watch::Receiver<()>) {
    // Small events go out at once.
    let _ = connection.set_nodelay(true);
    let cut = Arc::new(Notify::new());
    let service = service_fn(|request| {
        let (hub, cut) = (hub.clone(), cut.clone());
        async move { Ok::<_, Infallible>(hub.answer(request, peer, cut).await) }
    });
    let mut serving =
        pin!(http1::Builder::new().timer(TokioTimer::new()).header_read_timeout(headers).max_buf_size(BUFFER).serve_connection(TokioIo::new(Unstuck::new(connection)), service));
    let mut stops = false;
    loop {
        tokio::select! {
            // A caller that breaks off, or sends what is not HTTP, is its own business.
            _ = serving.as_mut() => return,
            () = cut.notified() => return,
            _ = stopping.changed(), if !stops => {
                stops = true;
                serving.as_mut().graceful_shutdown();
            }
        }
    }
}

/// A connection that fails once its reader has taken nothing for [`STUCK`].
struct Unstuck {
    connection: TcpStream,
    waits: Option<Pin<Box<Sleep>>>,
}

impl Unstuck {
    fn new(connection: TcpStream) -> Self {
        Self { connection, waits: None }
    }

    fn within(&mut self, cx: &mut Context<'_>, written: Poll<io::Result<usize>>) -> Poll<io::Result<usize>> {
        if written.is_ready() {
            self.waits = None;
            return written;
        }
        let waits = self.waits.get_or_insert_with(|| Box::pin(tokio::time::sleep_until(Instant::now() + STUCK)));
        ready!(waits.as_mut().poll(cx));
        Poll::Ready(Err(io::ErrorKind::TimedOut.into()))
    }
}

impl AsyncRead for Unstuck {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, into: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.connection).poll_read(cx, into)
    }
}

impl AsyncWrite for Unstuck {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, bytes: &[u8]) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.connection).poll_write(cx, bytes);
        self.within(cx, written)
    }

    fn poll_write_vectored(mut self: Pin<&mut Self>, cx: &mut Context<'_>, parts: &[io::IoSlice<'_>]) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.connection).poll_write_vectored(cx, parts);
        self.within(cx, written)
    }

    fn is_write_vectored(&self) -> bool {
        self.connection.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.connection).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.connection).poll_shutdown(cx)
    }
}
