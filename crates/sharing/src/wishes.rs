//! What people wish for in a tile that somebody shares with them: "Can it show who has the key?"
//!
//! Whoever has the tile may wish, also to look at it only. A wish goes to the tile's owner and to nobody else: people on one
//! list never learn of each other through one. The owner has it built, or says that it is not for now. Nothing is built
//! because of a wish alone: that takes the owner's press, and the page then hands it to their builder.
//!
//! From that press on the tile is withheld ([`Boards::withhold`](tilee_boards::Boards::withhold)): what the builder makes of
//! it is seen by its owner only, until they give it to everybody, which is when the wish is in the tile, or take it back.
//!
//! No run of an agent reads, sends or settles a wish. Its text is somebody else's words: the owner has read it before their
//! builder does.
//!
//! A wish goes with its tile, with either account, and when whoever wished has the tile no longer.

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{OptionalExtension, Params, Row, ToSql, params};
use schemars::JsonSchema;
use serde::de::IntoDeserializer;
use serde::de::value::{Error as NoWord, StrDeserializer};
use serde::{Deserialize, Serialize};
use tilee_boards::Board;
use tilee_channels::{Notice, NoticeTile};
use tilee_chat::{Conversation, Ended};
use tilee_kit::typed::{self, Body, Done, get, put};
use tilee_kit::{Answer, Caller, Deleting, Everyone, Refusal, Routes, Time, Who, secrets};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::telegram::links_in;
use tilee_storage::{Named, State as Standing, Text};

use crate::asks::{self, A_DAY_TO_ONE, About, Stop, too_fast};
use crate::notices::{Entry, Facts};
use crate::tells::{Again, Tells};
use crate::{Sharing, address, handle_of};

/// The longest wish, in characters.
const TEXT: usize = 300;
/// How many wishes of one person for one tile are open at most, and how many of all people.
const OPEN: usize = 5;
const OPEN_IN_ALL: usize = 50;
/// A wish that is in the tile, or not for now, is kept for this many days, and any other for so many.
const KEPT_DAYS: i64 = 30;
const OPEN_DAYS: i64 = 180;
/// At most this many in one answer.
const LISTED: u32 = 300;
const ROUND: Duration = Duration::from_secs(60 * 60);
const BODY: usize = 8 * 1024;
/// The code with which a body of another form is refused.
const WRONG: &str = "invalid_wish";

/// How far a wish is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "WishState")]
enum Far {
    /// It waits for the tile's owner.
    Open,
    /// The owner's builder has it. What comes of it is the owner's alone.
    Taken,
    /// Everybody has the tile with it.
    In,
    /// Not for now.
    Declined,
}

impl ToSql for Far {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        match self {
            Self::Open => "open",
            Self::Taken => "taken",
            Self::In => "in",
            Self::Declined => "declined",
        }
        .to_sql(to)
    }
}

impl FromSql for Far {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let word: StrDeserializer<'_, NoWord> = value.as_str()?.into_deserializer();
        Self::deserialize(word).map_err(|error| FromSqlError::Other(Box::new(error)))
    }
}

/// A wish as it is kept.
struct Kept {
    id: String,
    owner: String,
    tile: String,
    person: String,
    text: String,
    at: Time,
    far: Far,
    since: Time,
}

const KEPT: &str = "SELECT id, owner_id, widget, person_id, text, at, state, state_at FROM wishes";

impl Kept {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        let (at, since): (Text, Text) = (row.get(5)?, row.get(7)?);
        Ok(Self { id: row.get(0)?, owner: row.get(1)?, tile: row.get(2)?, person: row.get(3)?, text: row.get(4)?, at: at.0, far: row.get(6)?, since: since.0 })
    }

    fn all(everyone: &Everyone<'_>, which: &str, with: impl Params) -> Answer<Vec<Self>> {
        let mut all = everyone.db().prepare_cached(&format!("{KEPT} WHERE {which}"))?;
        Ok(all.query_map(with, Self::read)?.collect::<rusqlite::Result<_>>()?)
    }

    fn one(everyone: &Everyone<'_>, id: &str) -> Answer<Option<Self>> {
        Ok(everyone.db().prepare_cached(&format!("{KEPT} WHERE id = ?"))?.query_one([id], Self::read).optional()?)
    }

    /// Those that the owner's builder has.
    fn taken(everyone: &Everyone<'_>, owner: &str, tile: &str) -> Answer<Vec<Self>> {
        Self::all(everyone, "owner_id = ? AND widget = ? AND state = 'taken'", [owner, tile])
    }

    fn becomes(&self, everyone: &Everyone<'_>, far: Far, tells: &mut Tells) -> Answer<()> {
        everyone.db().prepare_cached("UPDATE wishes SET state = ?, state_at = ? WHERE id = ?")?.execute(params![far, Text(everyone.now()), self.id])?;
        self.tell(tells);
        Ok(())
    }

    fn goes(&self, everyone: &Everyone<'_>, tells: &mut Tells) -> Answer<()> {
        everyone.db().prepare_cached("DELETE FROM wishes WHERE id = ?")?.execute([&self.id])?;
        self.tell(tells);
        Ok(())
    }

    fn tell(&self, tells: &mut Tells) {
        tells.again(Again::Wishes, [&self.owner, &self.person]);
        tells.again(Again::Notices, [&self.owner, &self.person]);
    }
}

