//! The models that the person at this computer has already, in a program of theirs such as Ollama. Nothing of that program
//! is started, stopped or changed: it is found at the address that it has when nobody chose another one, asked which models
//! it has, and asked for the answers.

use std::fmt;
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_net::{Ask, Net, StatusCode, Url};
use tilee_rules::agents::ServedName;
use tokio::time::sleep;

use crate::engine::Asker;

/// An agent is told some 15,000 tokens before anything is asked of it.
const CONTEXT_LEAST: u64 = 32_768;
/// The program is on this computer, and says at once what it has.
const WITHIN: Duration = Duration::from_secs(5);
const SAID: usize = 4 * 1024 * 1024;
/// How often it is asked whether it is there still, and how often it may miss that.
const LOOKS: Duration = Duration::from_secs(5);
const MISSES: u32 = 3;

/// A program that has models.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Program {
    Ollama,
    LmStudio,
    Vllm,
    LlamaCpp,
}

/// One of its models.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Own {
    pub program: Program,
    pub model: ServedName,
}

/// The programs of this computer.
#[derive(Clone)]
pub struct Programs {
    net: Net,
    at: Vec<(Program, Url)>,
}

/// What a program says of one of its models.
struct Has {
    model: ServedName,
    /// How many tokens a conversation and its next answer have together. Ollama and LM Studio know it once the model is
    /// loaded.
    context: Option<u64>,
}

impl fmt::Display for Program {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Ollama => "Ollama",
            Self::LmStudio => "LM Studio",
            Self::Vllm => "vLLM",
            Self::LlamaCpp => "llama.cpp",
        })
    }
}

impl Program {
    /// How somebody gives a model of it a larger context.
    fn enlarges(self) -> &'static str {
        match self {
            Self::Ollama => "Raise \"Context length\" in the settings of Ollama's app, or start Ollama with OLLAMA_CONTEXT_LENGTH=65536",
            Self::LmStudio => "In LM Studio, open the settings of this model under \"My Models\", raise \"Context Length\", and unload the model if it is loaded",
            Self::Vllm => "Start vLLM with a larger --max-model-len",
            Self::LlamaCpp => "Start llama.cpp with --ctx-size 65536 --parallel 1",
        }
    }

    /// How many short questions it answers at the same time as a long one, without being told to. Ollama and llama.cpp answer one
    /// after the other then, and LM Studio says nothing of it.
    pub fn beside(self) -> u8 {
        u8::from(self == Self::Vllm)
    }

    /// Where it says which models it has.
    fn lists(self) -> &'static str {
        match self {
            Self::Ollama => "api/tags",
            Self::LmStudio => "api/v1/models",
            Self::Vllm | Self::LlamaCpp => "v1/models",
        }
    }

    /// Where it says how it has those that are loaded.
    fn lists_loaded(self) -> &'static str {
        if self == Self::Ollama { "api/ps" } else { self.lists() }
    }

    /// Its models that an agent can work with: those that write and call tools, and run on this computer.
    fn has(self, said: &Value) -> Vec<Has> {
        let list = |name: &str| said[name].as_array().map(Vec::as_slice).unwrap_or_default().iter();
        let has = |name: &Value, context: &Value| Some(Has { model: name.as_str()?.to_owned().try_into().ok()?, context: context.as_u64() });
        match self {
            // One of Ollama's own computers has a "remote_host": what somebody writes here would go there.
            Self::Ollama => {
                let is_here = |model: &&Value| model["remote_host"].as_str().is_none_or(str::is_empty);
                let calls = |model: &&Value| model["capabilities"].as_array().is_none_or(|can| can.iter().any(|can| can == "tools"));
                list("models").filter(is_here).filter(calls).filter_map(|model| has(&model["name"], &model["context_length"])).collect()
            }
            Self::LmStudio => {
                let calls = |model: &&Value| model["type"] == "llm" && model["capabilities"]["trained_for_tool_use"] != false;
                list("models").filter(calls).filter_map(|model| has(&model["key"], &model["loaded_instances"][0]["config"]["context_length"])).collect()
            }
            // Other programs may be at the same address, and answer the same question.
            Self::Vllm => list("data").filter(|model| model["owned_by"] == "vllm").filter_map(|model| has(&model["id"], &model["max_model_len"])).collect(),
            // It has one, is asked for it by any name, and calls it by its file.
            Self::LlamaCpp => {
                let file = |id: &Value| Some(json!(id.as_str()?.rsplit(['/', '\\']).next()?.trim_end_matches(".gguf")));
                list("data").filter(|model| model["owned_by"] == "llamacpp").filter_map(|model| has(&file(&model["id"])?, &model["meta"]["n_ctx"])).collect()
            }
        }
    }
}

