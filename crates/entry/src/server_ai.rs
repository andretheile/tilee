//! The AI models of the server, as those who run it see and change them: which there are, where they run, who may use which,
//! and what a paid one may cost.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::response::Json;
use schemars::JsonSchema;
use serde::Deserialize;
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{Body, get, post, put};
use tilee_kit::{Answer, Everyone, Routes, Who};
use tilee_model::{Expected, ModelsChanged, Priced, ShownAll};

use crate::deletion::unknown;
use crate::entry::{Administrator, Entry, Person, handle_in};

const BODY: usize = 4096;

/// What is to be another way with a model. What is not named stays.
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[schemars(rename = "ServerModelChange")]
struct Change {
    /// Those accounts alone may use it that it is given to, or else every account.
    for_chosen: Option<bool>,
    /// What each account can spend on a paid one a month.
    dollars: Option<u32>,
    /// What it is called to everybody here. Empty: by its own name.
    title: Option<String>,
}

/// A paid model that is to be one of the server's.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "PaidModelAdded")]
struct Paid {
    model: String,
    /// What each account can spend on it a month.
    dollars: u32,
    /// The key of whoever pays, where the server has none yet or is to have another one.
    key: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "PaidModelsKey")]
struct Key {
    key: String,
}

/// `/api/admin/models`
pub(crate) fn routes(entry: &Arc<Entry>) -> Routes {
    let live = entry.kit.live.clone();
    entry.kit.on(move |_: &ModelsChanged| live.tell(&Topic::Operators, &Event::changed("server-models")));
    let on = || Arc::clone(entry);
    Routes::new()
        .at("/api/admin/models", Who::OPERATOR, get(all).with_state(on()))
        .at("/api/admin/models/computer", Who::OPERATOR, post(expects_computer).with_state(on()))
        .at("/api/admin/models/paid", Who::OPERATOR, get(priced).post(add_paid).with_state(on()))
        .at("/api/admin/models/key", Who::OPERATOR, put(takes_key).with_state(on()))
        .at("/api/admin/models/{id}", Who::OPERATOR, put(change).delete(remove).with_state(on()))
        .at("/api/admin/models/{id}/people/{handle}", Who::OPERATOR, put(give).delete(take_back).with_state(on()))
}

type On = State<Arc<Entry>>;

impl Entry {
    /// Changes something of the models for an administrator. The answer is how they all stand by that.
    async fn changes_models(self: Arc<Self>, person: Person, work: impl FnOnce(&Self, &Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<Json<ShownAll>> {
        let kit = Arc::clone(&self.kit);
        let looks = Arc::clone(&self);
        let change = kit.change_all(move |everyone| {
            person.still(everyone)?;
            work(&self, everyone)
        });
        change.await?;
        // What follows from a change outside of what is kept, such as that a computer is let go, is done by now.
        kit.look_at_all(move |everyone| looks.models.shown(everyone)).await.map(Json)
    }

    async fn gives_model(self: Arc<Self>, person: Person, id: i64, handle: &str, on: bool) -> Answer<Json<ShownAll>> {
        let handle = handle_in(handle);
        let gives = move |this: &Self, everyone: &Everyone<'_>| {
            let account = everyone.called(&handle)?.ok_or_else(|| unknown(&handle))?;
            this.models.gives(everyone, id, &account.id, on)
        };
        self.changes_models(person, gives).await
    }
}

async fn all(State(this): On, _: Administrator) -> Answer<Json<ShownAll>> {
    Arc::clone(&this.kit).look_at_all(move |everyone| this.models.shown(everyone)).await.map(Json)
}

async fn change(State(this): On, Administrator(person): Administrator, Path(id): Path<i64>, sent: Body<Change>) -> Answer<Json<ShownAll>> {
    let Change { for_chosen, dollars, title } = sent.json(BODY).await?;
    let changes = move |this: &Entry, everyone: &Everyone<'_>| {
        for_chosen.map(|on| this.models.keeps_to_chosen(everyone, id, on)).transpose()?;
        dollars.map(|dollars| this.models.limits(everyone, id, dollars)).transpose()?;
        title.map(|title| this.models.calls(everyone, id, &title)).transpose()?;
        Ok(())
    };
    this.changes_models(person, changes).await
}

async fn remove(State(this): On, Administrator(person): Administrator, Path(id): Path<i64>) -> Answer<Json<ShownAll>> {
    this.changes_models(person, move |this, everyone| this.models.removes(everyone, id)).await
}

/// Gives a model to an account for when only chosen ones may use it.
async fn give(State(this): On, Administrator(person): Administrator, Path((id, handle)): Path<(i64, String)>) -> Answer<Json<ShownAll>> {
    this.gives_model(person, id, &handle, true).await
}

async fn take_back(State(this): On, Administrator(person): Administrator, Path((id, handle)): Path<(i64, String)>) -> Answer<Json<ShownAll>> {
    this.gives_model(person, id, &handle, false).await
}

/// Makes a code with which a computer, mostly one at home, becomes one of those that have a model for the server.
async fn expects_computer(State(this): On, Administrator(person): Administrator) -> Answer<Json<Expected>> {
    let kit = Arc::clone(&this.kit);
    let made = kit.change_all(move |everyone| {
        person.still(everyone)?;
        this.models.expects(everyone, &person.id)
    });
    made.await.map(Json)
}

/// The paid models that there are to add.
async fn priced(State(this): On, _: Administrator) -> Answer<Json<Vec<Priced>>> {
    this.models.priced().await.map(Json)
}

async fn add_paid(State(this): On, Administrator(person): Administrator, sent: Body<Paid>) -> Answer<Json<ShownAll>> {
    let Paid { model, dollars, key } = sent.json(BODY).await?;
    let found = this.models.finds(&model, key.as_deref()).await?;
    this.changes_models(person, move |this, everyone| this.models.adds(everyone, found, dollars)).await
}

/// Has the paid ones paid with another key from now on.
async fn takes_key(State(this): On, Administrator(person): Administrator, sent: Body<Key>) -> Answer<Json<ShownAll>> {
    let key = this.models.takes_key(&sent.json(BODY).await?.key).await?;
    this.changes_models(person, move |this, everyone| this.models.keeps_key(everyone, &key)).await
}