/// A wish as its tile's owner sees it, or whoever has it.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileWish")]
pub(crate) struct Wish {
    id: String,
    /// The tile as this person's board names it.
    #[serde(rename = "ref")]
    address: String,
    title: String,
    /// Whose wish it is, for the tile's owner; whose tile it is, for whoever wishes.
    with: Arc<Named>,
    /// The person who sees this has the wish.
    mine: bool,
    text: String,
    state: Far,
    at: Time,
    /// Since when it is so far.
    since: Time,
}

/// Why something about a wish is not done.
enum Not {
    /// There is no such wish or tile for this person, for whatever reason.
    Found,
    Text,
    Link,
    Own,
    Stopped,
    TooManyOpen,
    TooManyADay,
    /// It is with the builder.
    Taken,
    /// It is in the tile already.
    In,
    Building,
}

impl From<Not> for Refusal {
    fn from(not: Not) -> Self {
        match not {
            Not::Found => Self::missing("not_found", "there is no such wish or tile for you"),
            Not::Text => Self::invalid("wish_text", format!("a wish has 1 to {TEXT} characters")),
            Not::Link => Self::invalid("wish_link", "a wish may not hold a web or mail address, a @name or a /command"),
            Not::Own => Self::conflict("wish_own_tile", "this tile is yours: tell your builder what to change"),
            Not::Stopped => Self::conflict("cannot_wish", "the tile’s owner takes no wishes from you"),
            Not::TooManyOpen => Self::conflict("wish_too_many", format!("a tile has at most {OPEN} open wishes of one person, and {OPEN_IN_ALL} in all")),
            Not::TooManyADay => Self::new(StatusCode::TOO_MANY_REQUESTS, "wished_enough", format!("a person asks and wishes from another at most {A_DAY_TO_ONE} times a day")),
            Not::Taken => Self::conflict("wish_taken", "your builder has this wish: give the tile to everybody, or take it back"),
            Not::In => Self::conflict("wish_in", "this wish is in the tile already"),
            Not::Building => Self::conflict("still_building", "your builder is still at work"),
        }
    }
}

pub(crate) fn begin(sharing: &Arc<Sharing>) {
    let weak = Arc::downgrade(sharing);
    sharing.kit.on(move |Deleting { account }| {
        if let Some(this) = weak.upgrade() {
            let account = Arc::clone(account);
            this.clone().aside("wish.leave-failed", async move { this.leaves_wishes(&account).await });
        }
    });
    // What the builder made is there to be looked at.
    let weak = Arc::downgrade(sharing);
    sharing.kit.on(move |Ended { account, run, .. }: &Ended| {
        if let Some(this) = weak.upgrade().filter(|_| run.conversation == Conversation::Builder) {
            let account = Arc::clone(account);
            this.clone().aside("wish.not-told", async move { this.has_built(&account).await });
        }
    });
    let weak = Arc::downgrade(sharing);
    sharing.kit.work.every("wishes", ROUND, move || {
        let this = weak.upgrade();
        async move {
            match this {
                Some(this) => this.sweep().await,
                None => Ok(()),
            }
        }
    });
}

