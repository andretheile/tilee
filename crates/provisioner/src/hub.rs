//! The connection to the hub, over its socket. The provisioner listens on nothing: it holds a stream open on which the
//! hub writes the jobs of this machine, and tells how they go with requests of its own.
//!
//! What is told waits here until the hub has taken it, over every interruption. Nobody else has to know whether there is
//! a connection.

mod client;
mod events;
mod outbox;

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use http_body_util::BodyExt as _;
use hyper::Method;
use tilee_clock::{Clock, Time};
use tilee_log::Log;
use tilee_rules::provisioning::{Delivery, Inventory, JobId, NoJob, Report};
use tokio::sync::{Notify, watch};
use tokio::time::{sleep, timeout};

use self::client::Client;
pub(crate) use self::client::{Answer, CommandsAnswer, read_token, store_token};
use self::events::{Event, Events};
use self::outbox::{Next, Outbox, Queued};
use crate::settings::Settings;

/// So long between two tries to connect, twice as long after each that failed, up to the most.
const FIRST_WAIT: Duration = Duration::from_secs(1);
const LONGEST_WAIT: Duration = Duration::from_secs(30);
/// The hub shows every 25 seconds that it is there.
const SILENCE: Duration = Duration::from_secs(75);
/// So long nothing is told after a request did not reach the hub at all.
const AFTER_A_FAILURE: Duration = Duration::from_secs(5);
/// A new connection makes the hub write its jobs again, so it is asked for no more often than this.
const BETWEEN_NEW_CONNECTIONS: Duration = Duration::from_secs(5 * 60);

/// What comes from the hub.
pub(crate) enum Heard {
    Connected,
    Job(Result<Delivery, NoJob>),
    Answer(JobId, Report, Answer),
}

pub(crate) struct Hub {
    client: Client,
    clock: Clock,
    log: Log,
    /// Since when there is a connection.
    connected: watch::Sender<Option<Time>>,
    outbox: Mutex<Outbox>,
    /// There is something new in the outbox.
    news: Notify,
    /// The connection is to be made anew.
    anew: Notify,
    made_anew: Mutex<Option<Instant>>,
}

/// One of the hub's own commands for the administrator, for a script on a machine that has no hub. None when the hub
/// gives no answer that is one.
pub(crate) async fn ask_hub(settings: &Settings, arguments: &[&str]) -> anyhow::Result<Option<CommandsAnswer>> {
    Client::new(settings).command(arguments).await
}

impl Hub {
    pub fn new(settings: &Settings, clock: Clock, log: Log) -> Self {
        Self {
            client: Client::new(settings),
            clock,
            log,
            connected: watch::Sender::new(None),
            outbox: Mutex::default(),
            news: Notify::new(),
            anew: Notify::new(),
            made_anew: Mutex::default(),
        }
    }

    /// Holds the connection and tells what there is to tell, until [`Hub::close`] was called and every job was tried once
    /// more. One thing after the other is `heard`, and before the next is told or read.
    pub async fn run(&self, heard: impl Fn(Heard)) {
        tokio::select! {
            () = self.listen(&heard) => {}
            () = self.send(&heard) => {}
        }
        self.connected.send_replace(None);
    }

    pub fn close(&self) {
        self.outbox().is_closing = true;
        self.news.notify_one();
    }

    pub(crate) fn connected_since(&self) -> Option<Time> {
        *self.connected.borrow()
    }

    pub fn tell(&self, job: JobId, report: Report) {
        self.outbox().tell(job, report);
        self.news.notify_one();
    }

    /// Nothing that waits to be told of this job matters any more.
    pub fn forget(&self, job: &JobId) {
        self.outbox().forget(job);
    }

    /// Shows the hub what this machine has, if that could be found out. When it does not get there, the next one will.
    pub async fn show(&self, inventory: anyhow::Result<Inventory>) {
        let sent = async {
            let inventory = inventory?;
            let answer = self.client.send(Method::PUT, "/api/provisioner/inventory", &inventory).await?;
            anyhow::Ok((answer, inventory.workspaces.len()))
        };
        match sent.await {
            Ok((answer, workspaces)) if answer.is_ok() => self.log.info("inventory.sent", &[("workspaces", &workspaces)]),
            Ok((answer, _)) => self.log.warn("inventory.refused", &[("status", &answer.status), ("code", &answer.code)]),
            Err(error) => self.log.warn("inventory.failed", &[("error", &format!("{error:#}"))]),
        }
    }

    /// Makes the connection anew, because the hub writes some things only then.
    pub(crate) fn connect_anew(&self, reason: &str) {
        let mut made = self.made_anew.lock().unwrap_or_else(PoisonError::into_inner);
        if self.connected_since().is_none() || made.is_some_and(|at| at.elapsed() < BETWEEN_NEW_CONNECTIONS) {
            return;
        }
        *made = Some(Instant::now());
        self.log.info("hub.reconnect", &[("reason", &reason)]);
        self.anew.notify_one();
    }

