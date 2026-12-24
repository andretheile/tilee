use std::collections::BTreeMap;

use super::*;

/// Folders as somebody has them, which `tools/publish/check.mjs` is held to as well.
#[derive(Deserialize)]
struct Cases {
    tiles: Vec<TileCase>,
    sites: Vec<SiteCase>,
}

#[derive(Deserialize)]
struct TileCase {
    what: String,
    files: BTreeMap<String, Content>,
    problems: Vec<String>,
}

#[derive(Deserialize)]
struct SiteCase {
    what: String,
    #[serde(rename = "site.json")]
    manifest: Option<String>,
    files: BTreeMap<String, u64>,
    refused: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Content {
    Text(String),
    Repeated { repeat: String, times: usize },
    Parts(Vec<Content>),
}

impl Content {
    fn text(&self) -> String {
        match self {
            Self::Text(text) => text.clone(),
            Self::Repeated { repeat, times } => repeat.repeat(*times),
            Self::Parts(parts) => parts.iter().map(Self::text).collect(),
        }
    }
}

fn cases() -> Cases {
    serde_json::from_str(include_str!("../../../../docs/test-vectors/publish.json")).unwrap()
}

fn source() -> TileName {
    "numbers".try_into().unwrap()
}

fn tile(sent: &Value) -> Result<Tile, Refused> {
    published_tile(sent.to_string().as_bytes(), &source())
}

fn site(sent: &Value) -> Result<Site, Refused> {
    published_site(sent.to_string().as_bytes(), &source())
}

/// A tile that is taken, with one field of what is sent set to something else.
fn with(field: &str, value: Value) -> Value {
    let mut sent = json!({ "files": { PAGE: "<p>1</p>", MANIFEST: r#"{ "version": 1, "title": "Balance" }"# }, "version": "a1b2" });
    sent[field] = value;
    sent
}

#[test]
fn a_tile_is_taken_or_refused_as_whoever_publishes_was_told() {
    for case in cases().tiles {
        let files: BTreeMap<_, _> = case.files.iter().map(|(name, content)| (name, content.text())).collect();
        let found = match tile(&json!({ "files": files, "version": "v1" })) {
            Ok(_) => vec![],
            Err(Refused { why: Why::Tile(problems), .. }) => {
                let line = |problem: &Problem| problem.line.map_or(".".into(), |line| line.to_string());
                let mut found: Vec<_> = problems.iter().map(|problem| format!("{} {} {}", problem.file, line(problem), json!(problem.reason).as_str().unwrap())).collect();
                found.sort();
                found
            }
            Err(Refused { why: Why::Size, message, .. }) => vec![format!("{} . too_large", message.split(' ').next().unwrap())],
            Err(refused) => panic!("{}: {refused:?}", case.what),
        };
        assert_eq!(found, case.problems, "{}", case.what);
    }
}

#[test]
fn a_site_is_taken_or_refused_as_whoever_publishes_was_told() {
    for case in cases().sites {
        let files: Vec<_> = case.files.iter().map(|(path, size)| json!({ "path": path, "size": size })).collect();
        let answer = site(&json!({ "version": "v1", "site": case.manifest.unwrap_or_default(), "files": files }));
        assert_eq!(answer.err().map(|refused| refused.code), case.refused.as_deref(), "{}", case.what);
    }
}

#[test]
fn a_tile_is_written_anew_with_who_published_it() {
    let sent = r#"{ "$schema": "x", "people": true, "version": 1, "de": { "title": "Stand" }, "title": "Balance", "size": { "h": 3, "w": 4 } }"#;
    let page = "<p>\r\n1</p>";
    let sent = json!({ "files": { MANIFEST: sent, PAGE: page }, "data": null, "version": "main@1" });
    let taken = tile(&sent).unwrap();
    let written = r#"{
  "version": 1,
  "title": "Balance",
  "size": {
    "w": 4,
    "h": 3
  },
  "dataVersion": 1,
  "de": {
    "title": "Stand"
  },
  "people": true,
  "from": {
    "source": "numbers",
    "version": "main@1"
  }
}
"#;
    assert_eq!(taken.files, [File { path: PAGE.into(), content: page.into() }, File { path: MANIFEST.into(), content: written.into() }]);
    assert_eq!((taken.data, taken.version.to_string()), (Some(Value::Null), "main@1".to_owned()));
    assert_eq!(tile(&with("version", json!("v1"))).unwrap().data, None);
}

#[test]
fn what_is_no_publish_is_told_what_one_is() {
    let refused = |body: &[u8]| {
        let refused = published_tile(body, &source()).unwrap_err();
        assert_eq!(refused.why, Why::Form);
        refused.code
    };
    assert_eq!(refused(b"\xff"), "invalid_body");
    assert_eq!(refused(b"{"), "invalid_json");
    assert_eq!(refused(b"[]"), "invalid_body");
    for (field, value, code) in [
        ("name", json!("x"), "invalid_body"),
        ("files", json!([]), "invalid_body"),
        ("files", json!({ PAGE: 1 }), "invalid_body"),
        ("version", json!("-1"), "invalid_version"),
        ("version", json!(1), "invalid_version"),
    ] {
        assert_eq!(refused(with(field, value).to_string().as_bytes()), code, "{field}");
    }
    assert!(tile(&with("na\n\0me", json!(1))).unwrap_err().message.starts_with("the body has \"na me\", "));
    let marked = [b"\xef\xbb\xbf", with("version", json!("v1")).to_string().as_bytes()].concat();
    assert!(published_tile(&marked, &source()).is_ok());
}

#[test]
fn data_has_an_end_of_its_own() {
    assert!(tile(&with("data", json!("x".repeat(PUBLISHED_MAX_BYTES - 2)))).is_ok());
    let refused = tile(&with("data", json!("x".repeat(PUBLISHED_MAX_BYTES - 1)))).unwrap_err();
    assert_eq!((refused.why, refused.code), (Why::Size, "data_too_large"));
}

#[test]
fn problems_are_counted_and_no_more_than_a_hundred_are_named() {
    let refused = |page: &str| tile(&with("files", json!({ PAGE: page, MANIFEST: r#"{ "title": "Balance" }"# }))).unwrap_err();
    assert_eq!(refused("a@example.org").message, "the widget cannot be published as it is: 1 problem");
    let many = refused(&"a@example.org\n".repeat(200));
    let Why::Tile(problems) = many.why else { panic!("{many:?}") };
    assert_eq!((problems.len(), many.message.as_str()), (MOST, "the widget cannot be published as it is: 100 problems"));
    assert!(problems.iter().all(|problem| problem.said.is_none()));
}

#[test]
fn the_beginning_of_a_site_is_written_anew_with_who_published_it() {
    let files = json!([{ "path": "index.html", "size": 7 }, { "path": "a.js", "size": 0 }]);
    let taken = site(&json!({ "files": files, "site": "\u{feff}{ \"title\": \"Simulator\" }", "version": "v1" })).unwrap();
    assert_eq!((taken.files, taken.bytes, taken.version.to_string()), (2, 7, "v1".to_owned()));
    let header = parse(&taken.header).unwrap();
    assert_eq!(header["files"], files);
    assert_eq!(parse(header["site"].as_str().unwrap()).unwrap()["from"], json!({ "source": "numbers", "version": "v1" }));
}

#[test]
fn the_first_line_of_a_site_has_a_form() {
    let whole = json!({ "version": "v1", "site": r#"{ "title": "Simulator" }"#, "files": [{ "path": "index.html", "size": 7 }] });
    assert!(site(&whole).is_ok());
    for (field, value, message) in [
        ("site", json!({}), "site must be the text of site.json"),
        ("files", json!({}), "files must be a list of { \"path\", \"size\" }"),
        ("files", json!([{ "path": "index.html", "size": 7 }, { "path": "a.js", "size": -1 }]), "files[1] must be { \"path\", \"size\" }"),
        ("files", json!([{ "path": "index.html", "size": 7, "mode": 1 }]), "files[0] must be { \"path\", \"size\" }"),
        ("data", json!(1), "the first line has \"data\", which a publish does not have: only \"version\", \"site\" and \"files\""),
    ] {
        let mut sent = whole.clone();
        sent[field] = value;
        let refused = site(&sent).unwrap_err();
        assert_eq!((refused.why, refused.code, refused.message.as_str()), (Why::Form, "invalid_body", message));
    }
}
