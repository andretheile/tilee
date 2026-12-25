//! What somebody said, in words. The page sends the sound of one phrase, a service on this server
//! (`speech/server.py`, at `SPEECH_URL`) hears it, and the page gets the words. Nothing of either is kept or logged, and
//! no other machine gets it.
//!
//! A server without the service has none of this, and its pages show no microphone.

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::routing::post;
use serde::{Deserialize, Serialize};
use tilee_kit::limits::Rate;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Caller, Kit, Refusal, Routes, Sent, Who};
use tilee_net::{Ask, Net, StatusCode, Url};

/// 16-bit samples of one channel, 16,000 of them a second.
const BYTES_A_SECOND: usize = 16_000 * 2;
/// The service takes no less, and no more at once.
const SHORTEST: usize = BYTES_A_SECOND / 10;
const LONGEST: usize = BYTES_A_SECOND * 30;
/// What an account can have heard a minute, in parts of two seconds of which every phrase begins one: more than anybody
/// says, and few enough that nobody keeps the service from the others.
const PART: usize = BYTES_A_SECOND * 2;
const PARTS_A_MINUTE: usize = 75;
/// How long somebody waits for the words of a phrase, when others are heard before them.
const WITHIN: Duration = Duration::from_secs(20);
/// The most that is read of an answer. Nobody says as much in half a minute.
const MOST: usize = 64 * 1024;

struct Speech {
    kit: Arc<Kit>,
    net: Net,
    at: Url,
    heard: Rate<Arc<str>>,
}

/// `/api/speech/words`, where the server has the service.
pub fn routes(kit: &Arc<Kit>, env: &Env, net: &Net) -> Result<Routes, Wrong> {
    let Some(mut at) = env.service("SPEECH_URL", "http://board-speech:8080")? else { return Ok(Routes::new()) };
    at.set_path("v1/words");
    kit.offers("voice");
    let heard = Rate::new(PARTS_A_MINUTE, Duration::from_secs(60)).forgetting();
    let this = Arc::new(Speech { kit: Arc::clone(kit), net: net.clone(), at, heard });
    Ok(Routes::new().at("/api/speech/words", Who::PERSON, post(words).with_state(this)))
}

#[derive(Deserialize, Serialize)]
struct Words {
    /// Empty when nobody spoke.
    text: String,
}

/// The words of one phrase, whose sound is all that is sent.
async fn words(State(this): State<Arc<Speech>>, caller: Caller, sent: Sent) -> Answer<Json<Words>> {
    let sound = sent.bytes(LONGEST).await?;
    if sound.len() < SHORTEST || sound.len() % 2 != 0 {
        return Err(Refusal::invalid("invalid_body", "send a tenth of a second to 30 seconds of sound: 16-bit samples of one channel, 16,000 a second"));
    }
    this.count(&caller.account, sound.len())?;
    this.hears(sound).await.map(Json).map_err(|why| {
        this.kit.log.seldom("speech.failed", &[("why", &why)]);
        Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "speech_away", "the server cannot hear anybody at the moment; try again, or type").into()
    })
}

impl Speech {
    fn count(&self, account: &Arc<str>, bytes: usize) -> Answer<()> {
        for counted in 0..bytes.div_ceil(PART) {
            if let Err(wait) = self.heard.take(Arc::clone(account), self.kit.clock.now()) {
                // What is refused is not counted.
                (0..counted).for_each(|_| self.heard.give_back(account));
                return Err(Refusal::too_many(wait, "you said a lot within a minute; wait a moment").into());
            }
        }
        Ok(())
    }

    /// The words, or one for why there are none.
    async fn hears(&self, sound: impl Into<axum::body::Bytes>) -> Result<Words, String> {
        let ask = Ask::post(self.at.clone(), "application/octet-stream", sound);
        let answer = self.net.ask_configured(ask, WITHIN).await.map_err(|failure| failure.code().to_owned())?;
        let status = answer.status;
        let body = answer.bytes(MOST).await.map_err(|failure| failure.code().to_owned())?;
        if status != StatusCode::OK {
            return Err(format!("status_{}", status.as_u16()));
        }
        serde_json::from_slice(&body).map_err(|_| "invalid_answer".to_owned())
    }
}
