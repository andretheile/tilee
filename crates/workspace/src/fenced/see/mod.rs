//! `board-see`: one look at a tile, as a person sees it on a phone and on a computer, for the builder that makes it.
//!
//! A browser without a window draws the tile and runs its script, which may be a stranger's. It runs as `browser`, who has
//! no network, no repository and no secret, and the kernel lets it open nothing but the system's programs and an empty
//! folder of its own. What the tile's page asks for, its own document first, is asked of the runner here, one line of
//! JSON on standard output and the answer in one on standard input. Nothing that the tile does while it is looked at
//! is kept.
//!
//! Chromium's own sandbox makes namespaces, which a container may not, so this user and that fence are in its place.

mod browser;

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, Read as _, Seek as _, SeekFrom, Write as _};
use std::os::fd::OwnedFd;
use std::path::Path;
use std::process::ExitCode;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use rustix::fs::{MemfdFlags, Mode, OFlags, memfd_create, open};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use self::browser::Browser;
use super::{Fenced, MIB, check_seconds, clear, millis_since, my_name, nothing, shown};
use crate::exec::end_user;
use crate::refusal::{About as _, Refusal, Result};
use crate::request::{read_line, say};
use crate::wire;

const USER: &str = "browser";
const RUN: &str = "/var/lib/board/browser-run";
/// Where Debian has it. A link of root's may lead to another one.
const BROWSER: &str = "/usr/lib/chromium/chromium-headless-shell";
/// The settings of the fonts, and what is known of them already.
const FONTS: [&str; 2] = ["/etc/fonts", "/var/cache/fontconfig"];
/// It has 67 with four pages.
const PROCESSES: u64 = 256;
/// A request, and a file that a page asks for: the largest library or picture, written in base64.
const REQUEST: u64 = 32 * MIB;
/// How many addresses the pages may ask for.
const LOADS: usize = 100;
const VIEWS: usize = 6;
/// A view as large as the largest window of a board.
const SIDE: u32 = 2000;
/// A picture that still changes after so many tries is taken as it is: something in it never stops.
const TRIES: usize = 12;
const BETWEEN: Duration = Duration::from_millis(100);

/// The page around the tile, and the one that joins the pictures.
const BOARD: &str = include_str!("board.html");
const SHEET: &str = include_str!("sheet.html");
const AT_REST: &str = include_str!("at_rest.js");

/// A tile to be shown.
#[derive(Debug, Serialize, Deserialize)]
pub struct Showing {
    /// The origin of the board, which the tile's document names.
    pub board: String,
    /// The address of the document, as a frame of the board has it, without the view.
    pub tile: String,
    /// The tile's name for people.
    pub title: String,
    /// What the board says to the tile when it is ready, one message after the other.
    pub says: Vec<Value>,
    pub colours: Colours,
    pub is_dark: bool,
    /// Of whoever looks, such as `de-DE`.
    pub locale: String,
    pub time_zone: String,
    pub views: Vec<View>,
    /// How long it may take, in seconds, with the browser's start and all that the tile loads.
    #[serde(rename = "timeout_s")]
    pub limit: u64,
}

/// The board's own, as CSS writes them.
#[derive(Debug, Serialize, Deserialize)]
pub struct Colours {
    pub page: String,
    /// Behind a tile.
    pub card: String,
    pub text: String,
    pub quiet: String,
}

/// A frame of the board in which the tile is shown.
#[derive(Debug, Serialize, Deserialize)]
pub struct View {
    /// What stands above it.
    pub caption: String,
    pub width: u32,
    pub height: u32,
    /// The whole tile, and not what of it is on the board.
    pub is_open: bool,
    pub by_finger: bool,
    pub shows: Shows,
    /// What the board says to the tile in this frame alone, after what it says in all of them.
    pub says: Vec<Value>,
}

/// What of a frame there is to see on the board.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Shows {
    Whole,
    /// Only the band in which the tile draws, and the frame's height is the most, as on a phone's board.
    Band,
    /// One line of a list, beside the tile's name and on the page's own colour. What the tile draws is in its middle.
    Line,
}

