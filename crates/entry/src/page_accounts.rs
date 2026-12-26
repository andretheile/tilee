//! Page accounts, which stand for a thing such as a club. Nobody signs in to one: the persons who manage it act for it, each
//! in the browser in which they said so, and are themselves again when they say that, or manage it no more.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::typed::{Body, get, patch, post, put};
use tilee_kit::{Answer, Asks, Confirmed, Everyone, Failed, Kit, Order, Place, Refusal, Routes, Who};
use tilee_rules::addresses;
use tilee_rules::own_words;
use tilee_rules::text::{first_units, trim};
use tilee_storage::{Kind, Named, Profile, State as Stands};
use tilee_workbench::Workbench;

use crate::deletion::{self, Asker, IsDeleted, Sure};
use crate::entry::{Entry, Person, handle_in, not_signed_in};
use crate::joining::{Joining, Problem, full};
use crate::me::Me;
use crate::store::deleting::With;
use crate::store::managers::{self, Limits};
use crate::store::{Outcome, Refusal as Refused};

const BODY: usize = 16 * 1024;
/// How many a person may make in 24 hours, so that nobody uses up handles by making and deleting them.
const A_DAY: i64 = 5;

struct PageAccounts {
    entry: Arc<Entry>,
    joining: Arc<Joining>,
    /// How many a person may manage.
    most: i64,
}

/// One of them, as those who manage it see it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PageAccount")]
struct Managed {
    #[serde(flatten)]
    account: Named,
    /// The owner first.
    managers: Vec<Named>,
    /// The handle of its longest-standing manager, who alone removes others and deletes it.
    owner: String,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PageAccounts")]
struct AllManaged {
    accounts: Vec<Managed>,
    /// How many a person may manage.
    max: i64,
}

/// What ended with a manager, and what they may have seen that goes on working: whoever remains can make it anew.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ManagerRemoved")]
struct Removed {
    /// The programs that publish to the account with a token that this manager made, by name.
    sources: Vec<String>,
    /// The tiles that have an address to which others push.
    push_addresses: Vec<String>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PageAccountWithoutManager")]
struct WithoutManager {
    #[serde(flatten)]
    account: Managed,
    removed: Removed,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "NewPageAccount")]
struct New {
    handle: String,
    name: String,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "PageAccountName")]
struct Renamed {
    name: String,
}

#[derive(Deserialize, JsonSchema)]
struct ActAs {
    handle: String,
}

/// How many a person may manage: `MAX_PAGE_ACCOUNTS`.
fn most(env: &Env) -> Result<i64, Wrong> {
    Ok(env.count("MAX_PAGE_ACCOUNTS", 0, 1000, 5)?.cast_signed())
}

/// `/api/page-accounts`, and `/api/session/act-as` for the browser that asks.
pub(crate) fn routes(entry: &Arc<Entry>, joining: &Arc<Joining>, env: &Env) -> Result<Routes, Wrong> {
    let most = most(env)?;
    let all = Arc::new(PageAccounts { entry: Arc::clone(entry), joining: Arc::clone(joining), most });
    let state = || Arc::clone(&all);
    Ok(Routes::new()
        .at("/api/page-accounts", Who::PERSON, get(PageAccounts::list).post(PageAccounts::make).with_state(state()))
        .at("/api/page-accounts/{handle}", Who::PERSON, patch(PageAccounts::rename).delete(PageAccounts::delete).with_state(state()))
        .at("/api/page-accounts/{handle}/managers/{person}", Who::PERSON, put(PageAccounts::add).delete(PageAccounts::remove).with_state(state()))
        .at("/api/session/act-as", Who::PERSON, post(PageAccounts::act_as).delete(PageAccounts::act_as_oneself).with_state(state())))
}

impl PageAccounts {
    async fn list(State(this): State<Arc<Self>>, person: Person) -> Answer<Json<AllManaged>> {
        let list = Arc::clone(&this.entry.kit).look_at_all(move |everyone| {
            let mut accounts = Vec::new();
            for account in everyone.managed_by(&person.id)? {
                if everyone.state(&account.id)? != Stands::Deleting {
                    accounts.push(Managed::of(everyone, account)?);
                }
            }
            Ok(AllManaged { accounts, max: this.most })
        });
        list.await.map(Json)
    }

