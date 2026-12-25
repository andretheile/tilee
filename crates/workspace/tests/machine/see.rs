//! One look at a tile, in the browser that runs fenced.

use std::collections::BTreeMap;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use image::{Rgba, RgbaImage};
use serde_json::{Value, json};
use tilee_document::{Documents, ScriptsFrom, Tile};
use tilee_rules::Language;
use tilee_rules::theme::Theme;

use crate::container::{Container, eventually};

const BOARD: &str = "https://board.tilee.invalid";
const TILES: &str = "https://tiles.tilee.invalid";
const BROWSER: &str = "/usr/lib/chromium/chromium-headless-shell";

/// The document of a tile with this page, as a hub makes it, for whoever asks for it.
fn document(page: &str) -> Value {
    let documents = Documents::new(BOARD, TILES, ScriptsFrom::Hub);
    let tokens = Theme::default().tokens();
    let tile = Tile { name: "seen", page, language: Some(Language::De), theme: &tokens, look: "", pictures: &BTreeMap::new(), lacks_scripts: false };
    let headers: Vec<(&str, &str)> = documents.headers().iter().map(|(name, value)| (*name, value.as_str())).chain([("content-type", "text/html; charset=utf-8")]).collect();
    json!({ "headers": headers, "body": STANDARD.encode(documents.answer("a", None, &tile, |_| false).document.unwrap()) })
}

fn request(data: &Value) -> Value {
    let tokens = serde_json::to_value(Theme::default().tokens()).unwrap();
    let view = |caption: &str, width: u32, height: u32, is_open: bool, by_finger: bool| json!({ "caption": caption, "width": width, "height": height, "is_open": is_open, "by_finger": by_finger });
    json!({
        "board": BOARD,
        "tile": format!("{TILES}/w/seen/?locale=de-DE"),
        "title": "Gesehen",
        "says": [{ "type": "board:init", "name": "seen", "theme": tokens["light"], "look": "", "readOnly": false, "data": data, "updatedAt": "2026-12-25T10:00:00.000Z", "by": null, "byMe": false }],
        "colours": { "page": "#808080", "card": "#ffffff", "text": "#000000", "quiet": "#000000" },
        "is_dark": false,
        "locale": "de-DE",
        "time_zone": "Asia/Tokyo",
        "views": [view("Phone", 300, 200, false, true), view("Computer, opened", 700, 400, true, false)],
        "timeout_s": 20,
    })
}

/// What the runner hears, line by line, when it says these.
fn asks(container: &Container, says: &[Value]) -> Vec<Value> {
    let lines: String = says.iter().map(|line| format!("{line}\n")).collect();
    container.helper_says("browser", "board-see", &lines)
}

/// The sheet of a look at a tile with this page.
fn drawn(container: &Container, page: &str, data: &Value) -> (Value, RgbaImage) {
    let mut heard = asks(container, &[request(data), document(page)]);
    let seen = heard.pop().unwrap();
    assert_eq!(seen["ok"], true, "{seen}");
    assert_eq!(heard, [json!({ "load": format!("{TILES}/w/seen/?locale=de-DE") })], "it asks for the document alone, and once");
    let picture = image::load_from_memory(&STANDARD.decode(seen["picture"].as_str().unwrap()).unwrap()).unwrap().into_rgba8();
    (seen, picture)
}

/// Where the views begin on the sheet: beside its edge, and below a caption and the tile's name.
const PHONE: (u32, u32) = (16, 73);
const COMPUTER: (u32, u32) = (16 + 300 + 20, 73);

