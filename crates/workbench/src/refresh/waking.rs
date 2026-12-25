//! When refreshes need a workspace though nobody looks at its board: those with `whileAsleep` when their time has come, and
//! those with a window for as long as that is open.
//!
//! This is asked every few seconds for all workspaces that sleep at times, and few boards have such tiles. So which tiles
//! those are is kept in memory: it is read once, and is another one with every draft that is stored. What becomes other
//! without a draft is looked up each time: when a script runs next, whether it ended its window, and the account's time zone.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use futures_util::{StreamExt as _, stream};
use tilee_boards::{Board, Stored, View};
use tilee_kit::{Answer, Deleted, Kit, Refusal, Time};
use tilee_rules::clock::Zone;
use tilee_rules::manifest::{Manifest, Window};
use tilee_rules::names::TileName;
use tilee_workspaces::{Need, When};
use tokio::sync::OnceCell;

use super::Refreshes;
use super::status::{self, Statuses};

/// A tile whose script needs the workspace while nobody looks.
#[derive(Clone, Debug, PartialEq)]
struct Waking {
    tile: TileName,
    while_asleep: bool,
    window: Option<Window>,
}

/// Those tiles by their accounts; `None` for a draft that was not read since the hub started.
type Known = HashMap<Arc<str>, Option<Arc<[Waking]>>>;

/// Those tiles of the draft of every account.
#[derive(Clone, Default)]
pub(super) struct Wakers {
    accounts: Arc<Mutex<Known>>,
    are_listed: Arc<OnceCell<()>>,
}

/// So many drafts are read at once.
const READS: usize = 8;

impl Wakers {
    pub fn new(kit: &Kit) -> Self {
        let wakers = Self::default();
        let (stores, deletes) = (wakers.clone(), wakers.clone());
        kit.on(move |stored: &Stored| {
            if stored.view == View::Draft {
                stores.all().insert(Arc::clone(&stored.account), Some(of(&stored.now)));
            }
        });
        kit.on(move |Deleted { account }: &Deleted| _ = deletes.all().remove(account));
        wakers
    }

    fn all(&self) -> MutexGuard<'_, Known> {
        self.accounts.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn of(draft: &Board) -> Arc<[Waking]> {
    draft.tiles.iter().filter_map(|(name, tile)| Waking::of(name, &tile.manifest)).collect()
}

impl Waking {
    /// `None` for a tile that does not need it, such as one that runs at a connector.
    fn of(tile: &TileName, manifest: &Manifest) -> Option<Self> {
        let refresh = manifest.refresh.as_ref().filter(|_| manifest.runs_at.is_none())?;
        (refresh.while_asleep || refresh.window.is_some()).then(|| Self { tile: tile.clone(), while_asleep: refresh.while_asleep, window: refresh.window })
    }
}

impl Refreshes {
    /// What the refreshes of all accounts need their workspaces for, or those of one.
    pub(super) async fn needs(&self, only: Option<Arc<str>>) -> Answer<Vec<Need>> {
        let mut needs = self.read_drafts(only.as_ref()).await?;
        let waking: Vec<_> = {
            let all = self.wakers.all();
            let is_asked = |account: &Arc<str>| only.as_ref().is_none_or(|only| only == account);
            let waking = all.iter().filter(|(account, _)| is_asked(account)).filter_map(|(account, tiles)| Some((Arc::clone(account), tiles.clone()?)));
            waking.filter(|(account, tiles)| !tiles.is_empty() && self.workspaces.may_sleep(account)).collect()
        };
        if waking.is_empty() {
            return Ok(needs);
        }
        let zones = self.kit.look_at_all(move |everyone| {
            waking.into_iter().map(|(account, tiles)| Ok((Zone::named(&everyone.timezone(&account)?).unwrap_or_else(Zone::utc), account, tiles))).collect::<Answer<Vec<_>>>()
        });
        for (zone, account, tiles) in zones.await? {
            match self.kit.look(&account, status::all).await {
                Ok(statuses) => needs.extend(when(&tiles, &statuses, &zone, self.kit.clock.now()).map(|(when, what)| Need { account: Arc::clone(&account), when, what })),
                Err(error) => needs.push(self.is_unknown(account, &error)),
            }
        }
        Ok(needs)
    }

    /// Reads the drafts that were not read yet, of workspaces that sleep at times. The answer is what counts as a need in the
    /// place of one that cannot be read now.
    async fn read_drafts(&self, only: Option<&Arc<str>>) -> Answer<Vec<Need>> {
        let listed = self.wakers.are_listed.get_or_try_init(|| async {
            let accounts = self.kit.look_at_all(|everyone| Ok(everyone.accounts()?)).await?;
            let mut all = self.wakers.all();
            for listed in accounts {
                all.entry(listed.account.id.into()).or_default();
            }
            Ok::<_, Refusal>(())
        });
        listed.await?;
        let unread: Vec<_> = {
            let all = self.wakers.all();
            let unread = all.iter().filter(|(account, tiles)| tiles.is_none() && only.is_none_or(|only| only == *account));
            unread.map(|(account, _)| Arc::clone(account)).filter(|account| self.workspaces.may_sleep(account)).collect()
        };
        let reads = stream::iter(unread).map(|account| async move {
            match self.boards.board(&account, View::Draft).await {
                Ok(draft) => {
                    // One that was stored meanwhile is newer, and an account that was deleted stays away.
                    if let Some(tiles @ None) = self.wakers.all().get_mut(&account) {
                        *tiles = Some(of(&draft));
                    }
                    None
                }
                Err(error) => Some(self.is_unknown(account, &error)),
            }
        });
        Ok(reads.buffer_unordered(READS).collect::<Vec<_>>().await.into_iter().flatten().collect())
    }