/// What a page asks for, which the runner answers with a [`Loaded`], or with null when nothing is there.
#[derive(Debug, Serialize, Deserialize)]
pub struct Load {
    /// Its whole address. A query of the tile's is at the board's origin, `/query/<name>?params=<list as JSON>`, and what is
    /// there is what the board tells the tile of it, but for the number of its question.
    pub load: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Loaded {
    pub headers: Vec<(String, String)>,
    /// In base64.
    pub body: String,
}

/// What there was to see.
#[derive(Debug, Serialize, Deserialize)]
pub struct Seen {
    /// All views on one sheet, a PNG in base64.
    pub picture: String,
    /// What went wrong in the tile's scripts, each once.
    pub errors: Vec<ScriptError>,
    pub ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScriptError {
    pub message: String,
    pub stack: String,
}

pub(crate) fn see() -> ExitCode {
    let mut stdin = std::io::stdin().lock();
    say(read_line(&mut stdin, REQUEST).and_then(|request| run(&request, &mut stdin)).map_err(Into::into))
}

fn run(showing: &Showing, runner: &mut impl BufRead) -> Result<Seen> {
    let me = my_name()?;
    if me != USER {
        return Err(Refusal::new("wrong_user", format!("runs as {USER} only, started by its service")));
    }
    let is_side = |side| (1..=SIDE).contains(&side);
    if !(1..=VIEWS).contains(&showing.views.len()) || !showing.views.iter().all(|view| is_side(view.width) && is_side(view.height)) {
        return Err(Refusal::new("bad_request", format!("a look has 1 to {VIEWS} views of at most {SIDE} pixels each way")));
    }
    check_seconds(showing.limit)?;
    let begun = Instant::now();
    clear(RUN).about("what ran before could not be cleared away")?;
    let ((from_here, to), (from, from_there)) = (std::io::pipe()?, std::io::pipe()?);
    let mut errors = tempfile()?;
    // It takes its commands from its file 3, and answers on 4.
    let files = vec![nothing()?, nothing()?, errors.try_clone()?.into(), from_here.into(), from_there.into()];
    let mut program = chromium(showing)?.start(files)?;

    let (done, is_done) = channel::<()>();
    let (seen, is_late) = std::thread::scope(|scope| {
        let watch = scope.spawn(move || {
            let is_late = is_done.recv_timeout(Duration::from_secs(showing.limit)) == Err(RecvTimeoutError::Timeout);
            if is_late {
                // The browser's end of the pipes closes, which nothing here waits for in vain then.
                end_user();
            }
            is_late
        });
        let seen = draw(showing, &mut Browser::new(to, from, Box::new(loads(showing, runner))));
        drop(done);
        (seen, watch.join().unwrap_or(false))
    });
    end_user();
    let _ = program.child.wait();
    let _ = clear(RUN);
    if let Ok((refusal, _)) = wire::receive::<Refusal>(&program.socket) {
        return Err(refusal);
    }
    let (picture, script_errors) = seen.map_err(|refusal| {
        if is_late {
            return Refusal::new("no_rest", format!("the tile was not drawn within {} seconds: a script of its may never end", showing.limit));
        }
        let last = last_words(&mut errors);
        if last.is_empty() { refusal } else { Refusal { message: format!("{}; it said: {last}", refusal.message), ..refusal } }
    })?;
    Ok(Seen { picture, errors: script_errors, ms: millis_since(begun) })
}

/// The end of what the browser wrote about itself.
fn last_words(errors: &mut File) -> String {
    let mut end = Vec::new();
    let from = errors.metadata().map_or(0, |entry| entry.len()).saturating_sub(2000);
    let _ = errors.seek(SeekFrom::Start(from)).and_then(|_| errors.read_to_end(&mut end));
    shown(&String::from_utf8_lossy(&end)).trim().to_owned()
}

fn tempfile() -> Result<File> {
    Ok(memfd_create("errors", MemfdFlags::CLOEXEC)?.into())
}

fn chromium(showing: &Showing) -> Result<Fenced<'static>> {
    let none = |_| Refusal::new("no_browser", "this workspace's image was built without the browser that draws a tile");
    let browser = std::fs::canonicalize(BROWSER).map_err(none)?;
    // It reads its parts from beside itself.
    let beside = browser.parent().unwrap_or(Path::new("/"));
    let reaches = FONTS.iter().map(Path::new).chain([beside]).filter_map(|path| open(path, OFlags::PATH | OFlags::CLOEXEC, Mode::empty()).ok());
    let accept = format!("--accept-lang={}", showing.locale);
    let args = [
        "--remote-debugging-pipe",
        "--user-data-dir=/var/lib/board/browser-run/profile",
        // Its sandbox needs what a container has not, and the shared memory of one is small.
        "--no-sandbox",
        "--no-zygote",
        "--disable-dev-shm-usage",
        // Without a process for a graphics card, which would look for one in what is closed to it.
        "--disable-gpu",
        "--in-process-gpu",
        // One process for all frames: they are all the same tile's.
        "--renderer-process-limit=1",
        "--disable-site-isolation-trials",
        "--disable-features=IsolateOrigins,site-per-process,IsolateSandboxedIframes,Translate,MediaRouter,OptimizationHints",
        "--js-flags=--max-old-space-size=256",
        // It asks for nothing of its own.
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-extensions",
        "--disable-sync",
        "--disable-breakpad",
        "--no-first-run",
        "--mute-audio",
        "--hide-scrollbars",
        "--force-color-profile=srgb",
        "--font-render-hinting=none",
        // A computer has a mouse, though this one has none: 2 is a device that hovers, and 4 one that points exactly.
        "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
    ];
    let argv = std::iter::once(browser.to_string_lossy().into_owned()).chain(args.map(str::to_owned)).chain([accept]).collect();
    let env = [("HOME", RUN), ("TMPDIR", RUN), ("USER", USER), ("LOGNAME", USER), ("PATH", "/usr/bin:/bin"), ("LANG", "C.UTF-8"), ("TZ", &showing.time_zone)];
    let env = env.map(|(name, value)| (name.to_owned(), value.to_owned())).into();
    Ok(Fenced { argv, env, folder: RUN, seconds: showing.limit, processes: PROCESSES, reaches: Some(reaches.collect::<Vec<OwnedFd>>()) })
}

/// What is at an address: the two pages of this program's, and else what the runner says, which is asked once for each.
fn loads<'a>(showing: &'a Showing, runner: &'a mut impl BufRead) -> impl FnMut(&str) -> Result<Option<Loaded>> + 'a {
    let mut known: BTreeMap<String, Option<Loaded>> = BTreeMap::new();
    for (path, page) in [("/", BOARD), ("/sheet", SHEET)] {
        let headers = vec![("content-type".to_owned(), "text/html; charset=utf-8".to_owned())];
        known.insert(format!("{}{path}", showing.board), Some(Loaded { headers, body: base64(page.as_bytes()) }));
    }
    move |address| {
        if let Some(loaded) = known.get(address) {
            return Ok(loaded.clone());
        }
        if known.len() >= LOADS {
            return Ok(None);
        }
        let ask = serde_json::to_string(&Load { load: address.to_owned() }).map_err(std::io::Error::from)?;
        writeln!(std::io::stdout(), "{ask}")?;
        let loaded: Option<Loaded> = read_line(runner, REQUEST)?;
        known.insert(address.to_owned(), loaded.clone());
        Ok(loaded)
    }
}

fn base64(bytes: &[u8]) -> String {
    use ::base64::Engine as _;
    ::base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// The sheet with all views, in base64, and what went wrong in the tile's scripts.
fn draw(showing: &Showing, browser: &mut Browser<'_>) -> Result<(String, Vec<ScriptError>)> {
    // The last one is the sheet.
    let pages = browser.pages(showing.views.len() + 1)?;
    let Some((sheet, pages)) = pages.split_last() else { return Err(Refusal::new("bad_request", "nothing is to be seen")) };
    let shown = || pages.iter().zip(&showing.views);
    let scheme = json!([{ "name": "prefers-color-scheme", "value": if showing.is_dark { "dark" } else { "light" } }, { "name": "prefers-reduced-motion", "value": "reduce" }]);
    browser.all(shown().flat_map(|(page, view)| {
        let size = json!({ "width": view.width, "height": view.height, "deviceScaleFactor": 1, "mobile": view.by_finger });
        [
            (Some(page), "Emulation.setDeviceMetricsOverride", size),
            (Some(page), "Emulation.setTouchEmulationEnabled", json!({ "enabled": view.by_finger })),
            (Some(page), "Emulation.setEmulatedMedia", json!({ "features": scheme })),
        ]
    }))?;
    // It holds for the process of all pages, which takes it once.
    browser.all([(Some(sheet), "Emulation.setLocaleOverride", json!({ "locale": showing.locale }))])?;
    let go = |page, path: &str| (Some(page), "Page.navigate", json!({ "url": format!("{}{path}", showing.board) }));
    browser.all(pages.iter().map(|page| go(page, "/")).chain([go(sheet, "/sheet")]))?;
    let _: Vec<bool> = browser.work_out(shown().map(|(page, view)| {
        let address = format!("{}#view={}", showing.tile, if view.is_open { "open" } else { "cover" });
        let behind = if view.shows == Shows::Line { &showing.colours.page } else { &showing.colours.card };
        let says: Vec<&Value> = showing.says.iter().chain(&view.says).collect();
        (page, when_there(&format!("show({}, {}, {}).then(() => true)", json!(address), json!(behind), json!(says))))
    }))?;
    let _: Vec<bool> = browser.work_out(pages.iter().map(|page| (page, "answered()".to_owned())))?;
    let _: Vec<bool> = browser.work_out_inside(pages, AT_REST)?;
    let pictures = pictures(browser, pages)?;
    let bands: Vec<Value> = browser.work_out(pages.iter().map(|page| (page, "lastBand()".to_owned())))?;

    let mut errors: Vec<ScriptError> = Vec::new();
    for error in browser.work_out::<Vec<ScriptError>>(pages.iter().map(|page| (page, "errors".to_owned())))?.into_iter().flatten() {
        if !errors.contains(&error) {
            errors.push(error);
        }
    }
    let views = showing.views.iter().zip(bands).zip(pictures).map(|((view, band), picture)| {
        let mut shown = json!(view);
        shown["band"] = band;
        shown["picture"] = json!(picture);
        shown
    });
    let views: Vec<Value> = views.collect();
    let joined = when_there(&format!("join({}, {}, {})", json!(showing.title), json!(showing.colours), json!(views)));
    let clip: Value = browser.work_out([(sheet, joined)])?.remove(0);
    let sheet = browser.one((Some(sheet), "Page.captureScreenshot", json!({ "format": "png", "clip": clip, "captureBeyondViewport": true })), "/data")?;
    Ok((sheet, errors))
}

/// A script for a page of this program's, for once that is there.
fn when_there(script: &str) -> String {
    format!("(async () => {{ if (document.readyState !== 'complete') await new Promise((done) => addEventListener('load', done)); return {script}; }})()")
}

/// The picture of each page once it is the same twice, as what a tile draws by itself is seen only in it.
fn pictures(browser: &mut Browser<'_>, pages: &[browser::Page]) -> Result<Vec<String>> {
    let mut pictures: Vec<String> = vec![String::new(); pages.len()];
    let mut moving: Vec<usize> = (0..pages.len()).collect();
    for tried in 0..TRIES {
        if tried > 0 {
            std::thread::sleep(BETWEEN);
        }
        let taken = browser.all(moving.iter().map(|&at| (Some(&pages[at]), "Page.captureScreenshot", json!({ "format": "png" }))))?;
        let mut still = Vec::new();
        for (&at, taken) in moving.iter().zip(&taken) {
            let picture = taken["data"].as_str().unwrap_or_default();
            if pictures[at] != picture {
                picture.clone_into(&mut pictures[at]);
                still.push(at);
            }
        }
        moving = still;
        if moving.is_empty() {
            break;
        }
    }
    Ok(pictures)
}