#[test]
#[ignore = "needs root"]
fn a_tile_is_drawn_as_on_a_phone_and_as_on_a_computer() {
    let container = Container::workspace();
    // A square in each corner of its frame says what the tile is told: its data, the view, the finger, and whose day it is.
    let page = r#"<!doctype html><style>
          body { margin: 0; height: 100vh; position: relative; }
          i { position: absolute; width: 40px; height: 40px; background: #ff0000; }
          @media (pointer: coarse) { #finger { background: #00ff00; } }
        </style><i id=data style="left:0;top:0"></i><i id=view style="right:0;top:0"></i><i id=finger style="left:0;bottom:0"></i><i id=time style="right:0;bottom:0"></i>
        <script>
          board.onData((data) => {
            const paint = (id, colour) => { document.getElementById(id).style.background = colour; };
            paint('data', data.colour);
            if (location.hash === '#view=open') paint('view', '#00ff00');
            const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions();
            if (timeZone === 'Asia/Tokyo' && locale === 'de-DE') paint('time', '#00ff00');
          });
        </script>"#;
    let (seen, sheet) = drawn(&container, page, &json!({ "colour": "#0000ff" }));
    assert_eq!(seen["errors"], json!([]));
    let [red, green, blue, white] = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255]].map(Rgba);
    let corners = |(x, y): (u32, u32), width: u32, height: u32| {
        [(20, 20), (width - 20, 20), (20, height - 20), (width - 20, height - 20), (width / 2, height / 2)].map(|(right, down)| *sheet.get_pixel(x + right, y + down))
    };
    assert_eq!(corners(PHONE, 300, 200), [blue, red, green, green, white]);
    assert_eq!(corners(COMPUTER, 700, 400), [blue, green, red, green, white]);
    assert_eq!(*sheet.get_pixel(4, 4), Rgba([128, 128, 128, 255]));
    assert_eq!(sheet.width(), 16 + 300 + 20 + 700 + 16);
}

#[test]
#[ignore = "needs root"]
fn the_weather_is_drawn_from_its_data_and_leaves_nothing() {
    let container = Container::workspace();
    let page = include_str!("../../../../workspace-template/examples/weather/index.html");
    let (seen, empty) = drawn(&container, page, &Value::Null);
    assert_eq!(seen["errors"], json!([]), "a tile without data has no fault");
    let hours: Vec<Value> =
        (0..24).map(|hour| json!({ "time": format!("2026-12-25T{hour:02}:00:00.000Z"), "temperature": hour / 3, "precipitation": hour * 4, "code": 61 })).collect();
    let (_, full) = drawn(&container, page, &json!({ "location": "Berlin", "hourly": hours }));
    assert_ne!(empty, full);
    eventually("nothing of it is left", || container.processes_of("browser").is_empty());
    assert_eq!(container.sh("ls -A /var/lib/board/browser-run; find /tmp /dev/shm -user browser"), "");
}

#[test]
#[ignore = "needs root"]
fn what_a_tile_loads_is_asked_of_the_runner_and_nobody_else() {
    let container = Container::workspace();
    let page = r#"<!doctype html><script src="https://cdn.jsdelivr.net/npm/paint@1.0.0/paint.js"></script><script src="https://cdn.jsdelivr.net/npm/none@1.0.0/none.js"></script>
        <script>paint(); fetch('https://elsewhere.example/x').catch(() => paint()); new Image().src = 'https://elsewhere.example/x.png';</script>"#;
    let library =
        json!({ "headers": [["content-type", "text/javascript"]], "body": STANDARD.encode("window.paint = () => { document.documentElement.style.background = '#00ff00'; };") });
    let heard = asks(&container, &[request(&Value::Null), document(page), library, Value::Null]);
    let asked: Vec<&str> = heard.iter().filter_map(|line| line["load"].as_str()).collect();
    assert_eq!(asked, [format!("{TILES}/w/seen/?locale=de-DE"), format!("{TILES}/npm/paint@1.0.0/paint.js"), format!("{TILES}/npm/none@1.0.0/none.js")]);
    let sheet = image::load_from_memory(&STANDARD.decode(heard.last().unwrap()["picture"].as_str().unwrap()).unwrap()).unwrap().into_rgba8();
    assert_eq!(*sheet.get_pixel(PHONE.0 + 150, PHONE.1 + 100), Rgba([0, 255, 0, 255]));
}

