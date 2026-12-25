//! What is kept of apps, in the server's database: who they are, who let them in, and what they come with.
//!
//! Every code, token and secret is given out once, and kept as its hash alone. So a copy of the database lets nobody in.
//!
//! - **An app** that nobody has let in is forgotten a day after it was last used, and one whose last access ended after 30
//!   days. When as many are kept as may be, a new one drops those that nobody lets in, the one first that was used longest ago.
//! - **A code** gives an app its first tokens, once. It stays until it runs out, so that a second use is seen: somebody else
//!   has it then, and the access that it gave ends.
//! - **A grant** is a person's yes to an app. There is one for each app: a new yes takes the place of the one before. It ends when the
//!   person or the app says so, with a new password ([`Everyone::set_password`]), when a token or a code is used again that was used
//!   up, or when the app has not come for 90 days. Its tokens end with it.
//! - **Tokens**: one for access, which holds an hour, and one for refreshing it. An app without a secret gets a new refresh token
//!   each time and the old one is used up, except that it is taken for another minute, as an answer can get lost. An app
//!   with a secret keeps its own.

use std::time::Duration;

use aws_lc_rs::digest::{SHA256, digest};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::types::Type;
use rusqlite::{Connection, OptionalExtension as _, Row, named_params, params};
use serde_json::json;
use tilee_kit::secrets::{hash, is_same, random, random_secret};
use tilee_kit::{Answer, Everyone, Time};

use crate::app::{App, Document, Proof, RIGHTS, Registration};

/// What a token for access begins with.
pub(crate) const ACCESS: &str = "bma_";
/// How long a token for access holds.
pub(crate) const HOLDS: Duration = Duration::from_secs(60 * 60);
/// So many apps a person can let in.
pub(crate) const MOST_LET_IN: u32 = 10;

const MINUTE: Duration = Duration::from_secs(60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const CODE_HOLDS: Duration = MINUTE.saturating_mul(2);
const REFRESH_HOLDS: Duration = DAY.saturating_mul(90);
const TAKEN_AGAIN: Duration = MINUTE;
const UNUSED_STAYS: Duration = DAY;
const ENDED_STAYS: Duration = DAY.saturating_mul(30);

/// So many apps are kept.
const MOST_APPS: u32 = 1000;
/// So many of a grant's tokens are kept, the newest ones: those for access hold until then, and those for refreshing are
/// known as used up.
const MOST_ACCESS: u32 = 8;
const MOST_REFRESH: u32 = 16;

/// Whether a grant or a code that still holds names the app in question. `:now` is asked for.
const IS_NAMED: &str = "(EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_clients.id)
  OR EXISTS (SELECT 1 FROM oauth_codes c WHERE c.client_id = oauth_clients.id AND c.expires_at > :now))";

pub(crate) struct Store<'a> {
    db: &'a Connection,
    now: Time,
}

/// What a person said yes to.
#[derive(Clone, Debug)]
pub(crate) struct Yes {
    /// Whose board the app may use.
    pub account: String,
    pub app: App,
    /// Where the person goes back to with the code, as the app asked for it, and the host there.
    pub returns_to: String,
    pub host: String,
    /// What the app will have to know the origin of, for the code to be its own (PKCE).
    pub challenge: String,
    pub scope: String,
}

/// What an app shows with a code.
#[derive(Clone, Debug)]
pub(crate) struct Redeems {
    pub code: String,
    pub app: String,
    pub returned_to: Option<String>,
    pub verifier: String,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Tokens {
    pub access: String,
    pub refresh: String,
    pub scope: String,
}

/// Why an app gets no tokens.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum NoTokens {
    /// Unknown, run out, or not for this app.
    Invalid,
    /// It was used up before, so this grant was ended.
    UsedAgain { grant: String },
}

/// What an app's token for access stands for.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Access {
    pub account: String,
    pub grant: String,
    pub app_name: String,
    pub rights: Vec<&'static str>,
    /// The token, by its hash.
    pub token: String,
    /// It is to be noted that the app came ([`Store::came`]), as it is once a minute.
    pub is_new: bool,
}

/// A person's yes, as their settings show it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Grant {
    pub id: String,
    pub app_name: String,
    pub host: String,
    pub rights: Vec<&'static str>,
    pub given: Time,
    pub used: Option<Time>,
}

impl<'a> Store<'a> {
    pub fn of(everyone: &'a Everyone<'_>) -> Self {
        Self { db: everyone.db(), now: everyone.now() }
    }

