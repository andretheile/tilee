//! The administrators' side of new accounts: the invitations they make and withdraw, and whether whoever joins may use the
//! builder. An invitation is a link that is shown once. It holds a place on the server for a week, or until it is used or
//! withdrawn.

use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use axum::routing::{delete, get, post};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::live::{Event, Live, Topic};
use tilee_kit::secrets::{hash, random, random_secret};
use tilee_kit::settings::Wrong;
use tilee_kit::{Answer, Everyone, Failed, Kit, Order, Refusal, Routes, Sent, Time, Who, moment};
use tilee_rules::addresses::Handle;
use tilee_rules::own_words;
use tilee_storage::joining::{Invitation, NewInvitation};
use tilee_storage::{Places, Refusal as Refused};
use tilee_workspaces::{Arrived, Making, SetupChanged, Workspaces};

use crate::codes::Codes;
use crate::entry::{Entry, Person};
use crate::joining::{Joining, Problem, Registration};

const BODY: usize = 4096;
/// How often it is looked whether an invitation ran out.
const LOOKS: Duration = Duration::from_secs(60);

struct Invitations {
    entry: Arc<Entry>,
    codes: Arc<Codes>,
    inviting: Inviting,
}

/// Whether the server takes anybody more, and how many.
#[derive(Clone, Copy)]
struct Inviting {
    registration: Registration,
    making: Making,
}