/// What follows for wishes from who has the owner's tiles now. While its owner is suspended a tile is shown to nobody, and
/// nothing goes by that.
pub(crate) fn follow(everyone: &Everyone<'_>, owner: &str, board: &Arc<Board>, tells: &mut Tells) -> Answer<()> {
    let is_served = everyone.state(owner)? == Standing::Served;
    for wish in Kept::all(everyone, "owner_id = ?", [owner])? {
        let has = match TileName::try_from(&*wish.tile) {
            Ok(tile) if board.tiles.contains_key(&tile) => {
                // Whoever is suspended has it again once they are not.
                !is_served || everyone.state(&wish.person)? != Standing::Served || About { everyone, owner, board, tile: &tile }.has(&wish.person)?
            }
            _ => false,
        };
        if !has {
            wish.goes(everyone, tells)?;
        }
    }
    Ok(())
}

impl Sharing {
    /// The wishes that this person sees which are kept so: those for their tiles, and their own.
    async fn wishes(self: &Arc<Self>, person: &Arc<str>, which: &'static str) -> Answer<Vec<Wish>> {
        let me = Arc::clone(person);
        let kept = self.kit.look_at_all(move |everyone| {
            Kept::all(everyone, &format!("(owner_id = ?1 OR person_id = ?1) AND {which} ORDER BY state IN ('in', 'declined'), state_at DESC, rowid DESC LIMIT {LISTED}"), [&*me])
        });
        let kept = kept.await?;
        let (me, boards) = (Arc::clone(person), self.all_published(kept.iter().map(|wish| wish.owner.clone())).await?);
        let seen = self.kit.look_at_all(move |everyone| {
            let language = everyone.language(&me)?;
            let mut seen = Vec::new();
            for wish in kept {
                if let Some(board) = boards.get(&wish.owner) {
                    seen.extend(wish_to(everyone, board, &me, language, wish)?);
                }
            }
            Ok(seen)
        });
        seen.await
    }

    async fn wish_told(self: &Arc<Self>, caller: &Caller, id: &str) -> Answer<Json<Wish>> {
        let id = id.to_owned();
        let wish = self.wishes(&caller.account, "1").await?.into_iter().find(|wish| wish.id == id);
        Ok(Json(wish.ok_or(Not::Found)?))
    }

    /// Does something with a wish that is there and concerns the caller, as the board of its tile's owner is now.
    async fn with_wish<T: Send + 'static>(
        self: &Arc<Self>,
        caller: &Caller,
        id: &str,
        work: impl FnOnce(&Everyone<'_>, &Kept, &mut Tells) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let (wish, id) = (self.wish(caller, id).await?, id.to_owned());
        let done = self.write(caller, &wish.owner, move |everyone, _, tells| {
            let wish = Kept::one(everyone, &id)?.ok_or(Not::Found)?;
            work(everyone, &wish, tells)
        });
        done.await
    }

    /// A wish of the caller's, or for a tile of theirs.
    async fn wish(&self, caller: &Caller, id: &str) -> Answer<Kept> {
        let (id, me) = (id.to_owned(), Arc::clone(&caller.account));
        let wish = self.kit.look_at_all(move |everyone| Kept::one(everyone, &id)).await?;
        Ok(wish.filter(|wish| *wish.owner == *me || *wish.person == *me).ok_or(Not::Found)?)
    }

    /// A wish for a tile of the caller's.
    async fn wish_for(&self, caller: &Caller, id: &str) -> Answer<(TileName, Kept)> {
        let wish = self.wish(caller, id).await?;
        let tile = TileName::try_from(&*wish.tile).ok().filter(|_| *wish.owner == *caller.account);
        Ok((tile.ok_or(Not::Found)?, wish))
    }

    /// Whether the account's builder has something to do.
    async fn is_building(&self, account: &str) -> Answer<bool> {
        let chat = self.chat.clone();
        self.kit.look(account, move |own| Ok(chat.underway(own)?.iter().any(|run| run.conversation == Conversation::Builder))).await
    }

    async fn is_done_building(&self, caller: &Caller) -> Answer<()> {
        if self.is_building(&caller.account).await? { Err(Not::Building.into()) } else { Ok(()) }
    }

    /// All wishes for this tile that the builder has are so far now. Done in the step in which the tile is.
    fn settles_taken(self: &Arc<Self>, everyone: &Everyone<'_>, owner: &str, tile: &str, far: Far) -> Answer<()> {
        let mut tells = Tells::default();
        // The bell says that there is something to look at also where nobody wished for it.
        tells.again(Again::Notices, [owner]);
        for wish in Kept::taken(everyone, owner, tile)? {
            wish.becomes(everyone, far, &mut tells)?;
        }
        tells.once_kept(everyone, self, owner)
    }

