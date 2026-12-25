//! An account's archive, with two areas that are made up here.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_kit::archive::{About, Archive, Archived, How, Item, Says, Secret, With};
use tilee_kit::settings::Env;
use tilee_kit::{Account, Answer, Clock, Everyone, Kit, Log, Own, Record, Refusal, Time, Tuning};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Wish {
    id: String,
    text: String,
}

impl Record for Wish {
    const KIND: &'static str = "wish";

    fn id(&self) -> &str {
        &self.id
    }
}

#[derive(Debug, Default, Deserialize, Serialize)]
struct Wishes {
    wishes: Vec<Wish>,
}

impl Archived for Wishes {
    const FIELDS: &'static [&'static str] = &["wishes"];

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        self.wishes = own.all()?;
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        if self.wishes.iter().any(|wish| wish.text.is_empty()) { Err("wishes: one is empty".into()) } else { Ok(()) }
    }

    fn about(&self, _: With, _: Time) -> About {
        About { counts: vec![("wishes", self.wishes.len().into())], is_content: !self.wishes.is_empty(), ..About::default() }
    }

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        let gone = own.all::<Wish>()?;
        for wish in &gone {
            own.delete::<Wish>(&wish.id)?;
        }
        how.then(move |everyone| {
            let mut note = everyone.db().prepare("INSERT INTO gone (wish) VALUES (?)")?;
            gone.iter().try_for_each(|wish| Ok(note.execute([&wish.text]).map(drop)?))
        });
        for wish in &self.wishes {
            own.put(&Wish { id: how.new_id(&wish.id), text: wish.text.clone() })?;
        }
        how.tell("came", self.wishes.len());
        Ok(())
    }
}

/// What the account is called, and which of its wishes is the first.
#[derive(Debug, Default, Deserialize, Serialize)]
struct Card {
    card: Option<String>,
    first: Option<String>,
}

impl Archived for Card {
    const FIELDS: &'static [&'static str] = &["card", "first"];

    fn take_between(&mut self, everyone: &Everyone<'_>, account: &str, with: With) -> Answer<()> {
        self.card = everyone.handle(account)?.filter(|_| with.tokens);
        Ok(())
    }

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        self.first = own.all::<Wish>()?.first().map(|wish| wish.id.clone());
        Ok(())
    }

    fn says(&self, _: &Everyone<'_>, how: &How) -> Answer<Says> {
        let left_out = if how.is_restore { vec![] } else { vec![Item { tile: None, text: "the card is left out".into() }] };
        Ok(Says { left_out, ..Says::default() })
    }

    fn put_own(&self, _: &Own<'_>, how: &How) -> Answer<()> {
        let Some(first) = &self.first else { return Err(Refusal::conflict("no_first", "it has no first wish")) };
        how.tell("first", how.new_id(first));
        how.removes("photos/old");
        Ok(())
    }
}

struct World {
    kit: Arc<Kit>,
    folder: tempfile::TempDir,
}

impl World {
    async fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path().to_str().unwrap().to_owned();
        let env: Env = [("MODE", "server"), ("DATA_DIR", data.as_str())].into_iter().collect();
        let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
        kit.change_all(|everyone| Ok(everyone.db().execute_batch("CREATE TABLE gone (wish TEXT UNIQUE)")?)).await.unwrap();
        Self { kit, folder }
    }

    async fn wishes(&self, account: &str) -> Vec<Wish> {
        self.kit.look(account, |own| Ok(own.all()?)).await.unwrap()
    }
}

fn archive() -> Archive {
    Archive::new().with::<Wishes>().and(Archive::new().with::<Card>())
}

fn fields(value: Value) -> Map<String, Value> {
    serde_json::from_value(value).unwrap()
}

const TWO: fn() -> Value = || json!({ "wishes": [{ "id": "a", "text": "a boat" }, { "id": "b", "text": "rain" }], "card": null, "first": "a" });

#[tokio::test]
async fn what_one_account_has_is_put_into_another() {
    let world = World::new().await;
    let read = archive().read(fields(TWO())).unwrap();
    let how = |account: &str| How::new(&world.kit, account.into(), true, With::default(), None);
    let told = read.clone().put(&world.kit, how("1")).await.unwrap();
    let wishes = world.wishes("1").await;
    assert_eq!(wishes.iter().map(|wish| wish.text.as_str()).collect::<Vec<_>>().len(), 2);
    // Every id is another one, and the same wherever the archive has the old one.
    assert!(wishes.iter().all(|wish| wish.id.len() == 16));
    assert_eq!(told[0], ("came", 2.into()));
    assert!(wishes.iter().any(|wish| told[1] == ("first", wish.id.as_str().into()) && wish.text == "a boat"), "{told:?} {wishes:?}");

    let taken = archive().take(&world.kit, "1", With { tokens: true, logins: false }).await.unwrap();
    let about = taken.about(With::default(), Time(0));
    assert!(about.is_content && about.counts == [("wishes", 2.into())]);
    let written = taken.write().unwrap();
    assert_eq!(written.keys().collect::<Vec<_>>(), ["wishes", "card", "first"]);
    archive().read(written).unwrap().put(&world.kit, how("2")).await.unwrap();
    assert_eq!(world.wishes("2").await.len(), 2);
}

