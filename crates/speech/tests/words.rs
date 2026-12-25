//! What somebody said, as a page has it turned into words.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Clock, Kit, Log, Tuning};
use tilee_net::{Net, Parts};
use tilee_stand_ins::SpeechStandIn;
use tower_service::Service as _;

const SECOND: usize = 32_000;

struct Hub {
    kit: Arc<Kit>,
    router: Router,
    log: Arc<Mutex<Vec<String>>>,
    _data: TempDir,
}

/// A hub on somebody's own computer, where whoever asks is that person.
fn hub(speech: Option<&str>) -> Result<Hub, Wrong> {
    let data = tempfile::tempdir().unwrap();
    let folder = data.path().to_str().unwrap();
    let env: Env = [("DATA_DIR", folder)].into_iter().chain(speech.map(|at| ("SPEECH_URL", at))).collect();
    let log = Arc::new(Mutex::new(Vec::new()));
    let lines = Arc::clone(&log);
    let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
    let routes = tilee_speech::routes(&kit, &env, &Net::new(Parts::default()).unwrap())?;
    Ok(Hub { router: routes.serve(&kit), kit, log, _data: data })
}

impl Hub {
    async fn says(&self, bytes: usize) -> (u16, Value) {
        self.sends(vec![7; bytes]).await
    }

    async fn sends(&self, sound: Vec<u8>) -> (u16, Value) {
        let request = Request::post("/api/speech/words").header(header::HOST, "localhost:4400").header(header::ORIGIN, "http://localhost:4400");
        let answer = self.router.clone().call(request.body(Body::from(sound)).unwrap()).await.unwrap();
        let status = answer.status().as_u16();
        (status, serde_json::from_slice(&to_bytes(answer.into_body(), 100_000).await.unwrap()).unwrap_or_default())
    }
}

#[tokio::test]
async fn a_phrase_comes_back_as_its_words() {
    let service = SpeechStandIn::start().await;
    let hub = hub(Some(&service.address())).unwrap();
    assert!(hub.kit.offered().contains("voice"));
    assert_eq!(hub.says(SECOND * 5 / 2).await, (200, json!({ "text": "2.5 seconds" })));
    assert_eq!(hub.sends(vec![0; SECOND]).await, (200, json!({ "text": "" })));
    assert_eq!(service.heard(), 2);
}

#[tokio::test]
async fn what_is_no_phrase_never_reaches_the_service() {
    let service = SpeechStandIn::start().await;
    let hub = hub(Some(&service.address())).unwrap();
    for (bytes, status, code) in [(0, 400, "invalid_body"), (3198, 400, "invalid_body"), (SECOND + 1, 400, "invalid_body"), (30 * SECOND + 2, 413, "payload_too_large")] {
        let (is, body) = hub.says(bytes).await;
        assert_eq!((is, &body["error"]["code"]), (status, &json!(code)), "{bytes}");
    }
    assert_eq!(service.heard(), 0);
}

#[tokio::test]
async fn nobody_has_more_heard_a_minute_than_somebody_says() {
    let service = SpeechStandIn::start().await;
    let hub = hub(Some(&service.address())).unwrap();
    for _ in 0..5 {
        assert_eq!(hub.says(28 * SECOND).await.0, 200);
    }
    // Ten seconds are left of the 150. What is refused takes nothing of them.
    let (status, body) = hub.says(12 * SECOND).await;
    assert_eq!((status, &body["error"]["code"]), (429, &json!("too_many_requests")));
    assert_eq!((hub.says(9 * SECOND).await.0, hub.says(SECOND).await.0), (200, 429));
}

#[tokio::test]
async fn while_the_service_is_away_the_page_hears_so_and_the_log_why() {
    let service = SpeechStandIn::start().await;
    let hub = hub(Some(&service.address())).unwrap();
    service.is(|is| is.refuses = Some("loading"));
    let away = json!({ "error": { "code": "speech_away", "message": "the server cannot hear anybody at the moment; try again, or type" } });
    assert_eq!(hub.says(SECOND).await, (503, away.clone()));
    service.is(|is| is.is_down = true);
    assert_eq!(hub.says(SECOND).await, (503, away));
    service.is(|is| (is.is_down, is.refuses, is.takes) = (false, None, Duration::from_millis(50)));
    assert_eq!(hub.says(SECOND).await.0, 200);
    let log = hub.log.lock().unwrap().join("\n");
    assert!(log.contains("speech.failed") && log.contains("status_503") && !log.contains("1.0 seconds"), "{log}");
}

#[tokio::test]
async fn a_server_without_the_service_has_nothing_of_it() {
    let without = hub(None).unwrap();
    assert!(!without.kit.offered().contains("voice"));
    assert_eq!(without.says(SECOND).await.0, 404);
    let Err(Wrong(why)) = hub(Some("board-speech:8080")) else { panic!("this is no address") };
    assert_eq!(why, "SPEECH_URL must be an http address without a path, such as http://board-speech:8080; got \"board-speech:8080\"");
}