    async fn has_built(self: &Arc<Self>, account: &Arc<str>) -> Answer<()> {
        if self.boards.withheld(account).await?.is_empty() {
            return Ok(());
        }
        let (this, account) = (Arc::clone(self), Arc::clone(account));
        let told = self.kit.change_all(move |everyone| {
            let mut tells = Tells::default();
            tells.again(Again::Wishes, [&*account]);
            tells.again(Again::Notices, [&*account]);
            tells.once_kept(everyone, &this, &account)
        });
        told.await
    }

    /// Wishes go some time after they were settled, and those that nobody cared for later.
    async fn sweep(self: &Arc<Self>) -> Answer<()> {
        let this = Arc::clone(self);
        let swept = self.kit.change_all(move |everyone| {
            let (now, mut tells) = (everyone.now(), Tells::default());
            let (settled, open) = (Text(now.days_before(KEPT_DAYS)), Text(now.days_before(OPEN_DAYS)));
            for wish in Kept::all(everyone, "(state IN ('in', 'declined') AND state_at <= ?) OR (state = 'open' AND state_at <= ?)", params![settled, open])? {
                wish.goes(everyone, &mut tells)?;
            }
            tells.once_kept(everyone, &this, "")
        });
        swept.await
    }

    /// An account is about to be deleted, with its wishes and those for its tiles. The others hear of it.
    async fn leaves_wishes(self: &Arc<Self>, account: &str) -> Answer<()> {
        let (this, account) = (Arc::clone(self), account.to_owned());
        let left = self.kit.change_all(move |everyone| {
            let mut tells = Tells::default();
            for wish in Kept::all(everyone, "owner_id = ?1 OR person_id = ?1", [&account])? {
                wish.goes(everyone, &mut tells)?;
            }
            tells.once_kept(everyone, &this, &account)
        });
        left.await
    }

    /// For the list behind a person's bell: the wishes for their tiles that wait for them, new versions that only they have,
    /// and what became of their own.
    pub(crate) async fn wish_notices(self: &Arc<Self>, person: &Arc<str>, language: Language, also_new: bool) -> Answer<Vec<Entry>> {
        let mut notices = Vec::new();
        for wish in self.wishes(person, "state = 'open' AND owner_id = ?1").await? {
            notices.push(Notice::waiting(format!("wish:{}", wish.id), &Facts::Wish { wish: &wish, tile: wish.tile() }).at(wish.at));
        }
        let built = self.boards.withheld(person).await?;
        if !built.is_empty() && !self.is_building(person).await? {
            let board = self.boards.board(person, tilee_boards::View::Draft).await?;
            for (name, revision) in &built {
                let title = board.tiles.get(name).map(|tile| tile.manifest.title_in(language));
                notices.push(Notice::waiting(format!("built:{name}:{revision}"), &Facts::Built { tile: NoticeTile { widget: name, title } }));
            }
        }
        if also_new {
            let since = Notice::new_since(self.kit.clock.now());
            for wish in self.wishes(person, "state = 'in' AND person_id = ?1").await?.into_iter().filter(|wish| wish.since >= since) {
                notices.push(Notice::news(format!("wish-in:{}", wish.id), &Facts::WishIn { wish: &wish, tile: wish.tile() }).at(wish.since));
            }
        }
        Ok(notices)
    }
}

impl Wish {
    fn tile(&self) -> NoticeTile<'_> {
        NoticeTile { widget: &self.address, title: Some(&self.title) }
    }
}

/// A wish as `me` sees it; `None` where whoever has it, or whose tile it is, cannot be named.
fn wish_to(everyone: &Everyone<'_>, board: &Arc<Board>, me: &str, language: Language, wish: Kept) -> Answer<Option<Wish>> {
    let Kept { id, owner, tile, person, text, at, far, since } = wish;
    let mine = person == me;
    let (Ok(name), Some(with)) = (TileName::try_from(&*tile), everyone.account(if mine { &owner } else { &person })?) else { return Ok(None) };
    let about = About { everyone, owner: &owner, board, tile: &name };
    if mine && !about.has(me)? {
        return Ok(None);
    }
    let title = about.title(language).to_owned();
    Ok(Some(Wish { id, address: address(me, &owner, &handle_of(everyone, &owner)?, &tile), title, with: Arc::new(with.into()), mine, text, state: far, at, since }))
}

