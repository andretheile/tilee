//! The administrators' side of new accounts: the invitations they make and withdraw, and whether whoever joins may use the
//! builder. An invitation is a link that is shown once. It holds a place on the server for a week, or until it is used or
//! withdrawn. A server without boards has no places to hold, and lets in whoever is invited.

use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::live::{Event, Live, Topic};
use tilee_kit::secrets::{hash, random, random_secret};
use tilee_kit::settings::{Settings, Wrong};
use tilee_kit::typed::{Body, delete, get, post};
use tilee_kit::{Answer, Everyone, Failed, Kit, Order, Refusal, Routes, Time, Who};
use tilee_rules::addresses::Handle;
use tilee_rules::own_words;
use tilee_storage::Places;
use tilee_workspaces::{Making, Mode, RemovalsChanged, SetupChanged, Workspaces};

use crate::codes::Codes;
use crate::entry::{Entry, Person};
use crate::joining::{Joining, Problem, Registration};
use crate::store::Refusal as Refused;
use crate::store::joining::{self, Invitation, NewInvitation};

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
#[derive(Serialize, JsonSchema)]
struct NewAccounts {
    /// Null on a server without boards, where nobody needs one.
    places: Option<Places>,
    registration: Registration,
    /// The open ones, and those that ended lately.
    invitations: Vec<Invitation>,
    /// Whoever joins may use the builder.
    builder: bool,
}

/// The one answer that has the link in it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NewInvitation")]
struct Made {
    invitation: Invitation,
    link: String,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "OneInvitation")]
struct Withdrawn {
    invitation: Invitation,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "BuilderForNew")]
struct Switch {
    builder: bool,
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(rename = "InvitationNote")]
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

    async fn set(State(this): State<Arc<Self>>, person: Person, sent: Body<Switch>) -> Answer<Json<NewAccounts>> {
        let Switch { builder } = sent.json(BODY).await?;
        let set = Arc::clone(&this.entry.kit).change_all(move |everyone| {
            person.still(everyone)?;
            joining::set_builder_for_new(everyone, builder)?;
            this.entry.tell_operators(everyone);
            this.now(everyone)
        });
        set.await.map(Json)
    }

    async fn make(State(this): State<Arc<Self>>, person: Person, sent: Body<Noted>) -> Answer<(StatusCode, Json<Made>)> {
        let Noted { note } = sent.refused_as("invalid_note").json_if_any(BODY).await?;
        let note = own_words::note(&note.unwrap_or_default()).map_err(|unfit| Refusal::invalid("invalid_note", unfit.to_string()))?;
        let (kit, most) = (Arc::clone(&this.entry.kit), this.inviting.making.most);
        let settings = Arc::clone(&kit);
        let make = kit.change_all(move |everyone| {
            person.still(everyone)?;
            let made = this.inviting.invite(everyone, New { note, made_by: Some(&person.id), ..New::default() })?;
            let (invitation, code) = made.map_err(|_| Refusal::conflict("no_places_left", format!("all {most} places are taken (MAX_WORKSPACES)")))?;
            this.entry.tell_operators(everyone);
            Ok(Made { invitation, link: link(&settings.settings, &code) })
        });
        Ok((StatusCode::CREATED, Json(make.await?)))
    }

    async fn withdraw(State(this): State<Arc<Self>>, person: Person, Path(id): Path<String>) -> Answer<Json<Withdrawn>> {
        let withdraw = Arc::clone(&this.entry.kit).change_all(move |everyone| {
            person.still(everyone)?;
            let invitation = joining::withdraw(everyone, &id)?.map_err(|refused| match refused {
                Refused::NotFound => Refusal::missing("unknown_invitation", "there is no such invitation"),
                _ => Refusal::conflict("invitation_ended", "this invitation was used, withdrawn or ran out already"),
            })?;
            this.codes.end_invitation(&id);
            this.entry.tell_operators(everyone);
            Ok(Withdrawn { invitation })
        });
        withdraw.await.map(Json)
    }

    fn now(&self, everyone: &Everyone<'_>) -> Answer<NewAccounts> {
        let Inviting { registration, making } = self.inviting;
        let places = most(making).map(|_| making.places(everyone)).transpose()?;
        Ok(NewAccounts { places, registration, invitations: joining::invitations(everyone)?, builder: joining::builder_for_new(everyone)? })
    }
}

/// What an invitation is to be.
#[derive(Default)]
struct New<'a> {
    handle: Option<&'a Handle>,
    note: Option<String>,
    /// An administrator, or nobody for whoever does it on the server itself.
    made_by: Option<&'a str>,
    /// The workspace of this handle that a machine has is the person's own.
    listed: bool,
    /// It takes the place of the open one for the same handle.
    anew: bool,
}

impl Inviting {
    /// Makes an invitation, with its code, of which only the hash is kept.
    fn invite(self, everyone: &Everyone<'_>, new: New<'_>) -> Answer<Result<(Invitation, String), Refused>> {
        let New { handle, note, made_by, listed, anew } = new;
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
            places: most(self.making),
            listed,
            anew,
        };
        Ok(joining::invite(everyone, &invitation)?.map(|invitation| (invitation, code)))
    }
}

/// How many can be invited, if that is counted.
fn most(making: Making) -> Option<i64> {
    (making.mode != Mode::None).then_some(making.most)
}

/// Has the pages of the administrators ask again for what they show of new accounts.
pub(crate) fn tell_operators(live: &Live) {
    live.tell(&Topic::Operators, &Event::changed("invitations"));
}

/// Tells them what changes by itself: an invitation runs out, how far the workspace of whoever used one is, or a
/// workspace that waits to be removed.
fn tell_what_changes(kit: &Arc<Kit>) {
    let (made, removed) = (kit.live.clone(), kit.live.clone());
    kit.on(move |_: &SetupChanged| tell_operators(&made));
    kit.on(move |_: &RemovalsChanged| tell_operators(&removed));
    let (looks, looked) = (Arc::clone(kit), Arc::new(AtomicI64::new(kit.clock.now().0)));
    kit.work.every("invitations", LOOKS, move || {
        let (kit, looked) = (Arc::clone(&looks), Arc::clone(&looked));
        async move {
            let any_ran_out = kit.look_at_all(move |everyone| Ok(joining::any_ran_out(everyone, Time(looked.swap(everyone.now().0, Ordering::Relaxed)))?));
            if any_ran_out.await? {
                tell_operators(&kit.live);
            }
            Ok(())
        }
    });
}

fn link(settings: &Settings, code: &str) -> String {
    settings.first_link(&format!("/invite/{code}"))
}

/// `invite [--handle <handle> [--anew] [--take-listed]] [--note <text>]`
pub(crate) async fn command(mut order: Order) -> Result<(), Failed> {
    let (listed, anew, handle, note) = (order.takes("--take-listed"), order.takes("--anew"), order.value("--handle")?, order.value("--note")?);
    let [] = order.words()?;
    if let Some((_, word)) = [(listed, "--take-listed"), (anew, "--anew")].into_iter().find(|(is_given, _)| *is_given && handle.is_none()) {
        return Err(Failed::Misgiven(format!("{word} goes with --handle <handle>")));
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
        let made = inviting.invite(everyone, New { handle: asked.as_ref(), note, made_by: None, listed, anew })?;
        made.map(|(_, code)| Ok(code)).unwrap_or_else(|refused| Err(why(everyone, inviting.making, asked.as_ref(), &refused)?))
    });
    order.out(link(&order.kit.settings, &made.await?));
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
    Problem::for_operator(everyone, handle, refused)
}
