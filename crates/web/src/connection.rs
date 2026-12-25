//! One connection of a browser, a workspace or a proxy, from the first byte to the last.

use std::convert::Infallible;
use std::io;
use std::pin::{Pin, pin};
use std::sync::Arc;
use std::task::{Context, Poll, ready};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{Request, Response, header};
use http_body::{Body as _, Frame, SizeHint};
use http_body_util::BodyExt as _;
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpStream, UnixStream};
use tokio::sync::Notify;
use tokio::time::{Instant, Sleep, sleep, sleep_until, timeout};
use tokio_util::either::Either;
use tokio_util::sync::CancellationToken;

/// A connection whose reader takes nothing at all for this long is cut.
const STUCK: Duration = Duration::from_secs(120);
/// The most that is kept of a request's headers, and of an answer on its way out.
const BUFFER: usize = 128 * 1024;
/// How long the rest of a body is taken that nobody wants, and how much of it.
const UNWANTED: (Duration, usize) = (Duration::from_secs(30), 8 << 20);
/// How long whoever sends more than that has for reading the answer, before the connection ends.
const READS: Duration = Duration::from_secs(2);

/// Ends the connection that a request came over, whatever is still on its way. A request has it as an extension.
#[derive(Clone, Default)]
pub(crate) struct Cut(Arc<Notify>);

impl Cut {
    pub fn now(&self) {
        self.0.notify_one();
    }

    pub async fn cut(&self) {
        self.0.notified().await;
    }
}

/// When the server stops: first no new request, and then no connection.
#[derive(Clone, Default)]
pub(crate) struct Stopping {
    pub gently: CancellationToken,
    pub now: CancellationToken,
}

/// It goes over a port, or over a socket on this machine.
pub(crate) type Connection = Either<TcpStream, UnixStream>;

/// Answers the requests of one connection until it ends. `headers` is how long those of one request may take.
pub(crate) async fn serve<F>(connection: Connection, headers: Duration, stopping: Stopping, answer: impl Fn(Request<Body>) -> F)
where
    F: Future<Output = Response<Body>>,
{
    if let Either::Left(connection) = &connection {
        // Small events go out at once.
        _ = connection.set_nodelay(true);
    }
    let cut = Cut::default();
    let service = service_fn(|mut request: Request<Incoming>| {
        request.extensions_mut().insert(cut.clone());
        // Who waits for a word before sending a body sends none when it is refused.
        let waits = request.headers().contains_key(header::EXPECT);
        let answer = answer(request.map(|body| Body::new(Wanted { body: Some(body), waits })));
        async { Ok::<_, Infallible>(answer.await) }
    });
    let mut http = http1::Builder::new();
    http.timer(TokioTimer::new()).header_read_timeout(headers).max_buf_size(BUFFER);
    let mut serving = pin!(http.serve_connection(TokioIo::new(Unstuck { connection, waits: None }), service));
    let mut stops = false;
    loop {
        tokio::select! {
            // A caller that breaks off, or sends what is not HTTP, is its own business.
            _ = serving.as_mut() => return,
            () = cut.cut() => return,
            () = stopping.now.cancelled() => return,
            () = stopping.gently.cancelled(), if !stops => {
                stops = true;
                serving.as_mut().graceful_shutdown();
            }
        }
    }
}

/// The body of a request. The rest of one that nobody wants is taken all the same, for a while: a connection that is
/// closed while its caller still sends may lose the answer that says why.
struct Wanted {
    body: Option<Incoming>,
    waits: bool,
}

impl http_body::Body for Wanted {
    type Data = Bytes;
    type Error = hyper::Error;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, hyper::Error>>> {
        self.waits = false;
        self.body.as_mut().map_or(Poll::Ready(None), |body| Pin::new(body).poll_frame(cx))
    }

    fn is_end_stream(&self) -> bool {
        self.body.as_ref().is_none_or(Incoming::is_end_stream)
    }

    fn size_hint(&self) -> SizeHint {
        self.body.as_ref().map_or_else(|| SizeHint::with_exact(0), Incoming::size_hint)
    }
}

impl Drop for Wanted {
    fn drop(&mut self) {
        let Some(mut rest) = self.body.take().filter(|body| !self.waits && !body.is_end_stream()) else { return };
        if let Ok(here) = tokio::runtime::Handle::try_current() {
            let (long, much) = UNWANTED;
            here.spawn(timeout(long, async move {
                let mut taken = 0;
                while let Some(Ok(frame)) = rest.frame().await {
                    taken += frame.data_ref().map_or(0, Bytes::len);
                    if taken > much {
                        // Nothing more is taken, which holds the sender up.
                        return sleep(READS).await;
                    }
                }
            }));
        }
    }
}

/// A connection that fails once its reader has taken nothing for [`STUCK`].
struct Unstuck {
    connection: Connection,
    waits: Option<Pin<Box<Sleep>>>,
}

impl Unstuck {
    fn within(&mut self, cx: &mut Context<'_>, written: Poll<io::Result<usize>>) -> Poll<io::Result<usize>> {
        if written.is_ready() {
            self.waits = None;
            return written;
        }
        let waits = self.waits.get_or_insert_with(|| Box::pin(sleep_until(Instant::now() + STUCK)));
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
