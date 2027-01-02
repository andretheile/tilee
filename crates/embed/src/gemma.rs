//! Google's EmbeddingGemma 2, its part for texts, in the 8-bit build that `docker/embed/model.json` names, computed by the ONNX
//! Runtime on the processor alone.

use std::fs::{self, File};
use std::io::BufReader;
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::thread::available_parallelism;

use anyhow::{Context as _, Result, anyhow, ensure};
use ort::ep;
use ort::session::Session;
use ort::session::builder::GraphOptimizationLevel;
use ort::value::Tensor;
use serde::Deserialize;

use crate::tokens::Tokens;
use crate::{LENGTH, MOST_TOKENS, Made, Model, Task, onnx};

/// The model's own instructions (its `config_sentence_transformers.json`, "SearchQuery" and "Document"). A tile's text comes
/// from the hub as `title: <title> | text: <text>`, the model's form for one with a title, and stays as it is.
const SEARCH: &str = "task: search result | query: ";
const UNTITLED: &str = "title: none | text: ";
/// How close to those of Google's own checkpoint its vectors have to be, as a cosine.
const CLOSE: f64 = 0.9998;

pub struct Gemma {
    name: String,
    tokens: Tokens,
    session: Mutex<Session>,
}

/// `docker/embed/model.json`.
#[derive(Deserialize)]
struct Named {
    name: String,
    onnx: String,
}

impl Gemma {
    /// Loads the model from its folder, computed by the ONNX Runtime at this path, and makes sure that its vectors are right.
    pub fn load(folder: &Path, runtime: &Path) -> Result<Self> {
        let Named { name, onnx } = serde_json::from_str(include_str!("../../../docker/embed/model.json"))?;
        let tokens = Tokens::read(BufReader::new(File::open(folder.join("tokenizer.json")).context("the tokenizer is not there")?))?;
        let model = onnx::in_bytes(&fs::read(folder.join(onnx)).context("the model is not there")?)?;
        let environment = ort::init_from(runtime)?.with_telemetry(false).build()?;
        let weights = folder.to_str().context("the model's folder has a name that is no text")?;
        let session = Session::builder(&environment)?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(failed)?
            .with_intra_threads(threads())
            .map_err(failed)?
            .with_inter_threads(1)
            .map_err(failed)?
            // What a long text took is given back after it.
            .with_execution_providers([ep::CPU::default().with_arena_allocator(false).build()])
            .map_err(failed)?
            .with_memory_pattern(false)
            .map_err(failed)?
            .with_config_entry("session.model_external_initializers_file_folder_path", weights)
            .map_err(failed)?
            .commit_from_memory(&model)?;
        let gemma = Self { name, tokens, session: Mutex::new(session) };
        gemma.check()?;
        Ok(gemma)
    }

    /// The model card's own example has to have the vectors that Google's checkpoint gives for it.
    fn check(&self) -> Result<()> {
        #[derive(Deserialize)]
        struct Reference {
            query: Example,
            document: Example,
        }
        #[derive(Deserialize)]
        struct Example {
            text: String,
            vector: Vec<f64>,
        }
        let Reference { query, document } = serde_json::from_str(include_str!("../../../docker/embed/reference.json"))?;
        for (task, Example { text, vector }) in [(Task::Query, query), (Task::Document, document)] {
            let cosine: f64 = self.vector(task, &text)?.vector.iter().zip(&vector).map(|(&is, should)| f64::from(is) * should).sum();
            ensure!(cosine >= CLOSE, "the model's vectors are not those of Google's checkpoint (cosine {cosine:.6})");
        }
        Ok(())
    }
}

impl Model for Gemma {
    fn name(&self) -> &str {
        &self.name
    }

    fn vector(&self, task: Task, text: &str) -> Result<Made> {
        let begins = match task {
            Task::Query => SEARCH,
            Task::Document if is_titled(text) => "",
            Task::Document => UNTITLED,
        };
        let (pieces, is_cut) = self.tokens.of(&format!("{begins}{text}"), MOST_TOKENS);
        let tokens = pieces.len();
        let texts = |of: Vec<i64>| Tensor::from_array(([1, tokens], of));
        // Nothing of the model's other kinds: it takes pictures, films and sounds too.
        let none = || Tensor::from_array(([0_usize, 512], Vec::<f32>::new()));
        let inputs = ort::inputs! {
            "input_ids" => texts(pieces.into_iter().map(i64::from).collect())?,
            "attention_mask" => texts(vec![1; tokens])?,
            "image_features" => none()?,
            "video_features" => none()?,
            "audio_features" => none()?,
        };
        let mut session = self.session.lock().unwrap_or_else(PoisonError::into_inner);
        let outputs = session.run(inputs)?;
        let (_, vector) = outputs.get("sentence_embedding").context("the model gave no vector")?.try_extract_tensor::<f32>()?;
        ensure!(vector.len() == LENGTH, "the model gave a vector of {} numbers", vector.len());
        let length = vector.iter().map(|&number| f64::from(number).powi(2)).sum::<f64>().sqrt();
        ensure!(length.is_normal(), "the model gave no usable vector");
        Ok(Made { vector: vector.iter().map(|&number| (f64::from(number) / length) as f32).collect(), tokens, is_cut })
    }
}

fn failed(error: impl std::fmt::Display) -> anyhow::Error {
    anyhow!("the ONNX Runtime: {error}")
}

/// `title: <title> | text: ...`
fn is_titled(text: &str) -> bool {
    let title = text.strip_prefix("title: ").and_then(|rest| rest.split_once(" | text: ")).map(|(title, _)| title);
    title.is_some_and(|title| !title.contains(['\n', '|']) && (1..=200).contains(&title.chars().count()))
}

/// As many as there are processors that it may use, by the container's limit too, and at most 8: more would only wait for
/// each other.
fn threads() -> usize {
    available_parallelism().map_or(1, usize::from).min(8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_with_a_title_has_the_models_form() {
        assert!(is_titled("title: Weather | text: rain"));
        assert!(is_titled(&format!("title: {} | text: ", "é".repeat(200))));
        for text in ["title:  | text", "title: | text: rain", "title: a | b | text: rain", "title: a\nb | text: rain", " title: Weather | text: rain", "rain"] {
            assert!(!is_titled(text), "{text}");
        }
        assert!(!is_titled(&format!("title: {} | text: ", "e".repeat(201))));
    }
}
