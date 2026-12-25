//! Carries what there is to say to other servers, one request at a time to each, and how it went back to the records. Also
//! fetches the list of official releases, by which the records know whose build is one.

use std::sync::{Arc, PoisonError};
use std::time::Duration;

use axum::http::{HeaderMap, HeaderName, HeaderValue, header};
use tilee_kit::Answer;
use tilee_net::{Ask, Failure, StatusCode, Url};
use tilee_servers::signed::Headers;
use tilee_servers::{CARD_MOST, Due, MESSAGE_MOST, Sending, Servers, Signed};
use tokio::time::Instant;

use super::{HOUR, MINUTE, OtherServers, build};

/// What is due goes when something comes up, when its time has come, and at least this often.
const SEND: &str = "servers.send";
/// The longest that a request to another server may take, and one for its card, for which a person may be waiting.
const ANSWER_WITHIN: Duration = Duration::from_secs(20);
const CARD_WITHIN: Duration = Duration::from_secs(10);
/// The newest list of official releases stands beside the newest release.
const RELEASES: &str = "releases/latest/download/releases.json";
const RELEASES_MOST: usize = 4 * 1024 * 1024;
const RELEASES_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// So many addresses may lead from one to the next before the list is there.
const STEPS: usize = 5;

/// The three headers by which a message is known to be from its server.
const SIGNED_BY: [HeaderName; 3] = [HeaderName::from_static("content-digest"), HeaderName::from_static("signature-input"), HeaderName::from_static("signature")];

/// The headers that sign a message, of all that came with it.
pub(super) fn signature_in(headers: &HeaderMap) -> Headers {
    let [content_digest, signature_input, signature] = SIGNED_BY.map(|name| headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or_default().to_owned());
    Headers { content_digest, signature_input, signature }
}

/// The same as they are sent. One that is empty is not.
pub(super) fn as_headers(Headers { content_digest, signature_input, signature }: &Headers) -> HeaderMap {
    let all = SIGNED_BY.into_iter().zip([content_digest, signature_input, signature]).filter(|(_, value)| !value.is_empty());
    all.filter_map(|(name, value)| Some((name, HeaderValue::from_str(value).ok()?))).collect()
}

impl OtherServers {
    pub(super) fn begins_to_carry(self: &Arc<Self>) {
        let work = &self.kit.work;
        let weak = Arc::downgrade(self);
        let sends = work.every(SEND, MINUTE, move || {
            let this = weak.upgrade();
            async move { if let Some(this) = this { this.send().await } else { Ok(()) } }
        });
        let weak = Arc::downgrade(self);
        let hourly = work.every("servers.hourly", HOUR, move || {
            let this = weak.upgrade();
            async move { if let Some(this) = this { this.every_hour().await } else { Ok(()) } }
        });
        // What was due when the hub ended last waits for nothing.
        sends.soon();
        hourly.soon();
        let mut later = self.later.subscribe();
        work.stay(async move {
            let mut at = None;
            loop {
                let comes = async { if let Some(at) = at { tokio::time::sleep_until(at).await } else { std::future::pending().await } };
                tokio::select! {
                    changed = later.changed() => match changed {
                        Ok(()) => at = *later.borrow_and_update(),
                        Err(_) => return,
                    },
                    () = comes => {
                        at = None;
                        sends.soon();
                    }
                }
            }
        });
    }

    /// There may be something to send.
    pub(super) fn send_soon(&self) {
        self.kit.work.soon(SEND);
    }

    async fn send(self: Arc<Self>) -> Answer<()> {
        let Due { sendings, wait } = self.records(Servers::due).await?;
        self.later.send_replace(wait.map(|wait| Instant::now() + Duration::from_millis(wait.max(0).cast_unsigned())));
        for sending in sendings {
            let this = Arc::clone(&self);
            self.kit.work.begin(async move {
                this.carry(sending).await;
                // There may be more for the same server.
                this.send_soon();
            });
        }
        Ok(())
    }

