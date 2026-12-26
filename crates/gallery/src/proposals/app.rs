//! How the gallery's app stands at GitHub: under what name it acts there, and why it does not work when it does not. The
//! administrators see that, and the hub asks when they look or when a request fails for it.

use std::sync::Arc;

use rusqlite::{OptionalExtension as _, params};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Time};
use tilee_net::{AppStanding, RepositoryFailure};
use tilee_storage::Text;

use super::Proposals;
use super::stored::{ASKED_EVERY, Failure, json_if_any};

/// What GitHub said the last time.
#[derive(Default, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct App {
    /// `<its name>[bot]`.
    pub login: Option<String>,
    pub checked_at: Option<Time>,
    pub failure: Option<Failure>,
}

/// How this server's app stands at the gallery, for the administrators.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "GalleryAccountView")]
pub struct ShownApp {
    repository: String,
    url: String,
    app_id: String,
    #[serde(flatten)]
    app: App,
}

impl App {
    pub fn of(everyone: &Everyone<'_>) -> Answer<Self> {
        let app = "SELECT login, checked_at, failure FROM gallery_account WHERE id = 1";
        let app = everyone
            .db()
            .prepare_cached(app)?
            .query_row([], |row| Ok(Self { login: row.get(0)?, checked_at: row.get::<_, Option<Text>>(1)?.map(|Text(at)| at), failure: json_if_any(row, "failure")? }));
        Ok(app.optional()?.unwrap_or_default())
    }

    /// Whether it is to be asked about now. Nobody else does that then.
    fn is_due(everyone: &Everyone<'_>) -> Answer<bool> {
        let now = everyone.now();
        let sql = "INSERT INTO gallery_account (id, asked_at) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET asked_at = ?1 WHERE asked_at IS NULL OR asked_at <= ?2";
        Ok(everyone.db().prepare_cached(sql)?.execute([Text(now), Text(now - ASKED_EVERY)])? > 0)
    }

    /// Notes how it stands. Whether that is something new.
    fn keep(everyone: &Everyone<'_>, login: Option<&str>, failure: Option<&Failure>) -> Answer<bool> {
        let before = Self::of(everyone)?;
        let failure_text = failure.map(serde_json::to_string).transpose()?;
        let sql = "INSERT INTO gallery_account (id, login, checked_at, failure) VALUES (1, ?1, ?2, ?3)
                   ON CONFLICT (id) DO UPDATE SET login = COALESCE(?1, login), checked_at = ?2, failure = ?3";
        everyone.db().prepare_cached(sql)?.execute(params![login, Text(everyone.now()), failure_text])?;
        let what = |failure: Option<&Failure>| failure.map(|failure| (failure.code.clone(), failure.status));
        Ok(what(before.failure.as_ref()) != what(failure) || login.is_some_and(|login| before.login.as_deref() != Some(login)))
    }
}

impl Proposals {
    pub async fn app(&self) -> Answer<ShownApp> {
        let (repository, app) = (&self.repository, self.kit.look_at_all(App::of).await?);
        Ok(ShownApp { repository: repository.path(), url: repository.address(), app_id: repository.app().to_owned(), app })
    }

    /// Asks how it stands, unless that was asked a moment ago.
    pub(super) async fn ask_about_app(&self) -> Answer<()> {
        if !self.kit.change_all(App::is_due).await? {
            return Ok(());
        }
        match self.repository.standing().await {
            Ok(AppStanding { login, can_write: true }) => self.app_works(Some(login)).await,
            Ok(AppStanding { login, can_write: false }) => {
                let why = format!("{login} may not write to {}", self.repository.path());
                self.app_stands(Some(login), Some(RepositoryFailure { code: "token", status: Some(403), detail: why })).await
            }
            Err(failure) => self.failed(failure).await.map(drop),
        }
    }

    /// GitHub did what it was asked.
    pub(super) async fn app_works(&self, login: Option<String>) -> Answer<()> {
        self.app_stands(login, None).await
    }

    /// Something was not done at the gallery. When that is because of the app, the administrators are told so.
    pub(super) async fn failed(&self, failure: RepositoryFailure) -> Answer<Failure> {
        if failure.is_of_the_app() {
            self.app_stands(None, Some(failure.clone())).await?;
        }
        Ok(Failure::new(failure, self.kit.clock.now()))
    }

    async fn app_stands(&self, login: Option<String>, failure: Option<RepositoryFailure>) -> Answer<()> {
        let said = failure.as_ref().map_or_else(|| "works".to_owned(), ToString::to_string);
        let failure = failure.map(|failure| Failure::new(failure, self.kit.clock.now()));
        if self.kit.change_all(move |everyone| App::keep(everyone, login.as_deref(), failure.as_ref())).await? {
            self.kit.log.info("gallery.app", &[("stands", &said)]);
            self.changed(None::<&Arc<str>>);
        }
        Ok(())
    }
}
