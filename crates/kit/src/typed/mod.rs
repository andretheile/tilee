//! Routes that the page asks: made with [`get`] and the others here instead of those of `axum::routing`, a route says in
//! TypeScript what it takes and gives. That is read from the signature of its handler, so there is no second place to say
//! it. `shell/src/server/api.ts` is made of all such routes ([`crate::Routes::as_typescript`]).
//!
//! A handler takes its body as a [`Body`] of the type that the page sends, and gives a `Json` of the one that it gets.
//! Both derive `JsonSchema`, and `#[schemars(rename = "…")]` says what the page calls one whose name says too little there.
//!
//! ```
//! use axum::Json;
//! use axum::extract::Path;
//! use schemars::JsonSchema;
//! use serde::{Deserialize, Serialize};
//! use tilee_kit::typed::{Body, put};
//! use tilee_kit::{Answer, Routes, Who};
//!
//! #[derive(Deserialize, JsonSchema)]
//! struct Wish {
//!     text: String,
//!     until: Option<String>,
//! }
//!
//! #[derive(Serialize, JsonSchema)]
//! struct Kept {
//!     number: u32,
//! }
//!
//! async fn wish(Path(_id): Path<String>, sent: Body<Wish>) -> Answer<Json<Kept>> {
//!     let Wish { text, until: _ } = sent.json(1000).await?;
//!     Ok(Json(Kept { number: text.len() as u32 }))
//! }
//!
//! let made = Routes::new().at("/api/wishes/{wish}", Who::PERSON, put(wish)).as_typescript();
//! assert!(made.contains("export type Wish = {\n  text: string;\n  until?: string;\n};\n"));
//! assert!(made.contains("export interface Routes {\n  'PUT /api/wishes/{wish}': { body: Wish; answer: Kept };\n}\n"));
//! ```

mod fits;
mod typescript;

use std::marker::PhantomData;

use axum::Json;
use axum::extract::{FromRequest, Path, Query, RawQuery, Request, State};
use axum::handler::Handler;
use axum::http::{HeaderMap, HeaderName, StatusCode};
use axum::response::{AppendHeaders, IntoResponse, Response};
use axum::routing::MethodRouter;
use schemars::{JsonSchema, Schema, SchemaGenerator};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::clients::Client;
use crate::refusal::{Answer, Refusal};
use crate::{Asks, Caller, Confirmed, Sent};

pub(crate) use fits::answer;
pub(crate) use typescript::written;

/// The body of a request, which is to be a `T`, not read yet.
pub struct Body<T> {
    sent: Sent,
    is_to_be: PhantomData<fn() -> T>,
}

impl<T> Body<T> {
    /// As [`Sent::refused_as`].
    #[must_use]
    pub fn refused_as(self, wrong: &'static str) -> Self {
        Self { sent: self.sent.refused_as(wrong), ..self }
    }

    /// What was sent, refused as [`Sent::json`] refuses it.
    pub async fn json(self, most: usize) -> Answer<T>
    where
        T: DeserializeOwned,
    {
        self.sent.json(most).await
    }

    /// The same for a route that needs no body: nothing sent is what `T` is without anything said.
    pub async fn json_if_any(self, most: usize) -> Answer<T>
    where
        T: DeserializeOwned + Default,
    {
        self.sent.json_if_any(most).await
    }

    /// Any JSON that was sent, for an area that reads a `T` out of it itself and says what is wrong with it.
    pub async fn any_json(self, most: usize) -> Answer<Value> {
        self.sent.json(most).await
    }

    /// What was sent, for an area that has its own words for all that can be wrong with it.
    pub fn sent(self) -> Sent {
        self.sent
    }
}

impl<S: Send + Sync, T> FromRequest<S> for Body<T> {
    type Rejection = <Sent as FromRequest<S>>::Rejection;

    async fn from_request(request: Request, state: &S) -> Result<Self, Self::Rejection> {
        Ok(Self { sent: Sent::from_request(request, state).await?, is_to_be: PhantomData })
    }
}

