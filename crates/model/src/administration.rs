//! What administrators see of the server's models, and what they decide about them.

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_rules::agents::ServedName;
use tilee_rules::computer::Does;
use tilee_rules::text::{code_points, line};

use crate::computers::{self, Expected};
use crate::paid::{Priced, SealedKey, dollars};
use crate::store::{self, Has, Id, Kept, Person};
use crate::{Models, tells};

/// The most that an account can be let spend on a model a month, in dollars. More than that nobody means to type.
const DOLLARS: u32 = 1000;
/// The characters of the name that an administrator gives a model. It stands on a button.
const TITLE: usize = 40;

/// All models of the server, as administrators see them.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ServerModels")]
pub struct ShownAll {
    pub models: Vec<Shown>,
    /// There is a key to the provider of paid ones.
    pub has_key: bool,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ServerModel")]
pub struct Shown {
    pub id: i64,
    /// Its own name. Nothing while a computer has not said yet which one it has.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<ServedName>,
    /// What an administrator calls it in place of that, for everybody here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub on: ShownOn,
    /// Those accounts alone may use it that it was given to, and otherwise every account.
    pub for_chosen: bool,
    /// Whom it was given to.
    pub people: Vec<ShownPerson>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(tag = "is", rename_all = "lowercase")]
#[schemars(rename = "ServerModelOn")]
pub enum ShownOn {
    /// The one that whoever runs the server set up with it (`MODEL_URL`), which is changed there.
    Server,
    Computer {
        name: String,
        /// When it was connected with a code.
        #[schemars(with = "String")]
        since: Time,
        /// It is switched on and connected.
        there: bool,
        /// What it said last. Nothing before it said anything since the hub was started.
        #[serde(skip_serializing_if = "Option::is_none")]
        does: Option<Does>,
    },
    Provider {
        maker: String,
        /// What each account can spend on it a month.
        dollars: u32,
        /// What all accounts together spent on it this month, in dollars.
        spent: f64,
    },
}

/// Somebody whom a model was given to.
#[derive(Debug, Serialize, JsonSchema)]
#[schemars(rename = "ServerModelPerson")]
pub struct ShownPerson {
    pub handle: String,
    pub name: String,
    /// What they spent on a paid one this month, in dollars.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spent: Option<f64>,
}

/// A paid model that is about to be added, as the provider has it.
pub struct NewPaid {
    priced: Priced,
    key: Option<SealedKey>,
}

impl Models {
    pub fn shown(&self, everyone: &Everyone<'_>) -> Answer<ShownAll> {
        let models = store::all(everyone)?.into_iter().map(|kept| self.shows(everyone, kept)).collect::<Answer<_>>()?;
        Ok(ShownAll { models, has_key: store::key(everyone)?.is_some() })
    }

    fn shows(&self, everyone: &Everyone<'_>, Kept { id, has, serves, title, for_chosen }: Kept) -> Answer<Shown> {
        let is_paid = matches!(has, Has::Provider(_));
        let people = store::people(everyone, id)?.into_iter().map(|Person { account, handle, name }| {
            let spent = is_paid.then(|| store::spent(everyone, id, &account)).transpose()?.map(dollars);
            Ok(ShownPerson { handle, name, spent })
        });
        Ok(Shown {
            id,
            model: serves.map(|serves| serves.name),
            title,
            for_chosen,
            people: people.collect::<Answer<_>>()?,
            on: match has {
                Has::Program => ShownOn::Server,
                Has::Computer { name, since } => ShownOn::Computer { name, since, there: self.0.computers.is_there(id), does: self.0.computers.does(id) },
                Has::Provider(paid) => ShownOn::Provider { maker: paid.maker, dollars: paid.dollars, spent: dollars(store::spent_by_all(everyone, id)?) },
            },
        })
    }

    /// Makes a code with which a computer becomes one of the server's. At first its model is for the account `by` alone.
    pub fn expects(&self, everyone: &Everyone<'_>, by: &str) -> Answer<Expected> {
        computers::expects(&self.0.kit, everyone, Some(by))
    }

    /// Lets every account use it, or those alone that it is given to.
    pub fn keeps_to_chosen(&self, everyone: &Everyone<'_>, id: Id, on: bool) -> Answer<()> {
        let before = self.whose(everyone, id)?;
        if store::keeps_to_chosen(everyone, id, on)? {
            // Those who had it before or have it now, which is everybody here in one of the two cases.
            let now = store::whose(everyone, id)?;
            tells(&self.0.kit, everyone, if on { before } else { now })?;
        }
        Ok(())
    }