#[tokio::test]
async fn what_was_replaced_is_known_between_the_accounts() {
    let world = World::new().await;
    let read = archive().read(fields(TWO())).unwrap();
    let put = || read.clone().put(&world.kit, How::new(&world.kit, "1".into(), true, With::default(), None));
    let gone =
        || world.kit.look_at_all(|everyone| Ok(everyone.db().query_one("SELECT group_concat(wish, ', ' ORDER BY wish) FROM gone", [], |row| row.get::<_, Option<String>>(0))?));
    put().await.unwrap();
    assert_eq!(gone().await.unwrap(), None);
    put().await.unwrap();
    assert_eq!(gone().await.unwrap().as_deref(), Some("a boat, rain"));
    // It belongs to the change, which is refused with it.
    assert_eq!(put().await.unwrap_err().code(), "internal_error");
}

#[tokio::test]
async fn a_file_that_goes_is_there_until_all_is_kept() {
    let world = World::new().await;
    let photo = world.folder.path().join("users/1/photos/old");
    std::fs::create_dir_all(photo.parent().unwrap()).unwrap();
    std::fs::write(&photo, "a boat").unwrap();
    let how = || How::new(&world.kit, "1".into(), true, With::default(), None);
    let without_first = archive().read(fields(json!({ "wishes": [], "card": null, "first": null }))).unwrap();
    assert_eq!(without_first.put(&world.kit, how()).await.unwrap_err().code(), "no_first");
    assert!(photo.exists());
    archive().read(fields(TWO())).unwrap().put(&world.kit, how()).await.unwrap();
    assert!(!photo.exists());
}

#[tokio::test]
async fn it_is_put_in_whole_or_not_at_all() {
    let world = World::new().await;
    let read = archive().read(fields(json!({ "wishes": [{ "id": "a", "text": "a boat" }], "card": null, "first": null }))).unwrap();
    let how = How::new(&world.kit, "1".into(), false, With::default(), None);
    let judged = read.clone();
    let (says, how) = world.kit.look_at_all(move |everyone| Ok((judged.says(everyone, &how)?, how))).await.unwrap();
    assert_eq!(says.left_out[0].text, "the card is left out");
    assert_eq!(read.put(&world.kit, how).await.unwrap_err().code(), "no_first");
    assert_eq!(world.wishes("1").await, []);
}

#[test]
fn a_file_that_no_export_wrote_is_refused() {
    let why = |change: fn(&mut Value)| {
        let mut file = TWO();
        change(&mut file);
        archive().read(fields(file)).err().unwrap()
    };
    assert_eq!(why(|file| _ = file.as_object_mut().unwrap().remove("card")), "it has no \"card\"");
    assert_eq!(why(|file| file["more"] = 1.into()), "it has \"more\", which no export writes");
    assert_eq!(why(|file| file["wishes"][0]["text"] = "".into()), "wishes: one is empty");
    let unknown = why(|file| file["wishes"][0]["by"] = "me".into());
    assert!(unknown.starts_with("wishes.0.by: unknown field `by`"), "{unknown}");
}

/// Something that others get to by its secret.
#[derive(Debug, Default, Deserialize, Serialize)]
struct Doors {
    doors: Vec<Secret>,
}

impl Archived for Doors {
    const FIELDS: &'static [&'static str] = &["doors"];

    fn secrets(&self) -> Vec<&Secret> {
        self.doors.iter().collect()
    }
}

const ONE: &str = "abcdefghijklmnopqrstuvwxyz-_ABCDEFGHIJKLMNO";
const BOTH: [With; 2] = [With { tokens: true, logins: false }, With { tokens: false, logins: false }];

#[test]
fn a_secret_is_only_where_the_archive_says_it_has_them() {
    let fits = |doors: Value| {
        let read = Archive::new().with::<Doors>().read(fields(json!({ "doors": doors }))).map_err(|why| why.contains("not a token"));
        read.map(|read| BOTH.map(|with| read.fits(with).map_err(|why| why.rsplit(' ').next().unwrap())))
    };
    assert_eq!(fits(json!([])), Ok([Ok(()), Ok(())]));
    assert_eq!(fits(json!([ONE, ONE])), Ok([Ok(()), Err("some")]));
    assert_eq!(fits(json!([null])), Ok([Err("missing"), Ok(())]));
    assert_eq!(fits(json!([ONE, null])), Ok([Err("missing"), Err("some")]));
    for wrong in [&ONE[1..], &ONE.replace('-', "+"), ""] {
        assert_eq!(fits(json!([wrong])), Err(true), "{wrong}");
    }
    assert_eq!(BOTH.map(|with| json!(Secret::of(ONE.into(), with))), [json!(ONE), Value::Null]);
}

#[tokio::test]
async fn a_secret_that_is_not_believed_or_leads_elsewhere_is_made_anew() {
    let world = World::new().await;
    let secret = Secret::of(ONE.into(), BOTH[0]);
    let from_now_on = |with, leads: bool| secret.from_now_on(&How::new(&world.kit, "1".into(), true, with, None), |_| Ok(leads)).unwrap();
    assert_eq!(from_now_on(BOTH[0], false), ONE);
    for other in [from_now_on(BOTH[0], true), from_now_on(BOTH[1], false)] {
        assert!(other != ONE && other.len() == ONE.len(), "{other}");
    }
}
