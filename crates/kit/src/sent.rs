//! The body of a request.

use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::{FromRequest, Request};
use axum::http::{HeaderMap, StatusCode, header};
use http_body_util::BodyExt as _;
use serde::de::DeserializeOwned;
use serde_json::Value;
use serde_path_to_error::Segment;
use tokio::time::{Instant, timeout_at};

use crate::Tuning;
use crate::refusal::{Answer, Refusal};

/// How long a request may take to come in whole, unless its route gives it longer.
const WHOLE: Duration = Duration::from_secs(30);

/// What a request sent, not read yet. Whoever reads it says how much it may be, and reads no more than that.
pub struct Sent {
    body: Body,
    declared: Option<u64>,
    until: Instant,
    /// The code with which JSON of another form is refused.
    wrong: &'static str,
}

impl Sent {
    /// Gives it this long to come in, for a file, which takes its time on a slow connection.
    #[must_use]
    pub fn within(self, limit: Duration) -> Self {
        Self { until: Instant::now() + limit, ..self }
    }

    /// How many bytes it says it is, if it says so.
    #[must_use]
    pub fn declared(&self) -> Option<u64> {
        self.declared
    }

    /// How much it is at the most, as far as that is known before it is read, when no more than `most` is taken.
    #[must_use]
    pub fn at_most(&self, most: usize) -> usize {
        self.declared.and_then(|declared| usize::try_from(declared).ok()).map_or(most, |declared| declared.min(most))
    }

    /// Has JSON of another form refused with this code, and not with `invalid_body`.
    #[must_use]
    pub fn refused_as(self, wrong: &'static str) -> Self {
        Self { wrong, ..self }
    }

    /// The JSON that was sent: 400 `invalid_json`, or 400 `invalid_body` with what is wrong with it and where.
    pub async fn json<T: DeserializeOwned>(self, most: usize) -> Answer<T> {
        let wrong = self.wrong;
        read_json(&self.bytes(most).await?, wrong)
    }

    /// The same for a route that needs no body: nothing sent is what `T` is without anything said.
    pub async fn json_if_any<T: DeserializeOwned + Default>(self, most: usize) -> Answer<T> {
        let wrong = self.wrong;
        let bytes = self.bytes(most).await?;
        if bytes.trim_ascii().is_empty() { Ok(T::default()) } else { read_json(&bytes, wrong) }
    }

    /// All of it: 413 `payload_too_large` when it is more than `most` bytes, and 408 `too_slow` when it does not come in
    /// time.
    pub async fn bytes(self, most: usize) -> Answer<Bytes> {
        let mut parts = self.parts(most)?;
        let mut whole = Vec::new();
        while let Some(part) = parts.next().await? {
            whole.extend_from_slice(&part);
        }
        Ok(whole.into())
    }

    /// It in parts, as they come, for what is too large to be held. The same is refused as with [`Self::bytes`].
    pub fn parts(self, most: usize) -> Answer<Parts> {
        if self.declared.is_some_and(|declared| declared > most as u64) {
            return Err(too_large(most));
        }
        Ok(Parts { body: self.body, until: self.until, most, left: most })
    }
}

pub struct Parts {
    body: Body,
    until: Instant,
    most: usize,
    left: usize,
}

impl Parts {
    /// The next part; `None` after the last.
    pub async fn next(&mut self) -> Answer<Option<Bytes>> {
        loop {
            let frame = timeout_at(self.until, self.body.frame())
                .await
                .map_err(|_| Refusal::new(StatusCode::REQUEST_TIMEOUT, "too_slow", "the request took too long to arrive; try again, on a better connection if you can"))?;
            let Some(frame) = frame else { return Ok(None) };
            // The connection broke off: nobody hears the answer.
            let frame = frame.map_err(|_| Refusal::invalid("invalid_body", "the body did not arrive whole"))?;
            let Ok(part) = frame.into_data() else { continue };
            self.left = self.left.checked_sub(part.len()).ok_or_else(|| too_large(self.most))?;
            return Ok(Some(part));
        }
    }
}