    fn outbox(&self) -> MutexGuard<'_, Outbox> {
        self.outbox.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn listen(&self, heard: &impl Fn(Heard)) {
        let mut wait = FIRST_WAIT;
        loop {
            let reason = self.hold_a_connection(heard).await;
            let was_connected = self.connected.send_replace(None).is_some();
            if was_connected {
                wait = FIRST_WAIT;
            }
            let event = if was_connected { "hub.disconnected" } else { "hub.connect-failed" };
            self.log.warn(event, &[("reason", &format!("{reason:#}")), ("retryInMs", &wait.as_millis())]);
            sleep(wait).await;
            wait = (wait * 2).min(LONGEST_WAIT);
        }
    }

    /// Reads the jobs until there is a reason not to go on.
    async fn hold_a_connection(&self, heard: &impl Fn(Heard)) -> anyhow::Error {
        let mut response = match timeout(SILENCE, self.client.jobs()).await {
            Ok(Ok(response)) => response,
            Ok(Err(error)) => return error,
            Err(_) => return anyhow::anyhow!("the hub did not answer in time"),
        };
        if response.status() != 200 {
            let Answer { status, code } = Answer::read(response).await;
            if status == 401 {
                self.log.error("hub.token-refused", &[("message", &"make a new token: scripts/start-provisioner --new-token")]);
            }
            return anyhow::anyhow!("the hub answered {}", format!("{status} {code}").trim_end());
        }
        self.connected.send_replace(Some(self.clock.now()));
        self.log.info("hub.connected", &[]);
        heard(Heard::Connected);
        let mut events = Events::default();
        loop {
            let frame = tokio::select! {
                () = self.anew.notified() => return anyhow::anyhow!("connecting again"),
                frame = timeout(SILENCE, response.frame()) => frame,
            };
            match frame {
                Err(_) => return anyhow::anyhow!("no keep-alive from the hub"),
                Ok(None) => return anyhow::anyhow!("the hub closed the stream"),
                Ok(Some(Err(error))) => return error.into(),
                Ok(Some(Ok(frame))) => events.read(frame.data_ref().map_or(&[][..], |bytes| bytes), |event| match event {
                    Event::Read { name, data } if name == "job" => heard(Heard::Job(Delivery::read(&data))),
                    Event::Read { name, .. } => self.log.warn("hub.event-ignored", &[("event", &name.chars().take(40).collect::<String>())]),
                    Event::GivenUp(reason) => self.log.warn("hub.event-dropped", &[("reason", &reason)]),
                }),
            }
        }
    }

    async fn send(&self, heard: &impl Fn(Heard)) {
        let mut connected = self.connected.subscribe();
        loop {
            let (next, is_closing) = {
                let outbox = self.outbox();
                (outbox.next(Instant::now()), outbox.is_closing)
            };
            let is_connected = self.connected_since().is_some();
            match next {
                Next::Send(job, queued) if is_connected => {
                    if self.send_one(&job, queued, heard).await {
                        continue;
                    }
                    if is_closing {
                        return;
                    }
                    // A new connection is a reason to try before that.
                    connected.mark_unchanged();
                    _ = timeout(AFTER_A_FAILURE, connected.changed()).await;
                }
                _ if is_closing => return,
                Next::At(at) if is_connected => _ = timeout(at.saturating_duration_since(Instant::now()), self.news.notified()).await,
                _ => tokio::select! {
                    _ = connected.changed() => {}
                    () = self.news.notified() => {}
                },
            }
        }
    }

    /// False when no request gets through to the hub now, for whatever job.
    async fn send_one(&self, job: &JobId, Queued { number, report }: Queued, heard: &impl Fn(Heard)) -> bool {
        let answer = match self.client.send(Method::POST, &format!("/api/provisioner/jobs/{job}/events"), &report).await {
            Ok(answer) => answer,
            Err(error) => {
                self.log.warn("report.failed", &[("id", job), ("error", &format!("{error:#}"))]);
                return false;
            }
        };
        let fields: &[(&str, &dyn std::fmt::Display)] = &[("id", job), ("status", &answer.status), ("code", &answer.code)];
        match answer.status {
            401 | 403 => {
                self.log.warn("report.failed", fields);
                return false;
            }
            429 | 500.. => {
                let is_told_later = self.outbox().refused(job, number, Instant::now());
                self.log.warn(if is_told_later { "report.failed" } else { "report.dropped" }, fields);
            }
            _ => {
                let counts = self.outbox().answered(job, number);
                if counts && !answer.is_ok() {
                    self.log.warn("report.refused", fields);
                }
                if counts {
                    heard(Heard::Answer(job.clone(), report, answer));
                }
            }
        }
        true
    }
}