#[test]
#[ignore = "needs root"]
fn a_tile_that_fails_says_why_and_one_that_never_ends_is_ended() {
    let container = Container::workspace();
    let (seen, _) = drawn(&container, "<!doctype html><p>Hi</p><script>board.onData(() => { nowhere.at = 1; });</script>", &Value::Null);
    let errors = seen["errors"].as_array().unwrap();
    assert!(errors.len() == 1 && errors[0]["message"].as_str().unwrap().contains("nowhere is not defined"), "{seen}");

    let mut short = request(&Value::Null);
    short["timeout_s"] = 3.into();
    let answer = asks(&container, &[short, document("<!doctype html><script>for (;;);</script>")]).pop().unwrap();
    assert_eq!((&answer["ok"], &answer["code"]), (&json!(false), &json!("no_rest")), "{answer}");
    eventually("nothing of it is left", || container.processes_of("browser").is_empty());
}

/// In the browser's place: says what it reaches as its last words.
const PROBE: &str = r#"#!/usr/bin/python3
import json, os, resource, socket, sys
def tried(what, *args):
    try:
        what(*args)
        return 'yes'
    except OSError as error:
        return type(error).__name__
def write(path):
    with open(path, 'w') as file:
        file.write('x')
def connect(path):
    socket.socket(socket.AF_UNIX).connect(path)
met = {'uid': os.getuid(), 'groups': os.getgroups(), 'threads': resource.getrlimit(resource.RLIMIT_NPROC)[0]}
for way in ('open /etc/passwd', 'open /etc/fonts/fonts.conf', 'write /var/lib/board/browser-run/x', 'listdir /workspace', 'listdir /files', 'listdir /home', 'listdir /', 'listdir /proc',
    'open /etc/hostname', 'write /tmp/x', 'write /dev/shm/x', 'connect /run/board/runner/board.sock'):
    what, path = way.split(' ')
    met[way] = tried({'open': open, 'write': write, 'connect': connect, 'listdir': os.listdir}[what], path)
sys.stderr.write(json.dumps(met))
"#;

#[test]
#[ignore = "needs root"]
fn the_browser_reaches_nothing_of_the_workspace() {
    let container = Container::workspace();
    container.sh(&format!("cat > {BROWSER}.probe <<'END'\n{PROBE}\nEND\nchmod 755 {BROWSER}.probe; mv {BROWSER}.probe {BROWSER}"));
    let answer = asks(&container, &[request(&Value::Null)]).pop().unwrap();
    assert_eq!(answer["code"], "not_drawn", "{answer}");
    let (_, met) = answer["error"].as_str().unwrap().split_once("it said: ").unwrap_or_else(|| panic!("{answer}"));
    let met: Value = serde_json::from_str(met).unwrap();
    assert_eq!((&met["uid"], &met["groups"], &met["threads"]), (&json!(1016), &json!([1016]), &json!(256)));
    for (way, tried) in met.as_object().unwrap().iter().filter(|(way, _)| way.contains(' ')) {
        let is_open = way.starts_with("open /etc/passwd") || way.starts_with("open /etc/fonts") || way.starts_with("write /var/lib/board/browser-run");
        assert_eq!(tried, if is_open { "yes" } else { "PermissionError" }, "{way}: {met}");
    }
}

#[test]
#[ignore = "needs root"]
fn an_image_without_the_browser_says_so() {
    let container = Container::workspace();
    container.sh(&format!("rm {BROWSER}"));
    assert_eq!(asks(&container, &[request(&Value::Null)]).pop().unwrap()["code"], "no_browser");
    let nobody = container.run("work", &["/opt/board/runner/exec/board-see"]);
    assert_eq!(nobody.code, 1, "{nobody:?}");
}
