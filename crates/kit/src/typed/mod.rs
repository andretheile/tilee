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

use std::collections::BTreeSet;
use std::marker::PhantomData;
use std::sync::Arc;

use axum::Json;
use axum::extract::{FromRequest, Path, Query, RawQuery, Request, State};
use axum::handler::Handler;
use axum::http::{HeaderMap, HeaderName, StatusCode};
use axum::response::{AppendHeaders, IntoResponse, Response};
use axum::routing::MethodRouter;
use schemars::{JsonSchema, Schema, SchemaGenerator};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};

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
#[derive(Clone)]
pub(crate) struct Call {
    pub(crate) method: &'static str,
    says: Arc<dyn Fn(&mut Form) + Send + Sync>,
}

/// What a call takes and gives, as schemas.
#[derive(Default)]
pub struct Form {
    query: Option<Schema>,
    body: Option<Schema>,
    answer: Option<Schema>,
    types: Types,
}

impl Form {
    /// Has `To`, which an answer holds, hold the fields of `More` too: for an answer to which areas add that its route knows
    /// nothing of. What `To` says of a field stays.
    pub fn adds<To: JsonSchema, More: JsonSchema>(&mut self) {
        let more = More::json_schema(&mut self.types.written);
        self.add::<To>(more);
    }

    /// The same for what is not always added: any of the fields may be left out, whatever `More` says of it.
    pub fn adds_at_times<To: JsonSchema, More: JsonSchema>(&mut self) {
        let mut more = More::json_schema(&mut self.types.written);
        more.remove("required");
        self.add::<To>(more);
    }

    fn add<To: JsonSchema>(&mut self, mut more: Schema) {
        let known = self.fields_of::<To>();
        let to = self.named::<To>();
        if let Some(Value::Object(fields)) = more.remove("properties")
            && let Some(all) = to.entry("properties").or_insert_with(|| json!({})).as_object_mut()
        {
            all.extend(fields.into_iter().filter(|(name, _)| !known.contains(name)));
        }
        if let Some(Value::Array(names)) = more.remove("required")
            && let Some(all) = to.entry("required").or_insert_with(|| json!([])).as_array_mut()
        {
            all.extend(names.into_iter().filter(|name| name.as_str().is_some_and(|name| !known.contains(name))));
        }
    }

    /// Has `To` be one of these `Kinds` too, besides the fields of its own: for a list to which each area adds entries of
    /// kinds that its route knows nothing of. `Kinds` is an enum that says in a field which one it is.
    pub fn adds_kinds<To: JsonSchema, Kinds: JsonSchema>(&mut self) {
        let mut more = Kinds::json_schema(&mut self.types.written);
        let kinds = match more.remove("oneOf") {
            Some(Value::Array(kinds)) => kinds,
            _ => panic!("{} is no enum that says which of its kinds it is", Kinds::schema_name()),
        };
        if let Some(all) = self.named::<To>().entry("oneOf").or_insert_with(|| json!([])).as_array_mut() {
            // Several routes may give the same list.
            all.extend(kinds.into_iter().filter(|kind| !all.contains(kind)).collect::<Vec<_>>());
        }
    }

    /// The names of the fields that `T` has with all that was added by now.
    pub fn fields_of<T: JsonSchema>(&mut self) -> BTreeSet<String> {
        self.named::<T>().get("properties").and_then(Value::as_object).into_iter().flat_map(Map::keys).cloned().collect()
    }

    /// The schema of a type that has a name.
    fn named<T: JsonSchema>(&mut self) -> &mut Map<String, Value> {
        let types = &mut self.types.written;
        let is = types.subschema_for::<T>();
        let named = is.get("$ref").and_then(typescript::name_in).and_then(|name| types.definitions_mut().get_mut(name)?.as_object_mut());
        named.unwrap_or_else(|| panic!("{} has no name in the page's types, so that nothing is added to it", T::schema_name()))
    }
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

    /// Has the types say more of the method that was added last than its handler does.
    pub fn saying(mut self, more: impl Fn(&mut Form) + Send + Sync + 'static) -> Self {
        if let Some(Call { says, .. }) = self.calls.last_mut() {
            let handler = Arc::clone(says);
            *says = Arc::new(move |form| {
                handler(form);
                more(form);
            });
        }
        self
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
                self.calls.push(Call { method: stringify!($method), says: Arc::new(H::says) });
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

    #[derive(Serialize, JsonSchema)]
    struct Shown {
        title: String,
        things: Vec<Thing>,
    }

    #[derive(Serialize, JsonSchema)]
    struct Thing {
        name: String,
    }

    /// What two areas add to it.
    #[derive(JsonSchema)]
    #[expect(dead_code, reason = "only its form counts here")]
    struct Lines {
        lines: Vec<String>,
        note: Option<String>,
    }

    #[derive(JsonSchema)]
    #[expect(dead_code, reason = "only its form counts here")]
    struct Shared {
        name: Option<String>,
        owner: String,
    }

    #[test]
    fn what_areas_add_to_an_answer_is_said_with_it() {
        async fn show(_: Caller) -> Json<Shown> {
            unreachable!()
        }
        let shows = get(show).saying(Form::adds::<Shown, Lines>).saying(Form::adds_at_times::<Thing, Shared>);
        let said = Routes::new().at("/api/shown", Who::PERSON, shows).as_typescript();
        assert!(said.contains("export type Shown = {\n  title: string;\n  things: Array<Thing>;\n  lines: Array<string>;\n  note: string | null;\n};"), "{said}");
        assert!(said.contains("export type Thing = {\n  name: string;\n  owner?: string;\n};"), "{said}");

        let mut form = Form::default();
        form.adds::<Thing, Shared>();
        assert_eq!(form.fields_of::<Thing>(), ["name", "owner"].map(str::to_owned).into());
    }

    #[expect(dead_code, reason = "only its form counts here")]
    #[derive(Serialize, JsonSchema)]
    #[serde(tag = "kind", rename_all = "lowercase")]
    enum Tools {
        /// It drives nails.
        Hammer {
            grams: u32,
        },
        Saw,
    }

    #[expect(dead_code, reason = "only its form counts here")]
    #[derive(Serialize, JsonSchema)]
    #[serde(tag = "kind", rename_all = "lowercase")]
    enum Toys {
        Ball { owner: String },
    }

    #[test]
    fn a_list_has_the_kinds_that_areas_add_to_it() {
        async fn show(_: Caller) -> Json<Vec<Thing>> {
            unreachable!()
        }
        let shows = || get(show).saying(Form::adds_kinds::<Thing, Tools>).saying(Form::adds_kinds::<Thing, Toys>);
        // Two routes give the same list, and it has each kind once.
        let said = Routes::new().at("/api/things", Who::PERSON, shows()).at("/api/more", Who::PERSON, shows()).as_typescript();
        let kinds = "\n/** It drives nails. */\n| {\n  kind: 'hammer';\n  grams: number;\n}\n| {\n  kind: 'saw';\n}\n| {\n  kind: 'ball';\n  owner: string;\n}";
        assert!(said.contains(&format!("export type Thing = {{\n  name: string;\n}} & ({kinds});")), "{said}");
    }
}