    /// Calls it so for everybody here, in place of its own name, or by that again where `title` is empty. It stays the one that
    /// somebody chose.
    pub fn calls(&self, everyone: &Everyone<'_>, id: Id, title: &str) -> Answer<()> {
        let whose = self.whose(everyone, id)?;
        let title = line(title, TITLE + 1);
        if code_points(&title) > TITLE {
            return Err(Refusal::invalid("invalid_model_title", format!("what a model is called has at most {TITLE} characters")));
        }
        if !title.is_empty() && store::is_called(everyone, id, &title)? {
            return Err(Refusal::conflict("model_title_taken", "another AI model of this server is called that already"));
        }
        if store::calls(everyone, id, Some(&title[..]).filter(|title| !title.is_empty()))? {
            tells(&self.0.kit, everyone, whose)?;
        }
        Ok(())
    }

    /// Gives it to an account for when only chosen ones may use it, or takes it back.
    pub fn gives(&self, everyone: &Everyone<'_>, id: Id, account: &str, on: bool) -> Answer<()> {
        self.whose(everyone, id)?;
        if store::gives(everyone, id, account, on)? {
            tells(&self.0.kit, everyone, vec![account.into()])?;
        }
        Ok(())
    }

    /// Has the server have it no longer. That of the operator's own program is not taken away here.
    pub fn removes(&self, everyone: &Everyone<'_>, id: Id) -> Answer<()> {
        match store::one(everyone, id)?.ok_or_else(none)?.has {
            Has::Program => Err(Refusal::conflict("model_set_up", "whoever runs this server set this model up (MODEL_URL), and takes it away there")),
            Has::Computer { .. } | Has::Provider(_) => computers::removes(&self.0.computers, everyone, id),
        }
    }

    /// Lets each account spend so much a month on a paid one, in dollars.
    pub fn limits(&self, everyone: &Everyone<'_>, id: Id, dollars: u32) -> Answer<()> {
        let whose = self.whose(everyone, id)?;
        if store::limits(everyone, id, is_limit(dollars)?)? {
            tells(&self.0.kit, everyone, whose)?;
        }
        Ok(())
    }

    /// The paid ones that can be added, the newest first.
    pub async fn priced(&self) -> Answer<Vec<Priced>> {
        self.0.provider.lists().await
    }

    /// The paid one that the provider knows by this name, to be added ([`Self::adds`]), and a key for it where there is none yet
    /// or that is to be another one.
    pub async fn finds(&self, name: &str, key: Option<&str>) -> Answer<NewPaid> {
        let key = match key {
            Some(key) => Some(self.takes_key(key).await?),
            None => None,
        };
        let priced = self.priced().await?.into_iter().find(|priced| *priced.model == *name);
        Ok(NewPaid { priced: priced.ok_or_else(|| Refusal::missing("unknown_model", "OpenRouter has no such model that agents could work with"))?, key })
    }

    /// Adds it, for nobody at first.
    pub fn adds(&self, everyone: &Everyone<'_>, NewPaid { priced, key }: NewPaid, dollars: u32) -> Answer<()> {
        if let Some(key) = key {
            store::keeps_key(everyone, &key)?;
        } else if store::key(everyone)?.is_none() {
            return Err(Refusal::invalid("key_missing", "a paid model needs a key from OpenRouter"));
        }
        priced.joins(everyone, is_limit(dollars)?)?;
        tells(&self.0.kit, everyone, Vec::new())
    }

    /// How a key to the provider is kept, once that says that it is one.
    pub async fn takes_key(&self, key: &str) -> Answer<SealedKey> {
        self.0.provider.takes(key.trim()).await
    }

    /// Has the paid ones asked with another key ([`Self::takes_key`]) from now on.
    pub fn keeps_key(&self, everyone: &Everyone<'_>, key: &SealedKey) -> Answer<()> {
        Ok(store::keeps_key(everyone, key)?)
    }

    /// The accounts that may use it, if there is such a model.
    fn whose(&self, everyone: &Everyone<'_>, id: Id) -> Answer<Vec<std::sync::Arc<str>>> {
        store::one(everyone, id)?.ok_or_else(none)?;
        Ok(store::whose(everyone, id)?)
    }
}

fn is_limit(dollars: u32) -> Answer<u32> {
    if (1..=DOLLARS).contains(&dollars) { Ok(dollars) } else { Err(Refusal::invalid("invalid_limit", format!("the limit is 1 to {DOLLARS} dollars a month"))) }
}

fn none() -> Refusal {
    Refusal::missing("no_model", "this server has no such AI model")
}