    /// One request to another server. How it went is known to the records then, and what came of it to people.
    pub(super) async fn carry(self: &Arc<Self>, sending: Sending) {
        let id = sending.id;
        let answer = self.request(sending).await;
        match self.records(move |servers| servers.sent(&id, answer.as_ref())).await {
            Ok(news) => self.tell(news),
            Err(why) => self.kit.log.warn("servers.answer-failed", &[("error", &why)]),
        }
    }

    /// `None` when nothing came that is an answer, whatever the reason: the records try again.
    async fn request(&self, Sending { to, path, message, .. }: Sending) -> Option<tilee_servers::Answer> {
        let url = Url::parse(&format!("https://{to}{path}")).ok()?;
        let (ask, within, most) = match message {
            None => (Ask::get(url), CARD_WITHIN, CARD_MOST),
            Some(Signed { headers, body }) => {
                let mut ask = Ask::post(url, "application/json", body);
                ask.headers.extend(as_headers(&headers));
                (ask, ANSWER_WITHIN, MESSAGE_MOST)
            }
        };
        let answer = self.net.ask(ask.with(header::ACCEPT, "application/json").with(header::USER_AGENT, "Tilee"), within).await.ok()?;
        let (status, headers) = (answer.status.as_u16(), signature_in(&answer.headers));
        let body = answer.bytes(most).await.ok()?;
        Some(tilee_servers::Answer { status, headers, body: String::from_utf8_lossy(&body).into_owned() })
    }

    async fn every_hour(self: Arc<Self>) -> Answer<()> {
        let news = self.records(Servers::sweep).await?;
        self.tell(news);
        self.read_releases().await;
        Ok(())
    }

    /// The last list that could be read stands until the next one is.
    async fn read_releases(&self) {
        let now = self.kit.clock.now();
        let read = || self.releases_read.lock().unwrap_or_else(PoisonError::into_inner);
        if read().is_some_and(|last| now < last + RELEASES_EVERY) {
            return;
        }
        let failed = |why: &dyn std::fmt::Display| self.kit.log.warn("servers.releases-failed", &[("error", why)]);
        match self.releases().await {
            // There is none before the first release that is signed.
            Err(Failure::Status { status: StatusCode::NOT_FOUND, .. }) => (),
            Err(why) => failed(&why),
            Ok(list) => match self.records(move |servers| servers.set_releases(&list)).await {
                Ok(()) => *read() = Some(now),
                Err(why) => failed(&why),
            },
        }
    }

    /// A file of a release is where the release's address leads: at GitHub, and nowhere else.
    async fn releases(&self) -> Result<String, Failure> {
        let nowhere = |at: &str, problem| Failure::Address { at: at.to_owned(), problem };
        let address = format!("{}/{RELEASES}", build::SOURCE);
        let mut url = Url::parse(&address).map_err(|_| nowhere(&address, "it is no address"))?;
        for _ in 0..STEPS {
            let ask = Ask::get(url.clone()).with(header::ACCEPT, "application/json, application/octet-stream").with(header::USER_AGENT, "Tilee");
            let answer = self.net.ask(ask, ANSWER_WITHIN).await?;
            if answer.status == StatusCode::OK {
                return Ok(String::from_utf8_lossy(&answer.bytes(RELEASES_MOST).await?).into_owned());
            }
            let host = answer.host().to_owned();
            let Some(leads) = answer.header(header::LOCATION).filter(|_| answer.status.is_redirection()) else { return Err(Failure::Status { host, status: answer.status }) };
            url = url.join(leads).map_err(|_| nowhere(&host, "it leads to no address"))?;
            if url.scheme() != "https" || !url.host_str().is_some_and(|host| host == "github.com" || host.ends_with(".githubusercontent.com")) {
                return Err(nowhere(&host, "it leads away from GitHub"));
            }
        }
        Err(nowhere(&address, "it leads from one address to the next too often"))
    }
}