/// An answer whose JSON is written already, as it borrows from what the handler had or is kept for whoever asks next.
pub struct Written<T> {
    answer: Response,
    is: PhantomData<fn() -> T>,
}

impl<T: JsonSchema> Written<T> {
    /// What is `said` is a `T`, only that it lives shorter: `Written::<Listed<'static>>::json(listed)`.
    pub fn json<Said: Serialize + JsonSchema>(said: Said) -> Self {
        debug_assert_eq!(Said::schema_id(), T::schema_id(), "a route says something else than it is written to say");
        Self::kept(Json(said).into_response())
    }

    /// An answer that holds a `T`, whoever wrote it.
    pub fn kept(answer: Response) -> Self {
        Self { answer, is: PhantomData }
    }
}

impl<T> IntoResponse for Written<T> {
    fn into_response(self) -> Response {
        self.answer
    }
}

/// The answer of a route that has nothing to say but that it is done.
#[derive(Serialize, JsonSchema)]
pub struct Nothing {}

/// The same, of a route that says it in a word.
#[derive(Serialize, JsonSchema)]
pub struct Done {
    ok: bool,
}

impl Done {
    pub const IT_IS: Self = Self { ok: true };
}

/// The methods of a path.
pub struct Methods<S = ()> {
    pub(crate) router: MethodRouter<S>,
    pub(crate) calls: Vec<Call>,
}

/// What one method of a path takes and gives.
#[derive(Clone, Copy)]
pub(crate) struct Call {
    pub(crate) method: &'static str,
    says: fn(&mut Form),
}

/// What a call takes and gives, as schemas.
#[derive(Default)]
pub struct Form {
    query: Option<Schema>,
    body: Option<Schema>,
    answer: Option<Schema>,
    types: Types,
}

/// The types that have a name.
struct Types {
    /// As they are read: what has a default may be left out.
    read: SchemaGenerator,
    /// As they are written.
    written: SchemaGenerator,
}

/// A part of a request that a handler takes.
pub trait Takes {
    fn says(_form: &mut Form) {}
}

impl Takes for Asks {}
impl Takes for Caller {}
impl Takes for Client {}
impl Takes for HeaderMap {}
impl<S> Takes for State<S> {}
/// The path itself names its parts.
impl<T> Takes for Path<T> {}

impl<T: Takes> Takes for Option<T> {
    fn says(form: &mut Form) {
        T::says(form);
    }
}

impl<T: JsonSchema> Takes for Query<T> {
    fn says(form: &mut Form) {
        form.query = Some(form.types.read.subschema_for::<T>());
    }
}

/// All of it, as it came: the page passes on what was in its own address.
impl Takes for RawQuery {
    fn says(form: &mut Form) {
        form.query = Some(form.types.read.subschema_for::<String>());
    }
}

impl<T: JsonSchema> Takes for Body<T> {
    fn says(form: &mut Form) {
        form.body = Some(form.types.read.subschema_for::<T>());
    }
}

/// What a handler gives.
pub trait Gives {
    fn says(form: &mut Form);
}

impl<T: JsonSchema> Gives for Json<T> {
    fn says(form: &mut Form) {
        form.answer = Some(form.types.written.subschema_for::<T>());
    }
}

impl<T: JsonSchema> Gives for Written<T> {
    fn says(form: &mut Form) {
        Json::<T>::says(form);
    }
}

/// A status alone has no body.
impl Gives for StatusCode {
    fn says(_: &mut Form) {}
}

impl<G: Gives> Gives for (StatusCode, G) {
    fn says(form: &mut Form) {
        G::says(form);
    }
}

impl<G: Gives> Gives for (Confirmed, G) {
    fn says(form: &mut Form) {
        G::says(form);
    }
}

impl<G: Gives> Gives for (StatusCode, Confirmed, G) {
    fn says(form: &mut Form) {
        G::says(form);
    }
}