// --- the requests

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new()
        .at("/api/wishes", Who::PERSON, get(all).post(wish).with_state(this()))
        .at("/api/wishes/{wish}", Who::PERSON, put(settle).delete(remove).with_state(this()))
        .at("/api/wishes/{wish}/take", Who::PERSON, typed::post(take).with_state(this()))
        .at("/api/wishes/{wish}/stop", Who::PERSON, typed::post(stop).with_state(this()))
        .at("/api/wishes/tiles/{tile}/give", Who::PERSON, typed::post(give).with_state(this()))
        .at("/api/wishes/tiles/{tile}/back", Who::PERSON, typed::post(back).with_state(this()))
}

/// The wishes for a person's tiles, and those that they have for others'.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileWishes")]
struct All {
    wishes: Vec<Wish>,
}

async fn all(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<All>> {
    Ok(Json(All { wishes: this.wishes(&caller.account, "1").await? }))
}

/// What somebody wishes for in a tile.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "WishRequest")]
struct Wishes {
    /// By their handle.
    owner: String,
    widget: String,
    text: String,
}

async fn wish(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Wishes>) -> Answer<(StatusCode, Json<Wish>)> {
    let Wishes { owner, widget, text } = sent.refused_as(WRONG).json(BODY).await?;
    let tile = TileName::try_from(widget).map_err(|_| Not::Found)?;
    too_fast(&this, &caller.account)?;
    let text = asks::line(&text, TEXT).ok_or(Not::Text)?;
    // It reaches the owner's devices, where an address in it would be a link that somebody else chose.
    if links_in(&text) {
        return Err(Not::Link.into());
    }
    let owner = this.account_called(&owner).await?.ok_or(Not::Found)?;
    let (person, of) = (caller.account.to_string(), owner.clone());
    let wished = this.write(&caller, &of, move |everyone, board, tells| {
        if !(About { everyone, owner: &owner, board, tile: &tile }).has(&person)? {
            return Err(Not::Found.into());
        }
        if person == owner {
            return Err(Not::Own.into());
        }
        if asks::is_stopped(everyone, &owner, &person, &owner, &tile)? {
            return Err(Not::Stopped.into());
        }
        let open = Kept::all(everyone, "owner_id = ? AND widget = ? AND state = 'open'", [&owner, &*tile])?;
        if open.len() >= OPEN_IN_ALL || open.iter().filter(|wish| wish.person == person).count() >= OPEN {
            return Err(Not::TooManyOpen.into());
        }
        // Also one that was taken back has reached the owner.
        let now = everyone.now();
        if asks::sent_since(everyone, &person, Some(&owner), now.days_before(1))? >= A_DAY_TO_ONE {
            return Err(Not::TooManyADay.into());
        }
        let wish = Kept { id: format!("wi_{}", secrets::random::<12>()), owner, tile: tile.to_string(), person, text, at: now, far: Far::Open, since: now };
        asks::note_sent(everyone, &wish.id, &wish.person, std::slice::from_ref(&wish.owner))?;
        let mut insert = everyone.db().prepare_cached("INSERT INTO wishes (id, owner_id, widget, person_id, text, at, state, state_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")?;
        insert.execute(params![wish.id, wish.owner, wish.tile, wish.person, wish.text, Text(now), wish.far, Text(now)])?;
        wish.tell(tells);
        Ok(wish.id)
    });
    let wished = wished.await?;
    Ok((StatusCode::CREATED, this.wish_told(&caller, &wished).await?))
}

/// Whoever has a wish takes it back, but not from the builder.
async fn remove(State(this): State<Arc<Sharing>>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Done>> {
    let me = Arc::clone(&caller.account);
    let removed = this.with_wish(&caller, &id, move |everyone, wish, tells| match wish.far {
        _ if *wish.person != *me => Err(Not::Found.into()),
        Far::Taken => Err(Not::Taken.into()),
        _ => wish.goes(everyone, tells),
    });
    removed.await?;
    Ok(Json(Done::IT_IS))
}

/// The tile's owner says how far a wish is.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "SettlesWish")]
struct Settles {
    state: Settled,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Settled {
    /// It waits again.
    Open,
    /// The tile has it, by whatever way.
    In,
    Declined,
}

async fn settle(State(this): State<Arc<Sharing>>, caller: Caller, Path(id): Path<String>, sent: Body<Settles>) -> Answer<Json<Wish>> {
    let Settles { state } = sent.refused_as(WRONG).json(BODY).await?;
    let (tile, _) = this.wish_for(&caller, &id).await?;
    let settled = this.with_wish(&caller, &id, move |everyone, wish, tells| {
        let far = match (state, wish.far) {
            (_, Far::In) => return Err(Not::In.into()),
            // Others would look for it in vain.
            (Settled::In, Far::Taken) => return Err(Not::Taken.into()),
            (Settled::In, _) => Far::In,
            (Settled::Open, _) => Far::Open,
            (Settled::Declined, _) => Far::Declined,
        };
        wish.becomes(everyone, far, tells)?;
        Ok(wish.far == Far::Taken && Kept::taken(everyone, &wish.owner, &wish.tile)?.is_empty())
    });
    // Where the builder made nothing of it, everybody has what changes in the tile at once again.
    if settled.await? && !this.is_building(&caller.account).await? {
        this.boards.ends_if_same(&caller, &tile).await?;
    }
    this.wish_told(&caller, &id).await
}

/// The owner hands a wish to their builder: what changes in the tile from now on is theirs alone. The page sends it there.
async fn take(State(this): State<Arc<Sharing>>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Wish>> {
    let (tile, _) = this.wish_for(&caller, &id).await?;
    let (of, wish) = (Arc::clone(&this), id.clone());
    let taken = this.boards.withhold(&caller, &tile, move |everyone| {
        let wish = Kept::one(everyone, &wish)?.ok_or(Not::Found)?;
        if wish.far == Far::In {
            return Err(Not::In.into());
        }
        let mut tells = Tells::default();
        wish.becomes(everyone, Far::Taken, &mut tells)?;
        tells.once_kept(everyone, &of, &wish.owner)
    });
    taken.await?;
    this.wish_told(&caller, &id).await
}

/// The owner wants no more wishes and no more questions from whoever has this wish. Theirs go, but for what the builder has.
async fn stop(State(this): State<Arc<Sharing>>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Done>> {
    this.wish_for(&caller, &id).await?;
    let stopped = this.with_wish(&caller, &id, |everyone, wish, tells| {
        asks::stop(everyone, &format!("no_{}", secrets::random::<12>()), &wish.owner, &Stop::Asker(wish.person.clone()))?;
        tells.again(Again::Asks, [&wish.owner]);
        for wish in Kept::all(everyone, "owner_id = ? AND person_id = ? AND state = 'open'", [&wish.owner, &wish.person])? {
            wish.goes(everyone, tells)?;
        }
        Ok(())
    });
    stopped.await?;
    Ok(Json(Done::IT_IS))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "GivesTile")]
struct Gives {
    /// Of the version that the owner has looked at.
    revision: String,
}

/// Everybody gets the version of the tile that only its owner had, and with it what the builder made of their wishes.
async fn give(State(this): State<Arc<Sharing>>, caller: Caller, Path(tile): Path<String>, sent: Body<Gives>) -> Answer<Json<Done>> {
    let Gives { revision } = sent.refused_as(WRONG).json(BODY).await?;
    let tile = TileName::try_from(tile).map_err(|_| Not::Found)?;
    this.is_done_building(&caller).await?;
    let (of, owner, name) = (Arc::clone(&this), Arc::clone(&caller.account), tile.clone());
    this.boards.give_out(&caller, &tile, &revision, move |everyone| of.settles_taken(everyone, &owner, &name, Far::In)).await?;
    Ok(Json(Done::IT_IS))
}

/// The change that was asked for; the pages hear how it went under this id.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileGoesBack")]
struct GoesBack {
    /// `null` where there was nothing to take back.
    trigger: Option<String>,
}

/// The tile becomes again what the others have, and the wishes that the builder had wait again.
async fn back(State(this): State<Arc<Sharing>>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<GoesBack>> {
    let tile = TileName::try_from(tile).map_err(|_| Not::Found)?;
    this.is_done_building(&caller).await?;
    let (of, owner, name) = (Arc::clone(&this), Arc::clone(&caller.account), tile.clone());
    let trigger = this.boards.goes_back(&caller, &tile, move |everyone| of.settles_taken(everyone, &owner, &name, Far::Open)).await?;
    Ok(Json(GoesBack { trigger }))
}