/// The JSON in a body that came in, refused as [`Sent::json`] refuses it, with the code `wrong` when it has another form.
pub fn read_json<T: DeserializeOwned>(bytes: &[u8], wrong: &str) -> Answer<T> {
    let not_json = || Refusal::invalid("invalid_json", "the body must be JSON");
    let mut json = serde_json::Deserializer::from_slice(bytes);
    let read = serde_path_to_error::deserialize(&mut json).map_err(|error| if error.inner().is_data() { Refusal::invalid(wrong, misfit(error)) } else { not_json() })?;
    json.end().map_err(|_| not_json())?;
    Ok(read)
}

/// Reads a part of a JSON whose form depends on what is in it, for the `TryFrom<Value>` of its type. The error says where
/// inside of the part it is, and begins with a dot then: [`misfit`] puts it behind the place of the part.
pub fn read_part<T: DeserializeOwned>(part: Value) -> Result<T, String> {
    serde_path_to_error::deserialize(part).map_err(|error| {
        let (place, what) = place_and_what(error);
        if place.is_empty() { what } else { format!(".{place}: {what}") }
    })
}

/// What is wrong with a JSON, and where: `things.1.count: it is missing`.
pub(crate) fn misfit(error: serde_path_to_error::Error<serde_json::Error>) -> String {
    let (place, what) = place_and_what(error);
    if place.is_empty() || what.starts_with('.') { place + &what } else { format!("{place}: {what}") }
}

fn place_and_what(error: serde_path_to_error::Error<serde_json::Error>) -> (String, String) {
    let place = error.path().iter().map(|part| match part {
        Segment::Seq { index } => index.to_string(),
        other => other.to_string(),
    });
    let mut place = place.collect::<Vec<_>>();
    // Where in the text it stands says nothing to somebody who made it with a program.
    let what = error.into_inner().to_string();
    let mut what = what.rsplit_once(" at line ").map_or(what.as_str(), |(what, _)| what);
    if let Some(field) = what.strip_prefix("missing field `").and_then(|field| field.strip_suffix('`')) {
        place.push(field.to_owned());
        what = "it is missing";
    }
    (place.join("."), what.to_owned())
}

fn too_large(most: usize) -> Refusal {
    Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", format!("the body may have at most {most} bytes"))
}

impl<S: Sync> FromRequest<S> for Sent {
    type Rejection = Refusal;

    async fn from_request(request: Request, _: &S) -> Answer<Self> {
        let limit = request.extensions().get::<Tuning>().map_or(WHOLE, |tuning| tuning.wait("body", WHOLE));
        Ok(Self { declared: declared(request.headers()), until: Instant::now() + limit, wrong: "invalid_body", body: request.into_body() })
    }
}

