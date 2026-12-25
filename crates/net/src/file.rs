//! A file at an address that somebody else chose: a gallery's, a tile's library, an app's description.

use std::time::Duration;

use bytes::Bytes;
use hyper::StatusCode;
use hyper::header::{ACCEPT, CONTENT_ENCODING, USER_AGENT};
use url::Url;

use crate::connect::Net;
use crate::request::{Ask, Failure};

/// How a file is asked for.
#[derive(Clone, Copy, Debug)]
pub struct File {
    /// The name the hub gives itself, which says nothing of it, its address or its people.
    pub client: &'static str,
    pub accept: &'static str,
    /// Who is said to be where the address says, when it leads elsewhere: "a file is".
    pub stays: &'static str,
    pub within: Duration,
    pub most: usize,
}

/// Why a file would not be fetched from an address at all.
pub fn file_problem(url: &Url) -> Option<&'static str> {
    if url.scheme() != "https" {
        Some("it must be an https address")
    } else if !url.username().is_empty() || url.password().is_some() {
        Some("it may not carry a name or a password")
    } else if url.query().is_some_and(|query| !query.is_empty()) || url.fragment().is_some_and(|fragment| !fragment.is_empty()) {
        Some("it may not have a query or a fragment")
    } else {
        None
    }
}

impl Net {
    /// Fetches a file. Every status but 200 is a failure, a redirect as well, and so is a file that comes
    /// packed: nothing is unpacked here. What its bytes hold is the caller's to check.
    pub async fn file(&self, url: &Url, file: &File) -> Result<Bytes, Failure> {
        if let Some(problem) = file_problem(url) {
            return Err(Failure::Address { at: url.origin().ascii_serialization(), problem });
        }
        let ask = Ask::get(url.clone()).with(USER_AGENT, file.client).with(ACCEPT, file.accept);
        let answer = self.ask(ask, file.within).await?;
        let (host, status) = (answer.host().to_owned(), answer.status);
        if status.is_redirection() {
            return Err(Failure::Redirect { host, status, stays: file.stays });
        }
        if status != StatusCode::OK {
            return Err(Failure::Status { host, status });
        }
        let encoding = answer.header(CONTENT_ENCODING).unwrap_or_default().trim().to_ascii_lowercase();
        if !matches!(&encoding[..], "" | "identity") {
            return Err(Failure::Encoded { host, encoding: encoding.chars().take(20).collect() });
        }
        answer.bytes(file.most).await
    }
}