    /// A workspace of which this cannot be found out stays awake, or asleep, until it can.
    fn is_unknown(&self, account: Arc<str>, error: &Refusal) -> Need {
        self.kit.log.warn("refresh.needs-unknown", &[("account", &format_args!("@{account}")), ("error", error)]);
        Need { account, when: When::Now, what: "when its tiles are refreshed cannot be found out now".to_owned() }
    }
}

/// When these tiles need their workspace, and in words what for.
fn when(tiles: &[Waking], statuses: &Statuses, zone: &Zone, now: Time) -> impl Iterator<Item = (When, String)> {
    let status = |waking: &Waking| statuses.get(&waking.tile);
    // The runner says of each when it runs next. While it did not say it of any, that is as soon as the workspace may wake.
    let asleep = || tiles.iter().filter(|waking| waking.while_asleep);
    let refresh = asleep().next().map(|_| {
        let next = asleep().filter_map(|waking| status(waking)?.next_run).min().unwrap_or(now);
        (When::Refresh(next), format!("a tile is refreshed at {next}"))
    });
    let windows = tiles.iter().filter_map(move |waking| {
        let (window, tile) = (waking.window?, &waking.tile);
        let ended = status(waking).and_then(|status| status.window_ended);
        Some(match window.open(now.0, zone, ended.map(|ended| ended.0)) {
            Some(hours) => (When::Window(Time(hours.start)), format!("the refresh window of the tile {tile} is open until {}", Time(hours.end))),
            None => {
                let from = Time(window.next(now.0, zone));
                (When::Window(from), format!("the refresh window of the tile {tile} opens at {from}"))
            }
        })
    });
    refresh.into_iter().chain(windows)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use tilee_rules::problems::Problems;

    use super::super::status::Status;
    use super::*;

    fn time(text: &str) -> Time {
        format!("2026-12-{text}:00.000Z").parse().unwrap()
    }

    /// When tiles with these refreshes, whose scripts did so, need their workspace.
    fn needs(tiles: &[(&str, Value, Status)], zone: &str, now: &str) -> Vec<(When, String)> {
        let name = |name: &str| TileName::try_from(name).unwrap();
        let waking = tiles.iter().filter_map(|(tile, more, _)| {
            let mut manifest = json!({ "version": 1, "title": "Tile", "refresh": { "command": "./refresh.mjs", "every": "6h" } });
            manifest["refresh"].as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            Waking::of(&name(tile), &Manifest::of(&manifest, "widget.json", &mut Problems::default()).unwrap())
        });
        let statuses = tiles.iter().map(|(tile, _, status)| (name(tile), status.clone())).collect();
        when(&waking.collect::<Vec<_>>(), &statuses, &Zone::named(zone).unwrap(), time(now)).collect()
    }

    #[test]
    fn a_script_needs_it_when_the_first_of_them_runs_next() {
        let next = |at| Status { next_run: Some(time(at)), ..Status::default() };
        let asleep = || json!({ "whileAsleep": true });
        let needs = |tiles: &[_]| needs(tiles, "UTC", "14T08:00").into_iter().map(|(when, _)| when).collect::<Vec<_>>();
        assert_eq!(needs(&[("plain", json!({}), next("14T08:30"))]), []);
        assert_eq!(needs(&[("steps", asleep(), Status::default())]), [When::Refresh(time("14T08:00"))], "as soon as it may, while its runner said nothing");
        let tiles = [("plain", json!({}), next("14T08:30")), ("new", asleep(), Status::default()), ("steps", asleep(), next("14T11:00")), ("weight", asleep(), next("14T10:00"))];
        assert_eq!(needs(&tiles), [When::Refresh(time("14T10:00"))]);
    }

    #[test]
    fn a_window_is_by_the_clock_on_the_wall_until_its_script_ended_it() {
        let night = |now, zone, ended: Option<&str>| {
            let status = Status { window_ended: ended.map(time), ..Status::default() };
            needs(&[("night", json!({ "window": { "from": "05:00", "until": "10:00", "every": "5m" } }), status)], zone, now).remove(0)
        };
        let (berlin, helsinki) = ("Europe/Berlin", "Europe/Helsinki");
        assert_eq!(night("14T03:30", berlin, None), (When::Window(time("14T04:00")), "the refresh window of the tile night opens at 2026-12-14T04:00:00.000Z".to_owned()));
        assert_eq!(night("14T03:30", helsinki, None), (When::Window(time("14T03:00")), "the refresh window of the tile night is open until 2026-12-14T08:00:00.000Z".to_owned()));
        assert_eq!(night("14T04:30", berlin, Some("13T08:00")).0, When::Window(time("14T04:00")), "it ended that of yesterday");
        assert_eq!(night("14T04:30", berlin, Some("14T04:20")).0, When::Window(time("15T04:00")));
        assert_eq!(night("14T09:00", berlin, None).0, When::Window(time("15T04:00")));
    }
}
