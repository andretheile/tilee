//! The hub's socket and the token that this machine shows there. The token is read from its file for every request, so
//! that a new one needs no restart, and goes into nothing but the request.

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use bytes::Bytes;
use http_body_util::{BodyExt as _, Full, Limited};
use hyper::body::Incoming;
use hyper::client::conn::http1;
use hyper::header::{ACCEPT, AUTHORIZATION, CONNECTION, CONTENT_TYPE, HOST};
use hyper::{Method, Request, Response};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use tilee_rules::provisioning::ProvisionerToken;
use tokio::net::UnixStream;

use crate::settings::Settings;

const MOST_OF_AN_ANSWER: usize = 64 * 1024;

pub(super) struct Client {
    socket: PathBuf,
    token_file: PathBuf,
}

/// What the hub says to a request: its status, and with an error the code that names it.
#[derive(Clone, Debug)]
pub(crate) struct Answer {
    pub status: u16,
    pub code: String,
}

impl Answer {
    pub fn is_ok(&self) -> bool {
        self.status == 200
    }

    /// Whether the job is in another state at the hub than the report is for, and in which.
    pub fn is(&self, code: &str) -> bool {
        self.status == 409 && self.code == code
    }

    /// Whether the hub has no such job, or has ended it.
    pub(crate) fn job_is_over(&self) -> bool {
        self.status == 404 || self.is("job_ended")
    }

    pub(super) async fn read(response: Response<Incoming>) -> Self {
        #[derive(Deserialize)]
        struct Refused {
            error: Reason,
        }
        #[derive(Deserialize)]
        struct Reason {
            code: String,
        }
        let status = response.status().as_u16();
        let refused = body_of(response).await.ok().and_then(|body| serde_json::from_slice(&body).ok());
        Self { status, code: refused.map_or_else(String::new, |Refused { error }| error.code.chars().take(60).collect()) }
    }
}

impl Client {
    pub fn new(settings: &Settings) -> Self {
        Self { socket: settings.socket.clone(), token_file: settings.token_file.clone() }
    }

    /// The jobs of this machine, as a stream that stays open.
    pub async fn jobs(&self) -> Result<Response<Incoming>> {
        self.request(Method::GET, "/api/provisioner/jobs", Bytes::new()).await
    }

    pub async fn send(&self, method: Method, path: &str, body: &impl Serialize) -> Result<Answer> {
        let answered = async { Ok(Answer::read(self.request(method, path, serde_json::to_vec(body)?.into()).await?).await) };
        in_time(Duration::from_secs(30), answered).await
    }

    pub async fn command(&self, arguments: &[&str]) -> Result<Option<CommandsAnswer>> {
        let command = serde_json::json!({ "args": arguments });
        // The hub may wake a workspace for it.
        in_time(Duration::from_secs(100), async {
            let response = self.request(Method::POST, "/api/provisioner/admin", command.to_string().into()).await?;
            let is_answer = response.status() == 200;
            let body = body_of(response).await?;
            Ok(serde_json::from_slice(&body).ok().filter(|_| is_answer))
        })
        .await
    }

    async fn request(&self, method: Method, path: &str, body: Bytes) -> Result<Response<Incoming>> {
        let token = read_token(&self.token_file)?;
        let request = Request::builder()
            .method(&method)
            .uri(path)
            .header(HOST, "localhost")
            .header(AUTHORIZATION, format!("Bearer {}", token.secret()))
            .header(ACCEPT, if method == Method::GET { "text/event-stream" } else { "application/json" })
            .header(CONTENT_TYPE, "application/json")
            .header(CONNECTION, "close")
            .body(Full::new(body))?;
        let stream = UnixStream::connect(&self.socket).await.with_context(|| format!("the hub's socket {} cannot be reached", self.socket.display()))?;
        let (mut sender, connection) = http1::handshake(TokioIo::new(stream)).await?;
        // It ends with the answer, or when nobody reads that any more.
        tokio::spawn(connection);
        Ok(sender.send_request(request).await?)
    }
}

/// How a command ended at the hub, and what it wrote.
#[derive(Deserialize)]
pub(crate) struct CommandsAnswer {
    pub code: u8,
    pub out: Vec<String>,
    pub err: Vec<String>,
}

async fn in_time<T>(within: Duration, answered: impl Future<Output = Result<T>>) -> Result<T> {
    tokio::time::timeout(within, answered).await.context("the hub did not answer in time")?
}

async fn body_of(response: Response<Incoming>) -> Result<Bytes> {
    let body = Limited::new(response.into_body(), MOST_OF_AN_ANSWER).collect().await;
    Ok(body.map_err(|error| anyhow::anyhow!(error))?.to_bytes())
}

/// The token that this machine shows the hub. An error says nothing of what the file holds.
pub(crate) fn read_token(file: &Path) -> Result<ProvisionerToken> {
    let mut text = String::new();
    // A token is 46 characters, so whatever is much longer is none.
    let read = std::fs::File::open(file).and_then(|file| file.take(256).read_to_string(&mut text));
    read.with_context(|| format!("the token file {} cannot be read", file.display()))?;
    let Ok(token) = text.trim().try_into() else {
        bail!("the token file {} does not hold a provisioner token (bp_ and 43 url-safe characters)", file.display());
    };
    Ok(token)
}

/// Puts a token into its file, for this user alone.
pub(crate) fn store_token(file: &Path, token: &ProvisionerToken) -> Result<()> {
    let text = format!("{}\n", token.secret());
    tilee_disk::replace_synced(file, text.as_bytes(), 0o400).with_context(|| format!("the token file {} cannot be written", file.display()))
}