    pub fn app(&self, id: &str) -> Answer<Option<App>> {
        let mut find = self.db.prepare_cached("SELECT id, name, redirect_uris, auth_method, fetched_at FROM oauth_clients WHERE id = ?")?;
        Ok(find.query_one([id], read_app).optional()?)
    }

    /// Keeps what an app's document said just now.
    pub(crate) fn keep_document(&self, id: &str, Document { name, returns }: Document) -> Answer<App> {
        // Only somebody who is signed in has a document read, so a new one is kept even where there is no room.
        if self.app(id)?.is_none() {
            self.make_room()?;
        }
        let mut keep = self.db.prepare_cached(
            "INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, fetched_at, created_at, last_used_at) VALUES (?1, 'metadata', ?2, ?3, 'none', ?4, ?4, ?4)
             ON CONFLICT (id) DO UPDATE SET name = ?2, redirect_uris = ?3, fetched_at = ?4, last_used_at = MAX(last_used_at, ?4)",
        )?;
        keep.execute(params![id, name, serde_json::to_string(&returns)?, self.now.0])?;
        Ok(App { id: id.to_owned(), name, returns, proof: Proof::None, read_at: Some(self.now) })
    }

    /// Keeps an app that registered, and gives it its secret if it wants one. The same app without a secret is the same one
    /// again. `None` when there is no room.
    pub fn register(&self, registration: &Registration) -> Answer<Option<(App, Option<String>)>> {
        let Registration { name, returns, proof, .. } = registration;
        let mut sorted = returns.clone();
        sorted.sort_unstable();
        let form = (*proof == Proof::None).then(|| digest(&SHA256, json!({ "name": name, "redirect_uris": sorted }).to_string().as_bytes()));
        let form_id = form.as_ref().map(|form| format!("mc_{}", &URL_SAFE_NO_PAD.encode(form)[..22]));
        if let Some(id) = &form_id
            && let Some(known) = self.app(id)?
        {
            self.was_used(id)?;
            return Ok(Some((known, None)));
        }
        if !self.make_room()? {
            return Ok(None);
        }
        let app = App { id: form_id.unwrap_or_else(|| format!("mc_{}", random::<16>())), name: name.clone(), returns: returns.clone(), proof: *proof, read_at: None };
        let secret = (*proof != Proof::None).then(|| format!("bmk_{}", random_secret()));
        let form = form.map(|form| form.as_ref().iter().map(|byte| format!("{byte:02x}")).collect::<String>());
        let mut keep = self.db.prepare_cached(
            "INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, secret_hash, metadata_hash, created_at, last_used_at) VALUES (?1, 'registered', ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        )?;
        keep.execute(params![app.id, app.name, serde_json::to_string(&app.returns)?, app.proof.as_str(), secret.as_deref().map(hash), form, self.now.0])?;
        Ok(Some((app, secret)))
    }

    pub(crate) fn is_secret_of(&self, app: &str, secret: &str) -> Answer<bool> {
        let mut find = self.db.prepare_cached("SELECT secret_hash FROM oauth_clients WHERE id = ?")?;
        let kept: Option<String> = find.query_one([app], |row| row.get(0)).optional()?.flatten();
        // Compared for an app without one too, so that the time it takes tells nothing.
        let is_its = is_same(&hash(secret), kept.as_deref().unwrap_or_default());
        Ok(is_its && kept.is_some())
    }

    fn was_used(&self, app: &str) -> Answer<()> {
        self.db.prepare_cached("UPDATE oauth_clients SET last_used_at = MAX(last_used_at, ?) WHERE id = ?")?.execute(params![self.now.0, app])?;
        Ok(())
    }

    /// Whether there is room for one more app, after those went that nobody lets in.
    fn make_room(&self) -> Answer<bool> {
        let kept: u32 = self.db.query_one("SELECT COUNT(*) FROM oauth_clients", [], |row| row.get(0))?;
        let over = (kept + 1).saturating_sub(MOST_APPS);
        if over == 0 {
            return Ok(true);
        }
        let mut drop =
            self.db.prepare_cached(&format!("DELETE FROM oauth_clients WHERE id IN (SELECT id FROM oauth_clients WHERE NOT {IS_NAMED} ORDER BY last_used_at, id LIMIT :over)"))?;
        Ok(drop.execute(named_params! { ":now": self.now.0, ":over": over })? >= over as usize)
    }

    /// Whether a person can let this app in beside the others.
    pub fn has_room(&self, account: &str, app: &str) -> Answer<bool> {
        let mut count = self.db.prepare_cached("SELECT COUNT(*) FROM oauth_grants WHERE user_id = ? AND client_id <> ?")?;
        Ok(count.query_one([account, app], |row| row.get::<_, u32>(0))? < MOST_LET_IN)
    }

    /// The code with which the app gets what the person allowed it.
    pub fn code_for(&self, yes: &Yes) -> Answer<String> {
        let code = format!("bmc_{}", random_secret());
        let mut keep = self.db.prepare_cached(
            "INSERT INTO oauth_codes (hash, user_id, client_id, client_name, redirect_uri, redirect_host, challenge, scope, rotates, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?;
        let rotates = yes.app.proof == Proof::None;
        let until = self.now + CODE_HOLDS;
        keep.execute(params![hash(&code), yes.account, yes.app.id, yes.app.name, yes.returns_to, yes.host, yes.challenge, yes.scope, rotates, until.0])?;
        self.was_used(&yes.app.id)?;
        Ok(code)
    }

    /// What an app gets for a code. A code that was refused holds as before.
    pub(crate) fn redeem(&self, redeems: &Redeems) -> Answer<Result<Tokens, NoTokens>> {
        struct Code {
            account: String,
            app: String,
            returns_to: String,
            challenge: String,
            scope: String,
            rotates: bool,
            until: i64,
            grant: Option<String>,
        }
        let kept = hash(&redeems.code);
        let mut find = self.db.prepare_cached("SELECT user_id, client_id, redirect_uri, challenge, scope, rotates, expires_at, grant_id FROM oauth_codes WHERE hash = ?")?;
        let code = find.query_one([&kept], |row| {
            Ok(Code {
                account: row.get(0)?,
                app: row.get(1)?,
                returns_to: row.get(2)?,
                challenge: row.get(3)?,
                scope: row.get(4)?,
                rotates: row.get(5)?,
                until: row.get(6)?,
                grant: row.get(7)?,
            })
        });
        let Some(code) = code.optional()? else { return Ok(Err(NoTokens::Invalid)) };
        if let Some(grant) = code.grant {
            self.end(&grant, &code.app)?;
            return Ok(Err(NoTokens::UsedAgain { grant }));
        }
        let is_its = redeems.app == code.app && redeems.returned_to.as_ref().is_none_or(|address| *address == code.returns_to) && fits(&redeems.verifier, &code.challenge);
        if code.until <= self.now.0 || !is_its || !self.is_standing(&code.account)? || !self.has_room(&code.account, &code.app)? {
            return Ok(Err(NoTokens::Invalid));
        }
        let mut earlier = self.db.prepare_cached("SELECT id FROM oauth_grants WHERE user_id = ? AND client_id = ?")?;
        for grant in earlier.query_map([&code.account, &code.app], |row| row.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()? {
            self.end(&grant, &code.app)?;
        }
        let grant = format!("mg_{}", random::<9>());
        let mut give = self.db.prepare_cached(
            "INSERT INTO oauth_grants (id, user_id, client_id, client_name, redirect_host, scope, rotates, created_at)
             SELECT ?1, user_id, client_id, client_name, redirect_host, scope, rotates, ?2 FROM oauth_codes WHERE hash = ?3",
        )?;
        give.execute(params![grant, self.now.0, kept])?;
        self.db.prepare_cached("UPDATE oauth_codes SET grant_id = ? WHERE hash = ?")?.execute([&grant, &kept])?;
        self.was_used(&code.app)?;
        Ok(Ok(Tokens { access: self.access_token(&grant)?, refresh: self.refresh_token(&grant, code.rotates)?, scope: code.scope }))
    }

    /// New tokens for one for refreshing. They are given while the account is suspended too, when none of them opens
    /// anything: so the app works again afterwards.
    pub fn refresh(&self, token: &str, app: &str) -> Answer<Result<Tokens, NoTokens>> {
        struct Refresh {
            until: i64,
            used: Option<i64>,
            grant: String,
            app: String,
            scope: String,
            rotates: bool,
        }
        let kept = hash(token);
        let mut find = self.db.prepare_cached(
            "SELECT t.expires_at, t.used_at, g.id, g.client_id, g.scope, g.rotates FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.hash = ? AND t.kind = 'refresh'",
        )?;
        let found =
            find.query_one([&kept], |row| Ok(Refresh { until: row.get(0)?, used: row.get(1)?, grant: row.get(2)?, app: row.get(3)?, scope: row.get(4)?, rotates: row.get(5)? }));
        let Some(old) = found.optional()?.filter(|old| old.until > self.now.0 && old.app == app) else { return Ok(Err(NoTokens::Invalid)) };
        let refresh = if old.rotates {
            if old.used.is_some_and(|used| Time(used) + TAKEN_AGAIN < self.now) {
                self.end(&old.grant, &old.app)?;
                return Ok(Err(NoTokens::UsedAgain { grant: old.grant }));
            }
            self.db.prepare_cached("UPDATE oauth_tokens SET used_at = ? WHERE hash = ? AND used_at IS NULL")?.execute(params![self.now.0, kept])?;
            self.refresh_token(&old.grant, true)?
        } else {
            self.db.prepare_cached("UPDATE oauth_tokens SET expires_at = ? WHERE hash = ?")?.execute(params![(self.now + REFRESH_HOLDS).0, kept])?;
            token.to_owned()
        };
        self.was_used(app)?;
        Ok(Ok(Tokens { access: self.access_token(&old.grant)?, refresh, scope: old.scope }))
    }

    fn access_token(&self, grant: &str) -> Answer<String> {
        self.token(grant, "access", ACCESS, HOLDS, Some(MOST_ACCESS))
    }

    fn refresh_token(&self, grant: &str, rotates: bool) -> Answer<String> {
        self.token(grant, "refresh", "bmr_", REFRESH_HOLDS, rotates.then_some(MOST_REFRESH))
    }

    fn token(&self, grant: &str, kind: &str, prefix: &str, holds: Duration, most: Option<u32>) -> Answer<String> {
        let token = format!("{prefix}{}", random_secret());
        let mut keep = self.db.prepare_cached("INSERT INTO oauth_tokens (hash, grant_id, kind, expires_at) VALUES (?, ?, ?, ?)")?;
        keep.execute(params![hash(&token), grant, kind, (self.now + holds).0])?;
        if let Some(most) = most {
            let mut drop = self.db.prepare_cached(
                "DELETE FROM oauth_tokens WHERE rowid IN (SELECT rowid FROM oauth_tokens WHERE grant_id = ? AND kind = ? ORDER BY expires_at DESC, rowid DESC LIMIT -1 OFFSET ?)",
            )?;
            drop.execute(params![grant, kind, most])?;
        }
        Ok(token)
    }

    fn is_standing(&self, account: &str) -> Answer<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM standing WHERE id = ?")?.exists([account])?)
    }

    /// What a token for access stands for, as long as it holds and its person's account is there and not suspended.
    pub fn access(&self, token: &str) -> Answer<Option<Access>> {
        let token = hash(token);
        let mut find = self.db.prepare_cached(
            "SELECT g.user_id, g.id, g.client_name, g.scope, g.last_used_at FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN standing u ON u.id = g.user_id
             WHERE t.hash = ? AND t.kind = 'access' AND t.expires_at > ?",
        )?;
        let found = find.query_one(params![token, self.now.0], |row| {
            let came: Option<i64> = row.get(4)?;
            let is_new = came.is_none_or(|came| Time(came) + MINUTE <= self.now);
            Ok(Access { account: row.get(0)?, grant: row.get(1)?, app_name: row.get(2)?, rights: rights_in(row.get_ref(3)?.as_str()?), token: token.clone(), is_new })
        });
        Ok(found.optional()?)
    }

    /// Whether the token of this hash still opens something.
    pub fn holds(&self, token: &str) -> Answer<bool> {
        let mut find = self.db.prepare_cached(
            "SELECT 1 FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN standing u ON u.id = g.user_id WHERE t.hash = ? AND t.kind = 'access' AND t.expires_at > ?",
        )?;
        Ok(find.exists(params![token, self.now.0])?)
    }

    /// Notes that an app came.
    pub fn came(&self, grant: &str) -> Answer<()> {
        self.db.prepare_cached("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?")?.execute(params![self.now.0, grant])?;
        Ok(())
    }

    /// Ends the grant that a token of either kind belongs to; with `app`, only if it is that one's.
    pub fn revoke(&self, token: &str, app: Option<&str>) -> Answer<()> {
        let mut find = self.db.prepare_cached("SELECT g.id, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.hash = ?")?;
        let found: Option<(String, String)> = find.query_one([hash(token)], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
        match found {
            Some((grant, its)) if app.is_none_or(|app| app == its) => self.end(&grant, &its),
            _ => Ok(()),
        }
    }

    /// Whom a person let in, the first one first.
    pub fn grants(&self, account: &str) -> Answer<Vec<Grant>> {
        let mut find =
            self.db.prepare_cached("SELECT id, client_name, redirect_host, scope, created_at, last_used_at FROM oauth_grants WHERE user_id = ? ORDER BY created_at, id")?;
        let grants = find.query_map([account], |row| {
            Ok(Grant {
                id: row.get(0)?,
                app_name: row.get(1)?,
                host: row.get(2)?,
                rights: rights_in(row.get_ref(3)?.as_str()?),
                given: Time(row.get(4)?),
                used: row.get::<_, Option<i64>>(5)?.map(Time),
            })
        })?;
        Ok(grants.collect::<Result<_, _>>()?)
    }

    /// The person takes an app's access away. Whether there was one of theirs.
    pub fn take_away(&self, account: &str, grant: &str) -> Answer<bool> {
        let mut find = self.db.prepare_cached("SELECT client_id FROM oauth_grants WHERE id = ? AND user_id = ?")?;
        let Some(app) = find.query_one([grant, account], |row| row.get::<_, String>(0)).optional()? else { return Ok(false) };
        self.end(grant, &app)?;
        Ok(true)
    }

    fn end(&self, grant: &str, app: &str) -> Answer<()> {
        if self.db.prepare_cached("DELETE FROM oauth_grants WHERE id = ?")?.execute([grant])? == 0 {
            return Ok(());
        }
        // An app that nobody lets in goes a day after its last use, so this keeps it for as long as it is to stay.
        let mut keep = self
            .db
            .prepare_cached("UPDATE oauth_clients SET last_used_at = MAX(last_used_at, ?1) WHERE id = ?2 AND NOT EXISTS (SELECT 1 FROM oauth_grants WHERE client_id = ?2)")?;
        keep.execute(params![(self.now + (ENDED_STAYS - UNUSED_STAYS)).0, app])?;
        Ok(())
    }

    /// Forgets what has run out: codes, tokens, grants whose app has not come for so long that nothing refreshes them any
    /// more, and apps that nobody lets in.
    pub(crate) fn forget_what_ran_out(&self) -> Answer<()> {
        for ran_out in ["DELETE FROM oauth_codes WHERE expires_at <= ?", "DELETE FROM oauth_tokens WHERE expires_at <= ?"] {
            self.db.prepare_cached(ran_out)?.execute([self.now.0])?;
        }
        let mut find =
            self.db.prepare_cached("SELECT id, client_id FROM oauth_grants g WHERE NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = g.id AND t.kind = 'refresh')")?;
        for ended in find.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>()? {
            self.end(&ended.0, &ended.1)?;
        }
        let mut forget = self.db.prepare_cached(&format!("DELETE FROM oauth_clients WHERE last_used_at < :unused AND NOT {IS_NAMED}"))?;
        forget.execute(named_params! { ":now": self.now.0, ":unused": (self.now - UNUSED_STAYS).0 })?;
        Ok(())
    }
}

fn read_app(row: &Row<'_>) -> rusqlite::Result<App> {
    let is_broken = |column, error: Box<dyn std::error::Error + Send + Sync>| rusqlite::Error::FromSqlConversionFailure(column, Type::Text, error);
    Ok(App {
        id: row.get(0)?,
        name: row.get(1)?,
        returns: serde_json::from_str(row.get_ref(2)?.as_str()?).map_err(|error| is_broken(2, error.into()))?,
        proof: Proof::named(row.get_ref(3)?.as_str()?).ok_or_else(|| is_broken(3, "no way to show who one is".into()))?,
        read_at: row.get::<_, Option<i64>>(4)?.map(Time),
    })
}

fn rights_in(scope: &str) -> Vec<&'static str> {
    RIGHTS.into_iter().filter(|right| scope.split(' ').any(|word| word == *right)).collect()
}

/// Whether the challenge was made from this verifier (PKCE, S256).
fn fits(verifier: &str, challenge: &str) -> bool {
    let is_verifier = (43..=128).contains(&verifier.len()) && verifier.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._~-".contains(&byte));
    is_verifier && is_same(&URL_SAFE_NO_PAD.encode(digest(&SHA256, verifier.as_bytes())), challenge)
}

#[cfg(test)]
mod tests;
