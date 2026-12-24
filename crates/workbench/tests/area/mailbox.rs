use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::timeout;

use crate::world::{As, World, ok, sealed};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");

#[tokio::test]
async fn what_the_runner_did_is_kept_also_when_the_page_is_gone() {
    let (world, mut runner) = World::with_runner(&[]).await;
    let mut page = world.page("anna").await;
    let mut body = sealed(40);
    body["server"] = json!("imap.example.org");
    let given_up = timeout(Duration::from_millis(50), world.asks(ANNA, "PUT", "/api/mailbox", body)).await;
    assert!(given_up.is_err());
    let task = runner.task().await;
    assert_eq!((&task["type"], &task["server"]), (&json!("mail-set"), &json!("imap.example.org")));
    let result = format!("/api/workspace/triggers/{}/result", task["id"].as_str().unwrap());
    assert_eq!(world.asks(WORKSPACE, "POST", &result, ok()).await.ok(), ok());
    assert_eq!(page.next().await, Some(("mailbox".to_owned(), json!({}))));
    let mailbox = world.gets(ANNA, "/api/mailbox").await.ok()["mailbox"].clone();
    assert_eq!((&mailbox["server"], &mailbox["refused"]), (&json!("imap.example.org"), &Value::Bool(false)));
}