/// What administrators see of the accounts that are still to come.
#[derive(Serialize)]
struct NewAccounts {
    places: Places,
    registration: Registration,
    invitations: Vec<Invitation>,
    /// Whoever joins may use the builder.
    builder: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Switch {
    builder: bool,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Noted {
    note: Option<String>,
}

/// `/api/admin/new-accounts` and `/api/admin/invitations`.
pub(crate) fn routes(entry: &Arc<Entry>, codes: &Arc<Codes>, joining: &Joining, workspaces: &Workspaces) -> Routes {
    let inviting = Inviting { registration: joining.registration, making: workspaces.making() };
    let all = Arc::new(Invitations { entry: Arc::clone(entry), codes: Arc::clone(codes), inviting });
    tell_what_changes(&entry.kit);
    let state = || Arc::clone(&all);
    Routes::new()
        .at("/api/admin/new-accounts", Who::OPERATOR, get(Invitations::show).put(Invitations::set).with_state(state()))
        .at("/api/admin/invitations", Who::OPERATOR, post(Invitations::make).with_state(state()))
        .at("/api/admin/invitations/{id}", Who::OPERATOR, delete(Invitations::withdraw).with_state(state()))
}

impl Invitations {
    async fn show(State(this): State<Arc<Self>>) -> Answer<Json<NewAccounts>> {
        Arc::clone(&this.entry.kit).look_at_all(move |everyone| this.now(everyone)).await.map(Json)
    }

    async fn set(State(this): State<Arc<Self>>, person: Person, sent: Sent) -> Answer<Json<NewAccounts>> {
        let Switch { builder } = sent.json(BODY).await?;
        let set = Arc::clone(&this.entry.kit).change_all(move |everyone| {
            person.still(everyone)?;
            everyone.set_builder_for_new(builder)?;
            this.entry.tell_operators(everyone);
            this.now(everyone)
        });
        set.await.map(Json)
    }

    async fn make(State(this): State<Arc<Self>>, person: Person, sent: Sent) -> Answer<impl IntoResponse> {
        let Noted { note } = sent.refused_as("invalid_note").json_if_any(BODY).await?;
        let note = own_words::note(&note.unwrap_or_default()).map_err(|unfit| Refusal::invalid("invalid_note", unfit.to_string()))?;
        let (kit, most) = (Arc::clone(&this.entry.kit), this.inviting.making.most);
        let origin = kit.settings.origin.clone();
        let make = kit.change_all(move |everyone| {
            person.still(everyone)?;
            let made = this.inviting.invite(everyone, None, note, Some(&person.id), false)?;
            let (invitation, code) = made.map_err(|_| Refusal::conflict("no_places_left", format!("all {most} places are taken (MAX_WORKSPACES)")))?;
            this.entry.tell_operators(everyone);
            Ok(json!({ "invitation": invitation, "link": link(origin.as_str(), &code) }))
        });
        Ok((StatusCode::CREATED, Json(make.await?)))
    }

    async fn withdraw(State(this): State<Arc<Self>>, person: Person, Path(id): Path<String>) -> Answer<Json<Value>> {
        let withdraw = Arc::clone(&this.entry.kit).change_all(move |everyone| {
            person.still(everyone)?;
            let invitation = everyone.withdraw(&id)?.map_err(|refused| match refused {
                Refused::NotFound => Refusal::missing("unknown_invitation", "there is no such invitation"),
                _ => Refusal::conflict("invitation_ended", "this invitation was used, withdrawn or ran out already"),
            })?;
            this.codes.end_invitation(&id);
            this.entry.tell_operators(everyone);
            Ok(json!({ "invitation": invitation }))
        });
        withdraw.await.map(Json)
    }

    fn now(&self, everyone: &Everyone<'_>) -> Answer<NewAccounts> {
        let Inviting { registration, making } = self.inviting;
        Ok(NewAccounts { places: making.places(everyone)?, registration, invitations: everyone.invitations()?, builder: everyone.builder_for_new()? })
    }
}

impl Inviting {
    /// Makes an invitation, with its code, of which only the hash is kept. `made_by` is an administrator, or nobody for
    /// whoever does it on the server itself. `listed`: the workspace of this handle that a machine has is the person's own.
    fn invite(self, everyone: &Everyone<'_>, handle: Option<&Handle>, note: Option<String>, made_by: Option<&str>, listed: bool) -> Answer<Result<(Invitation, String), Refused>> {
        if self.registration == Registration::Closed {
            return Err(Refusal::conflict("registration_closed", "invitations are switched off on this server (REGISTRATION=closed)"));
        }
        let code = random_secret();
        let invitation = NewInvitation {
            id: format!("iv_{}", random::<9>()),
            code: hash(&code),
            handle: handle.map(|handle| handle.to_string()),
            note,
            made_by: made_by.map(str::to_owned),
            places: self.making.most,
            listed,
        };
        Ok(everyone.invite(&invitation)?.map(|invitation| (invitation, code)))
    }
}

/// Has the pages of the administrators ask again for what they show of new accounts.
pub(crate) fn tell_operators(live: &Live) {
    live.tell(&Topic::Operators, &Event::changed("invitations"));
}

/// Tells them what changes by itself: an invitation runs out, or the workspace of whoever used one is another.
fn tell_what_changes(kit: &Arc<Kit>) {
    let (workspaces, arrivals) = (kit.live.clone(), kit.live.clone());
    kit.on(move |_: &SetupChanged| tell_operators(&workspaces));
    kit.on(move |arrived: &Arrived| {
        if arrived.first {
            tell_operators(&arrivals);
        }
    });
    let (looks, looked) = (Arc::clone(kit), Arc::new(AtomicI64::new(kit.clock.now().0)));
    kit.work.every("invitations", LOOKS, move || {
        let (kit, looked) = (Arc::clone(&looks), Arc::clone(&looked));
        async move {
            let any_ran_out = kit.look_at_all(move |everyone| Ok(everyone.any_ran_out(Time(looked.swap(everyone.now().0, Ordering::Relaxed)))?));
            if any_ran_out.await? {
                tell_operators(&kit.live);
            }
            Ok(())
        }
    });
}

fn link(origin: &str, code: &str) -> String {
    format!("{origin}/invite/{code}")
}

/// `invite [--handle <handle> [--take-listed]] [--note <text>]`
pub(crate) async fn command(mut order: Order) -> Result<(), Failed> {
    let (listed, handle, note) = (order.takes("--take-listed"), order.value("--handle")?, order.value("--note")?);
    let [] = order.words()?;
    if listed && handle.is_none() {
        return Err(Failed::Misgiven("--take-listed goes with --handle <handle>".into()));
    }
    let note = own_words::note(&note.unwrap_or_default()).map_err(|unfit| Failed::Misgiven(format!("--note: {unfit}")))?;
    let handle = handle.map(|handle| handle.trim().to_lowercase());
    if let Some(problem) = handle.as_deref().and_then(Problem::in_word) {
        return Err(Failed::Because(problem.message));
    }
    let handle = handle.and_then(|handle| Handle::try_from(&*handle).ok());
    let wrong = |wrong: Wrong| Failed::Because(wrong.0);
    let inviting = Inviting { registration: Registration::read(&order.env).map_err(wrong)?, making: Making::read(&order.env).map_err(wrong)? };
    let asked = handle.clone();
    let made = order.kit.change_all(move |everyone| {
        let made = inviting.invite(everyone, asked.as_ref(), note, None, listed)?;
        made.map(|(_, code)| Ok(code)).unwrap_or_else(|refused| Err(why(everyone, inviting.making, asked.as_ref(), &refused)?))
    });
    order.out(link(order.kit.settings.origin.as_str(), &made.await?));
    let of = handle.map(|handle| format!(" for the handle \"{handle}\"")).unwrap_or_default();
    order.say(format!("One-time invite{of}, valid for 7 days. Send the link to the person."));
    Ok(())
}

/// Why there is no invitation, and what whoever runs the server can do about it.
fn why(everyone: &Everyone<'_>, making: Making, handle: Option<&Handle>, refused: &Refused) -> Answer<Refusal> {
    let Some(handle) = handle.filter(|_| *refused != Refused::NoPlacesLeft) else {
        let Places { total, used, held, .. } = making.places(everyone)?;
        let are = if used == 1 { "is" } else { "are" };
        let message = format!(
            "no place is left: MAX_WORKSPACES is {total}, {used} {are} used and {held} held by open invitations. Withdraw an invitation in the page, or raise MAX_WORKSPACES"
        );
        return Ok(Refusal::conflict("no_places_left", message));
    };
    // Nothing else may have it but a workspace that a machine still has.
    let is_listed_only = everyone.handle_problem(handle, None, true)?.is_none();
    Ok(match everyone.listed_workspace(handle)?.filter(|_| is_listed_only) {
        Some(listed) => Refusal::conflict(
            "handle_taken",
            format!(
                "the handle \"{handle}\" is taken: the provisioner of the machine \"{machine}\" lists a workspace of that name (its last report {at}). If that workspace is \
                 this person's (the hub's data was restored from a backup older than it), give --take-listed; if the machine is gone for good, forget its report with \
                 forget-inventory {machine}",
                machine = listed.machine,
                at = moment(listed.reported_at.as_deref())
            ),
        ),
        None => Problem::new(handle, refused).into(),
    })
}