    async fn make(State(this): State<Arc<Self>>, person: Person, sent: Body<New>) -> Answer<(StatusCode, Json<Managed>)> {
        let New { handle, name } = sent.json(BODY).await?;
        let (handle, name) = (trim(&handle).to_lowercase(), name_in(&name)?);
        let kit = Arc::clone(&this.entry.kit);
        let make = Arc::clone(&kit).change_all(move |everyone| {
            person.still(everyone)?;
            let limits = Limits { managed: this.most, in_a_day: Some(A_DAY), accounts: Some(this.joining.accounts) };
            let account = create(&kit, everyone, &handle, &name, &person.id, limits, false)?.map_err(|refused| this.refuses(&handle, &refused))?;
            let id = account.id.clone();
            everyone.after(move || kit.happened("account.made", [("account", id.into()), ("how", "page".into())]));
            Managed::of(everyone, account)
        });
        Ok((StatusCode::CREATED, Json(make.await?)))
    }

    /// Why there is no page account of this handle.
    fn refuses(&self, handle: &str, refused: &Refused) -> Refusal {
        match refused {
            Refused::AccountsFull => full("accounts (MAX_ACCOUNTS)"),
            Refused::TooMany => Refusal::conflict("too_many_page_accounts", format!("you can manage at most {} page accounts", self.most)),
            Refused::TooManyToday { retry_at } => {
                let message = format!("you can make at most {A_DAY} page accounts in 24 hours; the next one from {retry_at}");
                Refusal::new(StatusCode::TOO_MANY_REQUESTS, "page_accounts_today", message).beside("retryAt", retry_at)
            }
            Refused::NotAPerson => not_signed_in(),
            of_handle => Problem::new(handle, of_handle).into(),
        }
    }

    async fn rename(State(this): State<Arc<Self>>, person: Person, Path(handle): Path<String>, sent: Body<Renamed>) -> Answer<Json<Managed>> {
        let asked = sent.json(BODY).await;
        let live = this.entry.kit.live.clone();
        let rename = this.entry.kit.change_all(move |everyone| {
            let account = managed(everyone, &person, &handle)?;
            let Renamed { name } = asked?;
            let name = name_in(&name)?;
            everyone.rename(&account.id, &name)?;
            let page = Topic::Page(account.id.as_str().into());
            everyone.after(move || live.tell(&page, &Event::changed("page")));
            Managed::of(everyone, Profile { name, ..account })
        });
        rename.await.map(Json)
    }

    async fn add(State(this): State<Arc<Self>>, person: Person, Path((handle, named)): Path<(String, String)>) -> Answer<Json<Managed>> {
        let add = Arc::clone(&this.entry.kit).change_all(move |everyone| {
            let account = managed(everyone, &person, &handle)?;
            let named = this.named(everyone, &named)?;
            match managers::add_manager(everyone, &account.id, &named.id, this.most)? {
                Ok(_) => Managed::of(everyone, account),
                Err(Refused::TooMany) => Err(Refusal::conflict("too_many_page_accounts", format!("{} manages {} page accounts already", named.handle, this.most))),
                Err(_) => Err(nobody(&named.handle)),
            }
        });
        add.await.map(Json)
    }

    /// The account that somebody means who typed this.
    fn named(&self, everyone: &Everyone<'_>, typed: &str) -> Answer<Profile> {
        let handle = match addresses::Person::read(typed, &self.entry.here) {
            Some(addresses::Person { server: Some(_), .. }) => {
                let (who, here) = (trim(typed).to_lowercase(), &self.entry.here);
                let message = format!("\"{}\" is on another server; only somebody with an account on {here} can be named", first_units(&who, 80));
                return Err(Refusal::missing("other_server", message));
            }
            Some(addresses::Person { handle, .. }) => handle.to_string(),
            None => trim(typed).to_lowercase(),
        };
        everyone.called(&handle)?.ok_or_else(|| nobody(&handle))
    }

    async fn remove(State(this): State<Arc<Self>>, person: Person, Path((handle, named)): Path<(String, String)>) -> Answer<Json<WithoutManager>> {
        let named = trim(&named).to_lowercase();
        let kit = Arc::clone(&this.entry.kit);
        let live = kit.live.clone();
        let remove = kit.change_all(move |everyone| {
            let account = managed(everyone, &person, &handle)?;
            let no_manager = || Refusal::missing("unknown_user", format!("{} does not manage this page account", first_units(&named, 40)));
            let manager = everyone.called(&named)?.ok_or_else(no_manager)?;
            let ended = managers::remove_manager(everyone, &account.id, &manager.id, &person.id)?.map_err(|refused| match refused {
                Refused::Last => Refusal::conflict("last_manager", "a page account needs at least one manager; add another one first"),
                Refused::NotOwner => not_owner(),
                _ => no_manager(),
            })?;
            if !ended.is_empty() {
                let pages = Topic::Account(account.id.as_str().into());
                everyone.after(move || live.tell(&pages, &Event::changed("sources")));
            }
            let removed = Removed { sources: ended.into_iter().map(|source| source.name).collect(), push_addresses: Workbench::pushed(everyone, &account.id)? };
            Ok((manager.id, WithoutManager { account: Managed::of(everyone, account)?, removed }))
        });
        let (manager, rest) = remove.await?;
        this.entry.kit.end_those_who_may_not(Some(&manager)).await;
        Ok(Json(rest))
    }