fn declared(headers: &HeaderMap) -> Option<u64> {
    headers.get(header::CONTENT_LENGTH)?.to_str().ok()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::json;

    use super::*;

    #[derive(Debug, Deserialize, PartialEq)]
    struct List {
        title: String,
        things: Vec<Thing>,
    }

    #[derive(Debug, Deserialize, PartialEq)]
    struct Thing {
        count: u8,
    }

    async fn sent(body: impl Into<Body>) -> Sent {
        Sent::from_request(Request::new(body.into()), &()).await.unwrap()
    }

    async fn refused(body: &'static str, most: usize) -> String {
        sent(body).await.json::<List>(most).await.unwrap_err().to_string()
    }

    #[tokio::test]
    async fn reads_json_and_says_where_it_is_wrong() {
        let list = List { title: "Milk".into(), things: vec![Thing { count: 2 }] };
        assert_eq!(sent(r#"{"title":"Milk","things":[{"count":2}],"other":1}"#).await.json::<List>(100).await.unwrap(), list);
        assert_eq!(refused("", 100).await, "invalid_json: the body must be JSON");
        assert_eq!(refused(r#"{"title":"Milk","things":[]} {}"#, 100).await, "invalid_json: the body must be JSON");
        assert_eq!(refused("[]", 100).await, "invalid_body: invalid length 0, expected struct List with 2 elements");
        assert_eq!(refused(r#"{"title":"Milk"}"#, 100).await, "invalid_body: things: it is missing");
        assert_eq!(sent("{}").await.refused_as("invalid_list").json::<List>(100).await.unwrap_err().to_string(), "invalid_list: title: it is missing");
        assert_eq!(refused(r#"{"title":"Milk","things":[{"count":2},{"count":"two"}]}"#, 100).await, "invalid_body: things.1.count: invalid type: string \"two\", expected u8");
        assert_eq!(refused(r#"{"title":"Milk","things":[{"count":2},{}]}"#, 100).await, "invalid_body: things.1.count: it is missing");
    }

    /// What it is depends on what is in it.
    #[derive(Debug, Deserialize, PartialEq)]
    #[serde(try_from = "Value")]
    enum Either {
        Thing(Thing),
        Nothing,
    }

    impl TryFrom<Value> for Either {
        type Error = String;

        fn try_from(one: Value) -> Result<Self, String> {
            match one["kind"].as_str() {
                Some("thing") => read_part(one).map(Self::Thing),
                Some("nothing") => Ok(Self::Nothing),
                _ => Err("no kind".into()),
            }
        }
    }

    #[test]
    fn a_part_that_is_read_by_itself_is_named_by_its_place_in_the_whole() {
        let read = |json: Value| read_json::<Vec<Either>>(json.to_string().as_bytes(), "wrong").map_err(|refusal| refusal.to_string());
        assert_eq!(read(json!([{ "kind": "nothing" }, { "kind": "thing", "count": 2 }])), Ok(vec![Either::Nothing, Either::Thing(Thing { count: 2 })]));
        assert_eq!(read(json!([{ "kind": "thing", "count": "two" }])), Err("wrong: 0.count: invalid type: string \"two\", expected u8".into()));
        assert_eq!(read(json!([{ "kind": "nothing" }, { "kind": "thing" }])), Err("wrong: 1.count: it is missing".into()));
        assert_eq!(read(json!([{ "kind": "else" }])), Err("wrong: 0: no kind".into()));
    }

    #[tokio::test]
    async fn a_body_that_is_not_needed_may_be_empty() {
        for nothing in ["", " \n"] {
            assert_eq!(sent(nothing).await.json_if_any::<Option<Thing>>(100).await.unwrap(), None);
        }
        assert_eq!(sent(r#"{"count":2}"#).await.json_if_any::<Option<Thing>>(100).await.unwrap(), Some(Thing { count: 2 }));
        assert_eq!(sent("{").await.json_if_any::<Option<Thing>>(100).await.unwrap_err().code(), "invalid_json");
    }

    #[tokio::test]
    async fn takes_no_more_than_it_may_be() {
        assert_eq!(refused(r#"{"title":"Milk","things":[]}"#, 10).await, "payload_too_large: the body may have at most 10 bytes");
        assert_eq!(sent("0123456789").await.bytes(10).await.unwrap(), "0123456789");
        assert_eq!(sent("0123456789").await.bytes(9).await.unwrap_err().status(), StatusCode::PAYLOAD_TOO_LARGE);
        let mut declared = Request::new(Body::from("0123456789"));
        declared.headers_mut().insert(header::CONTENT_LENGTH, 10.into());
        assert!(Sent::from_request(declared, &()).await.unwrap().parts(9).is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn waits_so_long_and_no_longer() {
        let never = || Body::from_stream(futures_util::stream::pending::<Result<Bytes, std::io::Error>>());
        let began = Instant::now();
        assert_eq!(sent(never()).await.bytes(10).await.unwrap_err().code(), "too_slow");
        assert_eq!(began.elapsed().as_secs(), 30);
        assert_eq!(sent(never()).await.within(Duration::from_secs(90)).bytes(10).await.unwrap_err().code(), "too_slow");
        assert_eq!(began.elapsed().as_secs(), 120);
    }
}
