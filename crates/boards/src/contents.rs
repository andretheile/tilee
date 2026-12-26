//! What a tile holds, and the one way in which that changes.

use std::fmt;
use std::sync::Arc;

use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::ser::SerializeStruct as _;
use serde::{Serialize, Serializer};
use serde_json::Value;
use serde_json::value::RawValue;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, By, Caller, Everyone, Own, Refusal, RunKind, Sent, Time};
use tilee_rules::item_change::NotMade;
use tilee_rules::json;
use tilee_rules::manifest::Reach;
use tilee_storage::sharing::{Told, Writer as Named};
use tilee_storage::tiles::{Contents, Kind, NewContents, RunChanges, Written as Stored};
use tilee_storage::{Access, State, Visitor};

use crate::board::Board;
use crate::{Boards, TileId, View};

/// What a tile is to hold: any JSON, of at most 1 MB, as `JSON.stringify` writes it. That is how it is kept and told, and it
/// may be nested deeper than a [`Value`].
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(transparent)]
#[schemars(inline)]
pub struct Data(#[schemars(with = "Value")] Box<RawValue>);

impl Data {
    pub const MOST: usize = 1024 * 1024;

    pub fn of(value: &Value) -> Answer<Self> {
        Self::fits(json::stringify(value))
    }

    /// The same for JSON as somebody wrote it.
    pub fn parse(text: &str) -> Answer<Self> {
        Self::fits(json::normal(text).map_err(not_json)?)
    }

    /// What a request sends, whoever sends it.
    pub async fn read(sent: Sent) -> Answer<Self> {
        Self::parse(&Self::text(sent, 0).await?)
    }

    fn fits(json: String) -> Answer<Self> {
        if json.len() > Self::MOST { Err(too_large()) } else { Self::kept(json) }
    }

    /// What was kept of one.
    pub(crate) fn kept(json: String) -> Answer<Self> {
        Ok(Self(RawValue::from_string(json)?))
    }

    /// What was sent, with room for so many bytes beside what a tile holds.
    async fn text(sent: Sent, beside: usize) -> Answer<String> {
        let bytes = sent.bytes(Self::MOST + beside).await.map_err(|refusal| if refusal.status() == StatusCode::PAYLOAD_TOO_LARGE { too_large() } else { refusal })?;
        Ok(String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').to_owned())
    }

    /// Something sent as JSON in which there is what a tile is to hold.
    pub(crate) async fn around(sent: Sent, beside: usize) -> Answer<Value> {
        json::parse(&Self::text(sent, beside).await?).map_err(not_json)
    }

    pub(crate) fn json(&self) -> &str {
        self.0.get()
    }
}

fn not_json(error: serde_json::Error) -> Refusal {
    Refusal::invalid("invalid_json", format!("the body must be JSON: {error}"))
}

fn too_large() -> Refusal {
    Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", "data must be at most 1 MB of JSON")
}

/// What there has to be for a write to replace it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Base {
    /// Whatever is there.
    Any,
    Nothing,
    /// The contents that were stored then: no two of a tile have the same time.
    From(Time),
}

/// Who changes what a tile holds. Whether they may is asked in the step that writes: what they sent may have taken its
/// time, and a share, a session or an address may have ended meanwhile.
#[derive(Clone)]
pub struct Writer {
    who: Who,
    looked: bool,
}

type May = Arc<dyn Fn(&Everyone<'_>) -> Answer<()> + Send + Sync>;

#[derive(Clone)]
enum Who {
    Caller(Caller),
    Person { id: Arc<str>, run: Option<Arc<str>> },
    Push(May),
}

impl Writer {
    /// Whoever asks: for a tile of their account, or for one of somebody else's that is shared with them to change.
    #[must_use]
    pub fn of(caller: &Caller) -> Self {
        Self { who: Who::Caller(caller.clone()), looked: false }
    }

    /// A person who pressed something that is not on the board, such as a button in Telegram. They may do what they may
    /// on the board.
    #[must_use]
    pub fn person(id: impl Into<Arc<str>>) -> Self {
        Self { who: Who::Person { id: id.into(), run: None }, looked: false }
    }

    /// The same for something agreed on earlier, by its id: a change of its own, which can be undone by that id as a
    /// run's can.
    #[must_use]
    pub fn person_for(id: impl Into<Arc<str>>, agreed: impl Into<Arc<str>>) -> Self {
        Self { who: Who::Person { id: id.into(), run: Some(agreed.into()) }, looked: false }
    }

    /// Whoever has the address of a tile to which its data is sent. `may` says whether the address is still that.
    #[must_use]
    pub fn push(may: impl Fn(&Everyone<'_>) -> Answer<()> + Send + Sync + 'static) -> Self {
        Self { who: Who::Push(Arc::new(may)), looked: false }
    }

    /// They have the tile before them, and so have seen what is in it.
    #[must_use]
    pub fn looking(self) -> Self {
        Self { looked: true, ..self }
    }

    /// Who writes, when the tile is not theirs.
    pub(crate) fn somebody_else(&self, tile: &TileId) -> Option<Arc<str>> {
        self.account().filter(|account| **account != tile.owner).cloned()
    }

    /// Whose own tiles they may change without being asked twice.
    fn account(&self) -> Option<&Arc<str>> {
        match &self.who {
            Who::Caller(caller) => Some(&caller.account),
            Who::Person { id, .. } => Some(id),
            Who::Push(_) => None,
        }
    }

    fn kind(&self) -> Kind {
        match &self.who {
            Who::Person { .. } => Kind::Person,
            Who::Push(_) => Kind::Push,
            Who::Caller(caller) => match &caller.by {
                // A person cannot be told from an agent there.
                By::Local => Kind::Unknown,
                By::Session { .. } => Kind::Person,
                By::Workspace { .. } | By::Connector { .. } => Kind::Script,
                By::App { .. } => Kind::App,
                By::Run(run) => match run.kind {
                    RunKind::Builder => Kind::Builder,
                    RunKind::Assistant => Kind::Assistant,
                    RunKind::Routine(_) => Kind::Routine,
                },
            },
        }
    }

    fn run(&self) -> Option<&Arc<str>> {
        match &self.who {
            Who::Person { run, .. } => run.as_ref(),
            Who::Caller(Caller { by: By::Run(run), .. }) => Some(&run.id),
            Who::Caller(_) | Who::Push(_) => None,
        }
    }
}

/// A tile holds something else now. Boards tells the owner's own pages; whoever else has the tile before them is told by
/// `sharing`.
#[derive(Clone, Debug)]
pub struct Written {
    pub tile: TileId,
    pub data: Data,
    pub updated_at: Time,
    pub kind: Kind,
    /// The person whose change it is: they made it, or for somebody else's tile what acts for them did. In their own
    /// tiles a script, an agent and an app are nobody.
    pub person: Option<Arc<str>>,
    /// Who is kept and told as the writer: nobody for a person whom the tile may not name.
    pub writer: Named,
    /// Whoever wrote it had the tile before them.
    pub looked: bool,
    /// The run that wrote it.
    pub run: Option<WritingRun>,
    /// The earlier contents that hold what was there before, if they are kept.
    pub replaced: Option<i64>,
}

#[derive(Clone, Debug)]
pub struct WritingRun {
    pub account: Arc<str>,
    pub id: Arc<str>,
    /// What it changed in the tile so far, where something of that is kept.
    pub changes: Option<RunChanges>,
}

/// What a tile holds, for somebody who may see it: `{ "data", "updatedAt", "by" }`, each null while there is nothing.
#[derive(Debug, Default, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileHolds")]
pub struct Held {
    #[schemars(with = "Value")]
    pub data: Option<Box<RawValue>>,
    pub updated_at: Option<Time>,
    pub by: Option<Told>,
}

impl Held {
    /// What is in it, for whoever looks for something there. Nothing is found in one that is nested too deep to be a value.
    #[must_use]
    pub fn value(&self) -> Option<Value> {
        json::parse(self.data.as_ref()?.get()).ok()
    }
}

/// Why a change of something in a tile was not made.
#[derive(Debug)]
pub enum NotChanged {
    /// What it is about is not there, or not as it has to be.
    Item(NotMade),
    /// They may not, or there is no room.
    Refused(Refusal),
}

impl From<Refusal> for NotChanged {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

impl fmt::Display for NotChanged {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Item(why) => why.fmt(f),
            Self::Refused(refusal) => refusal.fmt(f),
        }
    }
}

/// A request that reads or writes a tile of its own account, for what an area further down knows about it.
pub struct Attempt {
    pub caller: Caller,
    pub tile: TileId,
    pub writes: bool,
    /// What is published of the account's board, which is what runs outside of its workspace.
    pub published: Arc<Board>,
}

/// What is left to be asked of the account's own records, in the step that writes. For somebody who only reads it is not
/// asked.
pub type Rest = Option<Box<dyn FnOnce(&Own<'_>) -> Answer<()> + Send>>;

pub(crate) type Judge = Arc<dyn Fn(&Attempt, &Everyone<'_>) -> Answer<Rest> + Send + Sync>;

/// What is to be stored, as it is found out in the step that stores it.
pub(crate) struct New {
    pub data: Data,
    pub base: Base,
    /// It is a change of its own, never joined with the one before it.
    pub alone: bool,
    /// Earlier contents are put back: when they had been stored, and the form that they have.
    pub back: Option<(Time, Option<i64>)>,
}

impl New {
    fn of(data: Data, base: Base) -> Self {
        Self { data, base, alone: false, back: None }
    }
}

/// Why nothing was written, though they may.
pub(crate) enum Stays<N> {
    /// Something else is there than the write was made from.
    Changed(Option<Contents>),
    Not(N),
}

/// What was found out where everybody's rights are, for the step that writes.
pub(crate) struct Right {
    named: Named,
    person: Option<Arc<str>>,
    /// The owner's name, for somebody else who writes.
    owner: Option<String>,
    pub rest: Vec<Rest>,
}

const NOBODY: Named = Named { kept: None, told: None };

impl Boards {
    /// Reads what a request wants to write. What a workspace, a connector or an app writes is counted.
    pub async fn sent(&self, caller: &Caller, sent: Sent) -> Answer<Data> {
        self.count(caller)?;
        Data::read(sent).await
    }

    /// Counts a write of what is not a person at the board, and refuses one too many.
    pub fn count(&self, caller: &Caller) -> Answer<()> {
        if !matches!(caller.by, By::Workspace { .. } | By::Run(_) | By::Connector { .. } | By::App { .. }) {
            return Ok(());
        }
        let most = crate::WRITES_A_MINUTE;
        self.0
            .writes
            .take(Arc::clone(&caller.account), self.0.kit.clock.now())
            .map_err(|wait| Refusal::too_many(wait, format!("a workspace writes widget data at most {most} times a minute; try again in a moment")))
    }

    /// What a tile holds. `named`: whoever it is for may know who wrote it.
    pub async fn contents(&self, tile: &TileId, named: bool) -> Answer<Held> {
        self.held(tile, named, |_| Ok(())).await
    }

    /// The same for somebody who may see it as `may` finds.
    pub(crate) async fn held(&self, tile: &TileId, named: bool, may: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<Held> {
        let (kit, name) = (&self.0.kit, tile.name.clone());
        let contents = kit.look(&tile.owner, move |own| Ok(own.contents(&name)?)).await?;
        let tile = tile.clone();
        let look = kit.look_at_all(move |everyone| {
            may(everyone)?;
            let Some(contents) = contents else { return Ok(Held::default()) };
            let by = match contents.by.filter(|_| named) {
                Some(person) => everyone.writer(&tile.owner, &tile.name, &person)?.told,
                None => None,
            };
            Ok(Held { data: Some(RawValue::from_string(contents.json)?), updated_at: Some(contents.updated_at), by })
        });
        look.await
    }

    /// Writes what a tile holds: the one way for everybody. It is refused with 409 `changed`, and what is there beside it,
    /// when something else is there than `base`; and with 413 `storage_full` when the owner has no room for it.
    ///
    /// What was there before is kept, so that it can be put back. The owner's pages are told, and [`Written`] is news.
    pub async fn write(&self, writer: &Writer, tile: &TileId, base: Base, data: Data) -> Answer<Arc<Written>> {
        self.write_new(writer, tile, move |_, _| Ok(New::of(data, base))).await
    }

    /// The same for what is found out in the owner's records: `makes` is given the form of the contents that the tile reads
    /// now, where that is known.
    pub(crate) async fn write_new(&self, writer: &Writer, tile: &TileId, makes: impl FnOnce(&Own<'_>, Option<i64>) -> Answer<New> + Send + 'static) -> Answer<Arc<Written>> {
        let current = match self.store(writer, tile, move |own, form| Ok((makes(own, form)?, ()))).await? {
            Ok((written, ())) => return Ok(written),
            Err(Stays::Changed(current)) => current,
            Err(Stays::Not(refusal)) => return Err(refusal),
        };
        let named = !matches!(writer.who, Who::Push(_));
        let tile = tile.clone();
        let look = self.0.kit.look_at_all(move |everyone| {
            let by = match current.as_ref().and_then(|current| current.by.as_ref()).filter(|_| named) {
                Some(person) => everyone.writer(&tile.owner, &tile.name, person)?.told,
                None => None,
            };
            Ok((current, by))
        });
        let (current, by) = look.await?;
        let (data, updated_at) = current.map(|current| Ok::<_, Refusal>((RawValue::from_string(current.json)?, current.updated_at))).transpose()?.unzip();
        Err(Refusal::conflict("changed", "someone else changed the data meanwhile; apply your change to this data and try again")
            .beside("data", data)
            .beside("updatedAt", updated_at)
            .beside("by", by))
    }

    /// Changes something in what a tile holds at that moment, such as one thing of a list. Two who do so at once never
    /// undo each other's change. Answers when it was stored, and what `change` gives.
    pub async fn change_in<T: Send + 'static>(
        &self,
        writer: &Writer,
        tile: &TileId,
        change: impl FnOnce(&mut Value) -> Result<T, NotMade> + Send + 'static,
    ) -> Result<(Time, T), NotChanged> {
        let name = tile.name.clone();
        let stored = self.store(writer, tile, move |own, _| {
            let held = own.contents(&name).map_err(Refusal::from)?.ok_or(NotChanged::Item(NotMade::Gone))?;
            let mut value = held.value().ok_or(NotChanged::Item(NotMade::Gone))?;
            let given = change(&mut value).map_err(NotChanged::Item)?;
            Ok((New::of(Data::of(&value)?, Base::Any), given))
        });
        match stored.await? {
            Ok((written, given)) => Ok((written.updated_at, given)),
            Err(Stays::Not(why)) => Err(why),
            Err(Stays::Changed(_)) => Err(Refusal::impossible("a write that replaces anything found something else").into()),
        }
    }

    /// The write itself: `makes` gives what is to be stored, in the step that stores it.
    async fn store<T: Send + 'static, N: Send + 'static>(
        &self,
        writer: &Writer,
        tile: &TileId,
        makes: impl FnOnce(&Own<'_>, Option<i64>) -> Result<(New, T), N> + Send + 'static,
    ) -> Answer<Result<(Arc<Written>, T), Stays<N>>> {
        let (published, form) = self.before(writer, tile).await?;
        let may = {
            let (boards, writer, tile) = (self.clone(), writer.clone(), tile.clone());
            move |everyone: &Everyone<'_>| boards.right(everyone, &writer, &tile, published)
        };
        let (kit, writer, tile) = (Arc::clone(&self.0.kit), writer.clone(), tile.clone());
        let owner = Arc::clone(&tile.owner);
        let write = self.0.kit.change_if(&owner, may, move |own, right: Right| {
            right.rest.into_iter().flatten().try_for_each(|rest| rest(own))?;
            let (New { data, base, alone, back }, given) = match makes(own, form) {
                Ok(made) => made,
                Err(why) => return Ok(Err(Stays::Not(why))),
            };
            let new = NewContents {
                tile: tile.name.to_string(),
                kind: writer.kind(),
                person: right.person.as_deref().map(str::to_owned),
                by: right.named.kept.clone(),
                run: writer.run().map(|run| run.to_string()),
                data_version: back.map_or(form, |(_, form)| form),
                put_back: back.map(|(stored_at, _)| stored_at),
                alone,
                base: match base {
                    Base::Any => None,
                    Base::Nothing => Some(None),
                    Base::From(at) => Some(Some(at.to_string())),
                },
            };
            let (updated_at, replaced, changes) = match own.write_contents(&new, data.json())? {
                Stored::Done { updated_at, replaced, changed } => (updated_at, replaced, changed),
                Stored::Changed(current) => return Ok(Err(Stays::Changed(current))),
                Stored::Full { limit } => return Err(full(&writer, right.owner, limit)),
            };
            let run = writer.account().zip(writer.run()).map(|(account, id)| WritingRun { account: Arc::clone(account), id: Arc::clone(id), changes });
            let written = Arc::new(Written { kind: new.kind, tile, data, updated_at, person: right.person, writer: right.named, looked: writer.looked, run, replaced });
            let news = Arc::clone(&written);
            own.after(move || {
                kit.live.tell(&Topic::Account(Arc::clone(&news.tile.owner)), &Event::new("data", &ToPages(&news)).about(&news.tile.name));
                kit.tell(&*news);
            });
            Ok(Ok((written, given)))
        });
        write.await
    }

    /// What has to be known of the boards before the step that asks for the right and writes: what the owner published, and
    /// the form of the contents that the tile reads, as its page has it for the one who writes.
    pub(crate) async fn before(&self, writer: &Writer, tile: &TileId) -> Answer<(Arc<Board>, Option<i64>)> {
        let published = self.board(&tile.owner, View::Published).await?;
        let draft = if writer.somebody_else(tile).is_none() && writer.account().is_some() { Some(self.own_board_with(tile, &published).await?) } else { None };
        let form = [draft.as_ref(), Some(&published)].into_iter().flatten().find_map(|board| Some(board.tiles.get(&tile.name)?.manifest.data_version.into()));
        Ok((published, form))
    }

    /// The draft of an account in which the tile is, or what is wrong with writing it at all.
    async fn own_board_with(&self, tile: &TileId, published: &Board) -> Answer<Arc<Board>> {
        let draft = self.board(&tile.owner, View::Draft).await?;
        if !draft.has(&tile.name) && !published.has(&tile.name) {
            return Err(unknown_tile(&tile.name));
        }
        if draft.tiles.get(&tile.name).is_some_and(|tile| tile.manifest.kind.reach() == Reach::Owner) {
            let message = format!("\"{}\" shows what the assistant knows and has no data of its own; nothing is kept for it here", tile.name);
            return Err(Refusal::conflict("no_contents", message));
        }
        Ok(draft)
    }

    /// Whether they may write the tile now, and as whom.
    pub(crate) fn right(&self, everyone: &Everyone<'_>, writer: &Writer, tile: &TileId, published: Arc<Board>) -> Answer<Right> {
        let published = self.here(&tile.owner, View::Published).unwrap_or(published);
        let nobody = Right { named: NOBODY, person: None, owner: None, rest: Vec::new() };
        let (account, is_person) = match &writer.who {
            Who::Push(may) => {
                may(everyone)?;
                let shows = published.tiles.get(&tile.name).is_some_and(|tile| tile.manifest.kind.has_own_page());
                return if shows { Ok(nobody) } else { Err(not_shared()) };
            }
            Who::Caller(caller) => {
                caller.still(everyone)?;
                (&caller.account, matches!(caller.by, By::Session { .. }))
            }
            Who::Person { id, .. } => {
                if everyone.state(id)? != State::Served {
                    return Err(Refusal::unknown("not_signed_in", "this account is suspended or gone"));
                }
                (id, true)
            }
        };
        let as_whom = |everyone: &Everyone<'_>| Ok::<_, Refusal>((everyone.writer(&tile.owner, &tile.name, account)?, Some(Arc::clone(account))));
        if *account == tile.owner {
            let rest = match &writer.who {
                Who::Caller(caller) => {
                    let attempt = Attempt { caller: caller.clone(), tile: tile.clone(), writes: true, published };
                    self.judge(&attempt, everyone)?
                }
                _ => Vec::new(),
            };
            let (named, person) = if is_person { as_whom(everyone)? } else { (NOBODY, None) };
            return Ok(Right { named, person, rest, ..nobody });
        }
        let visitor = Visitor::User { id: account.to_string() };
        let seen = published.seen(everyone, &visitor, &tile.owner, &tile.name)?.ok_or_else(not_shared)?;
        let owner = everyone.account(&tile.owner)?.ok_or_else(not_shared)?.name;
        if seen.access != Access::Edit {
            return Err(Refusal::forbidden("read_only", format!("{owner} shares this widget with you to view, not to change")));
        }
        let (named, person) = as_whom(everyone)?;
        Ok(Right { named, person, owner: Some(owner), ..nobody })
    }

    /// What the areas further down have to say.
    pub(crate) fn judge(&self, attempt: &Attempt, everyone: &Everyone<'_>) -> Answer<Vec<Rest>> {
        self.asked_judges().iter().map(|judge| judge(attempt, everyone)).collect()
    }
}

pub(crate) fn unknown_tile(name: &str) -> Refusal {
    Refusal::missing("unknown_widget", format!("there is no widget \"{name}\" in the workspace (widgets/{name}/)"))
}

/// One answer for every reason: not shared, no such account or tile, not published.
pub(crate) fn not_shared() -> Refusal {
    Refusal::missing("not_found", "this widget is not shared with you")
}

fn full(writer: &Writer, owner: Option<String>, limit: i64) -> Refusal {
    let limit = megabytes(limit);
    let message = match (owner, &writer.who) {
        (Some(owner), _) => format!("{owner}'s widgets have reached the {limit} this server keeps for them, so this change was not saved; {owner} has to make room first"),
        (None, Who::Push(_)) => format!("the owner's widgets have reached the {limit} this server keeps for them; nothing was stored until they make room"),
        (None, _) => format!(
            "your widgets' data has reached the {limit} this server keeps for you, so this change was not saved. Remove widgets you no longer use (their data is deleted 7 days after \
             they leave the workspace), or keep less data in them; the administrator can raise the limit (DATA_LIMIT_MB)"
        ),
    };
    Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "storage_full", message)
}

/// How much a limit of bytes is, for people: "200 MB", "1.5 MB".
fn megabytes(bytes: i64) -> String {
    let mb = bytes as f64 / (1024.0 * 1024.0);
    if mb >= 10.0 || mb.fract() == 0.0 { format!("{mb:.0} MB") } else { format!("{mb:.1} MB") }
}

/// [`Written`] as the owner's pages hear it.
struct ToPages<'a>(&'a Written);

impl Serialize for ToPages<'_> {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        let mut event = to.serialize_struct("Data", 4)?;
        event.serialize_field("name", &self.0.tile.name)?;
        event.serialize_field("data", &self.0.data)?;
        event.serialize_field("updatedAt", &self.0.updated_at)?;
        event.serialize_field("by", &self.0.writer.told)?;
        event.end()
    }
}