impl Programs {
    pub fn of_this_computer(net: &Net) -> Self {
        let at = [(Program::Ollama, 11434), (Program::LmStudio, 1234), (Program::Vllm, 8000), (Program::LlamaCpp, 8080)];
        Self::at(net, at.map(|(program, port)| (program, format!("http://127.0.0.1:{port}/").parse().expect("this is an address"))))
    }

    pub fn at(net: &Net, at: impl IntoIterator<Item = (Program, Url)>) -> Self {
        Self { net: net.clone(), at: at.into_iter().collect() }
    }

    /// All models that an agent can work with, of the programs that run now.
    pub async fn models(&self) -> Vec<Own> {
        let mut all = Vec::new();
        for (program, _) in &self.at {
            let has = self.says(*program, program.lists()).await.unwrap_or_default();
            all.extend(has.into_iter().map(|Has { model, .. }| Own { program: *program, model }));
        }
        all
    }

    /// Has the program load the model and answer a first question, with a tool as an agent has them. Whom to ask from now on,
    /// and how many tokens a conversation and its next answer have together.
    pub async fn loads(&self, Own { program, model }: &Own) -> Result<(Asker, u32)> {
        let asker = Asker::new(&self.net, self.of(*program)?.clone(), None);
        let tool = json!({ "type": "function", "function": { "name": "look", "description": "Looks at the time.", "parameters": { "type": "object", "properties": {} } } });
        let asked = json!({ "model": model, "messages": [{ "role": "user", "content": "Say hello." }], "tools": [tool], "tool_choice": "auto", "max_tokens": 16 });
        let name = &**model;
        let answer = asker.ask(asked.to_string()).await.with_context(|| format!("{program} does not answer"))?;
        let (status, said) = (answer.status, answer.bytes(SAID).await?);
        if status != StatusCode::OK {
            let said: Value = serde_json::from_slice(&said).unwrap_or_default();
            let why = [&said["error"]["message"], &said["error"], &said["message"]].into_iter().find_map(Value::as_str).unwrap_or("it does not say why");
            bail!("{program} does not answer an agent with {name} (status {}: {})", status.as_u16(), why.trim().trim_end_matches('.'));
        }
        let has = self.says(*program, program.lists_loaded()).await?.into_iter().find(|has| has.model == *model);
        let context = has.and_then(|has| has.context).with_context(|| format!("{program} does not say how long a conversation with {name} may be; a newer version may"))?;
        if context < CONTEXT_LEAST {
            bail!("a conversation with {name} may have {context} tokens in {program}, and an agent needs {CONTEXT_LEAST} or more. {}", program.enlarges());
        }
        Ok((asker, u32::try_from(context).unwrap_or(u32::MAX)))
    }

    /// Waits until the program is there no longer, or has the model no longer.
    pub async fn loses(&self, own: &Own) {
        let mut misses = 0;
        while misses < MISSES {
            sleep(LOOKS).await;
            misses = if self.models().await.contains(own) { 0 } else { misses + 1 };
        }
    }

    fn of(&self, program: Program) -> Result<&Url> {
        self.at.iter().find_map(|(at, url)| (*at == program).then_some(url)).with_context(|| format!("{program} is not on this computer"))
    }

    async fn says(&self, program: Program, path: &str) -> Result<Vec<Has>> {
        let mut at = self.of(program)?.clone();
        at.set_path(path);
        let answer = self.net.ask_configured(Ask::get(at), WITHIN).await?;
        Ok(program.has(&serde_json::from_slice(&answer.bytes(SAID).await?)?))
    }
}