impl<G: Gives, const HEADERS: usize> Gives for ([(HeaderName, &'static str); HEADERS], G) {
    fn says(form: &mut Form) {
        G::says(form);
    }
}

impl<I, G: Gives> Gives for (AppendHeaders<I>, G) {
    fn says(form: &mut Form) {
        G::says(form);
    }
}

impl<G: Gives> Gives for Result<G, Refusal> {
    fn says(form: &mut Form) {
        G::says(form);
    }
}

/// A handler whose signature says all that. `M` is axum's: how a handler takes its parts.
pub trait Typed<M> {
    fn says(form: &mut Form);
}

macro_rules! typed {
    ($($part:ident)*) => {
        impl<F, Fut, Via, $($part),*> Typed<(Via, $($part),*)> for F
        where
            F: FnOnce($($part),*) -> Fut,
            Fut: Future<Output: Gives>,
            $($part: Takes),*
        {
            fn says(form: &mut Form) {
                $($part::says(form);)*
                <Fut::Output as Gives>::says(form);
            }
        }
    };
}

typed!();
typed!(A);
typed!(A B);
typed!(A B C);
typed!(A B C D);
typed!(A B C D E);
typed!(A B C D E G);

impl<S> From<MethodRouter<S>> for Methods<S> {
    fn from(router: MethodRouter<S>) -> Self {
        Self { router, calls: Vec::new() }
    }
}

impl<S: Clone + Send + Sync + 'static> Methods<S> {
    pub fn with_state(self, state: S) -> Methods {
        Methods { router: self.router.with_state(state), calls: self.calls }
    }

    /// As `MethodRouter::fallback`: what answers every other method.
    pub fn fallback<H: Handler<M, S>, M: 'static>(self, handler: H) -> Self {
        Self { router: self.router.fallback(handler), calls: self.calls }
    }
}

macro_rules! methods {
    ($($method:ident)*) => {
        impl<S: Clone + Send + Sync + 'static> Methods<S> {
            $(pub fn $method<H: Handler<M, S> + Typed<M>, M: 'static>(mut self, handler: H) -> Self {
                self.calls.push(Call { method: stringify!($method), says: H::says });
                Self { router: self.router.$method(handler), calls: self.calls }
            })*
        }

        $(#[doc = concat!("As `axum::routing::", stringify!($method), "`.")]
        pub fn $method<H: Handler<M, S> + Typed<M>, M: 'static, S: Clone + Send + Sync + 'static>(handler: H) -> Methods<S> {
            Methods::from(MethodRouter::new()).$method(handler)
        })*
    };
}

methods!(get post put patch delete);

#[cfg(test)]
mod tests {
    use axum::extract::Query;
    use serde::Deserialize;

    use super::*;
    use crate::{Routes, Who};

    #[derive(Deserialize, JsonSchema)]
    struct Asked {
        q: Option<String>,
    }

    #[derive(Serialize, JsonSchema)]
    struct Found<'a> {
        names: Vec<&'a str>,
    }

    #[tokio::test]
    async fn an_answer_that_borrows_is_said_as_any_other() {
        async fn find(Query(asked): Query<Asked>) -> Answer<Written<Found<'static>>> {
            let all = asked.q.unwrap_or_default();
            Ok(Written::json(Found { names: all.split(' ').collect() }))
        }
        let said = Routes::new().at("/api/names", Who::PERSON, get(find)).as_typescript();
        assert!(said.contains("'GET /api/names': { query: Asked; answer: Found };"), "{said}");
        assert!(said.contains("export type Found = {\n  names: Array<string>;\n};"), "{said}");

        let found = find(Query(Asked { q: Some("ann ben".into()) })).await.unwrap_or_else(|_| unreachable!()).into_response();
        let body = axum::body::to_bytes(found.into_body(), 100).await.unwrap();
        assert_eq!(&*body, br#"{"names":["ann","ben"]}"#);
    }
}
