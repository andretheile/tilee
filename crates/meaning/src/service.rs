//! The service that turns texts into vectors (`embed/server.py`).

use std::ops::Deref;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tilee_kit::settings::{Env, Wrong};
use tilee_net::{Ask, Failure, Net, StatusCode, Url};
use tilee_search::LENGTH;

/// How long a search waits before it goes by the words.
const REQUEST: Duration = Duration::from_millis(2500);
/// How long the vectors of texts may take. Nobody waits for them.
const TEXTS: Duration = Duration::from_secs(120);
const MODEL: Duration = Duration::from_secs(5);
/// The most texts that it takes at once.
pub const AT_ONCE: usize = 16;
/// The most that is read of an answer: as many vectors take about 300 KB.
const MOST: usize = 2 * 1024 * 1024;

pub struct Service {
    net: Net,
    at: Url,
}

/// A vector of length 1.
pub struct Vector(Box<[f32; LENGTH]>);

/// Why there are no vectors. What it says goes into the log, so it has nothing of a text.
#[derive(Debug, thiserror::Error)]
pub enum Unanswered {
    /// It cannot be reached, or loads its model.
    #[error("{0}")]
    Away(&'static str),
    /// It takes none of these texts, however often it is asked.
    #[error("{0}")]
    Refused(String),
    /// It runs another model than the one whose vectors are wanted.
    #[error("another model")]
    OtherModel,
    #[error("{0}")]
    Failed(String),
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Task {
    Query,
    Document,
}

impl Service {
    pub fn read(env: &Env, net: &Net) -> Result<Option<Self>, Wrong> {
        let Some(value) = env.get("EMBED_URL") else { return Ok(None) };
        let is_plain = |url: &Url| {
            matches!(url.scheme(), "http" | "https")
                && url.path() == "/"
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        };
        let at = Url::parse(value).ok().filter(is_plain);
        let at = at.ok_or_else(|| Wrong(format!("EMBED_URL must be an http address without a path, such as http://board-embed:8080; got \"{value}\"")))?;
        Ok(Some(Self { net: net.clone(), at }))
    }

    /// The model that it runs now.
    pub async fn model(&self) -> Result<String, Unanswered> {
        #[derive(Deserialize)]
        struct Health {
            ok: bool,
            model: String,
            dim: usize,
        }
        let answered = self.answered(Ask::get(self.path("healthz")), MODEL).await;
        let health = answered.ok().filter(|(status, _)| *status == StatusCode::OK).and_then(|(_, body)| serde_json::from_slice::<Health>(&body).ok());
        health.filter(|health| health.ok && !health.model.is_empty() && health.dim == LENGTH).map(|health| health.model).ok_or(Unanswered::Away("loading"))
    }

    /// The vector of what somebody asks for, by this model.
    pub async fn request(&self, text: &str, model: &str) -> Result<Vector, Unanswered> {
        let vectors = self.vectors(Task::Query, &[text], model, REQUEST).await?;
        vectors.into_iter().next().ok_or_else(invalid)
    }

    /// The vectors of texts that may be found, by this model, in their order.
    pub async fn texts(&self, texts: &[&str], model: &str) -> Result<Vec<Vector>, Unanswered> {
        self.vectors(Task::Document, texts, model, TEXTS).await
    }

    async fn vectors(&self, task: Task, texts: &[&str], model: &str, within: Duration) -> Result<Vec<Vector>, Unanswered> {
        #[derive(Serialize)]
        struct Asked<'a> {
            task: Task,
            texts: &'a [&'a str],
        }
        #[derive(Deserialize)]
        struct Made {
            model: String,
            vectors: Vec<Vec<f64>>,
        }
        #[derive(Deserialize)]
        struct Refusal {
            error: Said,
        }
        #[derive(Deserialize)]
        struct Said {
            code: String,
        }
        let asked = serde_json::to_vec(&Asked { task, texts }).map_err(|_| invalid())?;
        let (status, body) = self.answered(Ask::post(self.path("v1/embed"), "application/json", asked), within).await?;
        if status != StatusCode::OK {
            let said = serde_json::from_slice(&body).map(|Refusal { error }| error.code);
            let code = said.ok().filter(|code| is_code(code)).unwrap_or_else(|| format!("status_{}", status.as_u16()));
            return Err(match status {
                StatusCode::BAD_REQUEST | StatusCode::PAYLOAD_TOO_LARGE => Unanswered::Refused(code),
                _ if code == "loading" => Unanswered::Away("loading"),
                _ => Unanswered::Failed(code),
            });
        }
        let made: Made = serde_json::from_slice(&body).map_err(|_| invalid())?;
        let vectors: Option<Vec<_>> = made.vectors.iter().map(|numbers| Vector::of(numbers)).collect();
        let vectors = vectors.filter(|vectors| vectors.len() == texts.len()).ok_or_else(invalid)?;
        if made.model == model { Ok(vectors) } else { Err(Unanswered::OtherModel) }
    }

    async fn answered(&self, ask: Ask, within: Duration) -> Result<(StatusCode, impl Deref<Target = [u8]>), Unanswered> {
        let answer = async {
            let answer = self.net.ask_configured(ask, within).await?;
            Ok((answer.status, answer.bytes(MOST).await?))
        };
        answer.await.map_err(|failure| match failure {
            Failure::Timeout { .. } => Unanswered::Failed("timeout".into()),
            Failure::TooLarge { .. } => invalid(),
            _ => Unanswered::Away("unreachable"),
        })
    }

    fn path(&self, path: &str) -> Url {
        let mut url = self.at.clone();
        url.set_path(path);
        url
    }
}

fn invalid() -> Unanswered {
    Unanswered::Failed("invalid_answer".into())
}

/// Its own word for a refusal goes into the log, and so may be nothing but a word.
fn is_code(code: &str) -> bool {
    (1..=40).contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

impl Vector {
    fn of(numbers: &[f64]) -> Option<Self> {
        // The service sends them with the length 1. What is kept is so exactly.
        let length = numbers.iter().map(|number| number * number).sum::<f64>().sqrt();
        if numbers.len() != LENGTH || !length.is_normal() {
            return None;
        }
        let mut vector = Box::new([0.0; LENGTH]);
        vector.iter_mut().zip(numbers).for_each(|(kept, number)| *kept = (number / length) as f32);
        Some(Self(vector))
    }

    /// As the database has it: its numbers one after the other, in little-endian.
    pub fn stored(&self) -> Vec<u8> {
        self.0.iter().flat_map(|number| number.to_le_bytes()).collect()
    }
}

impl Deref for Vector {
    type Target = [f32; LENGTH];

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_vector_has_the_length_1() {
        let mut numbers = vec![0.0; LENGTH];
        (numbers[0], numbers[767]) = (3.0, 4.0);
        let vector = Vector::of(&numbers).unwrap();
        assert_eq!((vector[0], vector[767]), (0.6, 0.8));
        assert_eq!(vector.stored().len(), LENGTH * 4);
        assert_eq!(vector.stored()[767 * 4..], 0.8_f32.to_le_bytes());
        for wrong in [vec![0.0; LENGTH], vec![1.0; LENGTH - 1], vec![1.0; LENGTH + 1], vec![1e300; LENGTH]] {
            assert!(Vector::of(&wrong).is_none());
        }
    }

    #[test]
    fn its_word_for_a_refusal_is_a_word() {
        assert!(is_code("too_large"));
        for wrong in ["", "what Anna wrote", &"x".repeat(41)] {
            assert!(!is_code(wrong));
        }
    }
}