    /// Its owner deletes one that nobody else manages, for good.
    async fn delete(State(this): State<Arc<Self>>, person: Person, asks: Asks, Path(handle): Path<String>, sent: Body<Sure>) -> Answer<(StatusCode, Confirmed, Json<IsDeleted>)> {
        let sure = sent.json_if_any(BODY).await;
        let kit = Arc::clone(&this.entry.kit);
        let look = kit.look_at_all(move |everyone| {
            let account = managed(everyone, &person, &handle)?;
            may_delete(everyone, &person, &account)?;
            Ok((person, account))
        });
        let (person, account) = look.await?;
        let sure = sure?;
        if !sure.is_of(&account.handle) {
            return Err(Refusal::invalid("handle_mismatch", "type the page account’s handle to delete it"));
        }
        let confirmed = kit.confirm(asks, sure.password, Place::PageAccounts).await?;
        let marks = Arc::clone(&kit);
        let delete = kit.change_all(move |everyone| {
            let account = managed(everyone, &person, &account.handle)?;
            may_delete(everyone, &person, &account)?;
            let marked = deletion::mark(&marks, everyone, &account.id, &Asker::Person, &With::These(Vec::new()))?;
            marked.map_err(|_| Refusal::conflict("deleting", "this page account is being deleted already"))
        });
        delete.await?;
        Ok((StatusCode::ACCEPTED, confirmed, Json(IsDeleted::FROM_NOW_ON)))
    }

    async fn act_as(State(this): State<Arc<Self>>, person: Person, sent: Body<ActAs>) -> Answer<Json<Me>> {
        let ActAs { handle } = sent.json(BODY).await?;
        this.act(person, move |everyone, person| managed(everyone, person, &handle).map(|account| Some(account.id))).await
    }

    async fn act_as_oneself(State(this): State<Arc<Self>>, person: Person) -> Answer<Json<Me>> {
        this.act(person, |_, _| Ok(None)).await
    }

