//! What is on the disk of a server is read, and written as it was.

use serde_json::{Value, json};
use tilee_rules::hash::Sha256;
use tilee_storage::Record;

use super::record::Project;
use super::request::Request;

/// Reads it and writes it again. Written twice, a field cannot be read any more.
fn stays<R: Record>(kept: &Value) {
    let written = serde_json::to_string(&serde_json::from_value::<R>(kept.clone()).unwrap()).unwrap();
    serde_json::from_str::<R>(&written).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&written).unwrap(), *kept);
}

const AT: &str = "2026-12-01T10:00:00.000Z";

fn lock() -> String {
    format!("coach-tool==1.0.0 --hash=sha256:{0}\nrequests==2.32.0 --hash=sha256:{0}\n", "a".repeat(64))
}

fn with(mut one: Value, other: Value) -> Value {
    one.as_object_mut().unwrap().extend(other.as_object().unwrap().clone());
    one
}

#[test]
fn a_project_is_kept_as_it_was() {
    let about =
        json!({ "name": "coach", "hosts": ["api.example.org"], "purpose": "Coaching", "agreedAt": AT, "state": "failed", "env": "python", "message": "it could not be built" });
    let repository = json!({
        "source": "repository", "url": "https://githost.example.org/alice/coach.git", "commit": "1".repeat(40), "stateCommit": null,
        "fetchSecret": { "name": "REPO_KEY", "host": "githost.example.org" }, "licence": { "file": "LICENSE", "line": "MIT License" }, "committedAt": "2026-11-30T10:00:00+01:00",
    });
    let packages = |contract: Value| {
        json!({
            "source": "packages", "package": "coach-tool", "lock": lock(), "lockSha256": Sha256::of(lock()), "stateLock": Sha256::of(lock()),
            "offered": { "entry": "e1", "gallery": null }, "contract": contract,
        })
    };
    let settings =
        json!({ "no_dotenv_env": "COACH_NO_DOTENV", "optional": [{ "env": "COACH_NAME", "type": "text", "max_length": 40, "default": "Ondrix", "label": { "en": "Name" } }] });
    let contract = json!({ "found": true, "problem": null, "settings": settings, "settingsProblem": null, "commands": null, "commandsProblem": "[assistant] must be a table" });
    let none = json!({ "found": false, "problem": null, "settings": null, "settingsProblem": null, "commands": null, "commandsProblem": null });
    for of in [repository, packages(Value::Null), packages(contract), packages(none)] {
        stays::<Project>(&with(about.clone(), of));
    }
}

#[test]
fn a_request_is_kept_as_it_was() {
    let card = json!({
        "id": "d9428888-122b-41e1-b85c-61cd3cbb3210", "kind": "update", "name": "coach", "hosts": ["api.example.org"], "purpose": "Coaching",
        "status": "applying", "message": null, "requestedAt": AT, "answeredAt": AT, "replaced": true,
    });
    let repository = json!({
        "source": "repository", "url": "https://githost.example.org/alice/coach.git", "commit": "2".repeat(40), "fromCommit": "1".repeat(40), "fetchSecret": null, "how": "commit",
        "history": "continues", "commits": 5, "subjects": [{ "commit": "2".repeat(40), "subject": "change 6" }], "subjectsMore": 4, "lockDiff": "-a==1\n+a==2\n", "lockDiffBytes": 12,
    });
    let version = |name: &str, version: &str| json!({ "name": name, "version": version });
    let packages = json!({
        "source": "packages", "package": "coach-tool", "version": "1.0.0", "packages": [version("coach-tool", "1.0.0"), version("requests", "2.32.0")],
        "lock": lock(), "lockSha256": Sha256::of(lock()), "fromLockSha256": "b".repeat(64),
        "changes": { "added": [version("requests", "2.32.0")], "removed": [], "changed": [{ "name": "coach-tool", "from": "0.9.0", "to": "1.0.0" }] },
        "take": { "entry": "e1", "gallery": "tilee", "version": 3, "title": "Coach" },
    });
    for of in [repository, packages] {
        stays::<Request>(&with(card.clone(), of));
    }
}