    /// Has the browser act for an account from now on, or for its person. What it had open was the other account's, and ends.
    async fn act(self: Arc<Self>, person: Person, whom: impl FnOnce(&Everyone<'_>, &Person) -> Answer<Option<String>> + Send + 'static) -> Answer<Json<Me>> {
        let (kit, id) = (Arc::clone(&self.entry.kit), Arc::clone(&person.id));
        let act = kit.change_all(move |everyone| {
            let whom = whom(everyone, &person)?;
            if !everyone.act_as(&person.session, whom.as_deref())? {
                return Err(if whom.is_some() { unknown() } else { not_signed_in() });
            }
            self.entry.me(everyone, whom.as_deref().unwrap_or(&person.id), &person.id)
        });
        let me = act.await?;
        kit.end_those_who_may_not(Some(&id)).await;
        Ok(Json(me.who_alone()))
    }
}

impl Managed {
    fn of(everyone: &Everyone<'_>, account: Profile) -> Answer<Self> {
        let (managers, owner) = (managers::managers(everyone, &account.id)?, managers::owner(everyone, &account.id)?);
        let owner = managers.iter().find(|manager| Some(&manager.id) == owner.as_ref()).or(managers.first()).map(|manager| manager.handle.clone());
        Ok(Self { account: account.into(), managers: managers.into_iter().map(Named::from).collect(), owner: owner.unwrap_or_default() })
    }
}

/// Makes one, and the person its owner. `listed` as an administrator says it of an invitation.
fn create(kit: &Kit, everyone: &Everyone<'_>, handle: &str, name: &str, person: &str, limits: Limits, listed: bool) -> Answer<Outcome<Profile>> {
    let mut drawn = 0;
    loop {
        let id = kit.tuning.account_number(handle, drawn);
        match managers::create_page_account(everyone, &id, handle, name, person, limits, listed)? {
            Ok(account) => return account.map(Ok).ok_or_else(|| Refusal::impossible("a new page account is not there")),
            Err(Refused::IdTaken) => drawn += 1,
            Err(refused) => return Ok(Err(refused)),
        }
    }
}

/// `page-account <handle> --manager <user> [--name <name>] [--take-listed]`: makes one, or gives one another manager.
pub(crate) async fn command(mut order: Order) -> Result<(), Failed> {
    let (listed, manager, name) = (order.takes("--take-listed"), order.value("--manager")?, order.value("--name")?);
    let handle = handle_in(order.words::<1>()?[0]);
    let manager = handle_in(&manager.ok_or_else(|| Failed::Misgiven("it needs a manager: --manager <user>".into()))?);
    let name = own_words::account(name.as_deref().unwrap_or(&handle)).map_err(|unfit| Failed::Misgiven(format!("--name: {unfit}")))?;
    let most = most(&order.env).map_err(|Wrong(why)| Failed::Because(why))?;

    let kit = Arc::clone(&order.kit);
    let make = order.kit.change_all(move |everyone| {
        let failed = |why: String| Refusal::conflict("not_done", why);
        let too_many = || failed(format!("\"{manager}\" manages {most} page accounts already (MAX_PAGE_ACCOUNTS)"));
        let person = everyone.called(&manager)?.filter(|person| person.kind == Kind::Person);
        let person = person.ok_or_else(|| failed(format!("there is no person \"{manager}\" (a manager signs in, so it cannot be a page account)")))?;
        if let Some(account) = everyone.called(&handle)? {
            if account.kind != Kind::Page {
                return Err(failed(format!("\"{handle}\" is a person's account, not a page account")));
            }
            let is_new = managers::add_manager(everyone, &account.id, &person.id, most)?.map_err(|_| too_many())?;
            let said = if is_new { format!("\"{manager}\" now manages the page account \"{handle}\".") } else { format!("\"{manager}\" manages \"{handle}\" already.") };
            return Ok((None, said));
        }
        let limits = Limits { managed: most, in_a_day: None, accounts: None };
        match create(&kit, everyone, &handle, &name, &person.id, limits, listed)? {
            Ok(_) => {}
            Err(Refused::TooMany) => return Err(too_many()),
            Err(refused) => return Err(Problem::for_operator(everyone, &handle, &refused)?),
        }
        let said = format!(
            "Created the page account \"{handle}\" ({name}), managed by \"{manager}\". It has no password: {manager} switches into it in Settings, Page accounts.\n\
             Give it a workspace like any account: scripts/add-workspace {handle}"
        );
        Ok((Some(handle), said))
    });
    let (made, said) = make.await?;
    if let Some(handle) = made {
        order.out(handle);
    }
    order.say(said);
    Ok(())
}

/// The page account of this handle, if this person manages it. For every other one the answer is the same, whether there is
/// one or not.
fn managed(everyone: &Everyone<'_>, person: &Person, handle: &str) -> Answer<Profile> {
    person.still(everyone)?;
    let account = everyone.called(&trim(handle).to_lowercase())?.filter(|account| account.kind == Kind::Page).ok_or_else(unknown)?;
    let is_theirs = managers::manages(everyone, &person.id, &account.id)? && everyone.state(&account.id)? != Stands::Deleting;
    if is_theirs { Ok(account) } else { Err(unknown()) }
}

fn may_delete(everyone: &Everyone<'_>, person: &Person, account: &Profile) -> Answer<()> {
    if person.account != person.id {
        return Err(Refusal::conflict("acting_as_page", "you are acting for a page account: stop acting for it first, then delete the page account"));
    }
    if managers::owner(everyone, &account.id)?.as_deref() != Some(&*person.id) {
        return Err(not_owner());
    }
    if managers::managers(everyone, &account.id)?.len() > 1 {
        let message = "this page account has other managers: it is deleted only by its last manager; remove yourself from its managers instead";
        return Err(Refusal::conflict("other_managers", message));
    }
    Ok(())
}

fn not_owner() -> Refusal {
    Refusal::forbidden("not_owner", "only the owner of this page account, its longest-standing manager, can remove other managers or delete it")
}

fn unknown() -> Refusal {
    Refusal::missing("unknown_page_account", "you manage no page account with this handle")
}

fn nobody(handle: &str) -> Refusal {
    Refusal::missing("unknown_user", format!("there is no person \"{}\" here", first_units(handle, 40)))
}

fn name_in(typed: &str) -> Answer<String> {
    own_words::account(typed).map_err(|unfit| Refusal::invalid("invalid_body", unfit.to_string()))
}
