//! What an agent asks the model. Only what is known here is passed on: the program that has the model takes much more, some
//! of which has it do other things than answer, such as fetch a picture from an address or work without an end.

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tilee_kit::{Answer, Refusal};

/// A request in the form of OpenAI's chat completions. What else is in it is left out.
#[derive(Deserialize)]
pub(crate) struct Asked {
    messages: Vec<Message>,
    #[serde(default)]
    stream: bool,
    max_tokens: Option<u32>,
    /// Its newer name.
    max_completion_tokens: Option<u32>,
    tools: Option<Vec<Value>>,
    tool_choice: Option<Value>,
    parallel_tool_calls: Option<bool>,
    temperature: Option<f64>,
    top_p: Option<f64>,
    frequency_penalty: Option<f64>,
    presence_penalty: Option<f64>,
    seed: Option<i64>,
    stop: Option<Value>,
    reasoning_effort: Option<String>,
}

#[derive(Deserialize)]
struct Message {
    role: String,
    content: Option<Content>,
    name: Option<String>,
    tool_calls: Option<Vec<Value>>,
    tool_call_id: Option<String>,
    /// What the model thought before it said this, by the two names that there are for it.
    reasoning_content: Option<String>,
    reasoning: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Content {
    Text(String),
    Parts(Vec<Part>),
}

#[derive(Deserialize)]
struct Part {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    text: String,
}

impl Asked {
    /// What the program that has the model is asked: for the model `name`, and an answer of `most` tokens at most.
    pub fn of(self, name: &str, most: u32) -> Answer<Vec<u8>> {
        if !self.stream {
            return Err(Refusal::invalid("invalid_body", "the server's AI answers piece by piece alone: ask with \"stream\": true"));
        }
        let messages = self.messages.into_iter().map(Message::plain).collect::<Answer<Vec<_>>>()?;
        let answer = self.max_tokens.or(self.max_completion_tokens).map_or(most, |tokens| tokens.clamp(1, most));
        let mut body = json!({ "model": name, "messages": messages, "stream": true, "stream_options": { "include_usage": true }, "max_tokens": answer });
        let more = [
            ("tools", json!(self.tools)),
            ("tool_choice", json!(self.tool_choice)),
            ("parallel_tool_calls", json!(self.parallel_tool_calls)),
            ("temperature", json!(self.temperature)),
            ("top_p", json!(self.top_p)),
            ("frequency_penalty", json!(self.frequency_penalty)),
            ("presence_penalty", json!(self.presence_penalty)),
            ("seed", json!(self.seed)),
            ("stop", json!(self.stop)),
            ("reasoning_effort", json!(self.reasoning_effort)),
        ];
        for (name, value) in more.into_iter().filter(|(_, value)| !value.is_null()) {
            body[name] = value;
        }
        Ok(serde_json::to_vec(&body)?)
    }
}

impl Message {
    fn plain(self) -> Answer<Map<String, Value>> {
        let content = match self.content {
            None => Value::Null,
            Some(Content::Text(text)) => text.into(),
            Some(Content::Parts(parts)) if parts.iter().all(|part| part.kind == "text") => parts.into_iter().map(|part| json!({ "type": "text", "text": part.text })).collect(),
            Some(Content::Parts(_)) => return Err(Refusal::invalid("invalid_body", "the server's AI reads text alone")),
        };
        let mut plain = Map::from_iter([("role".to_owned(), self.role.into()), ("content".to_owned(), content)]);
        let more = [
            ("name", json!(self.name)),
            ("tool_calls", json!(self.tool_calls)),
            ("tool_call_id", json!(self.tool_call_id)),
            ("reasoning_content", json!(self.reasoning_content)),
            ("reasoning", json!(self.reasoning)),
        ];
        plain.extend(more.into_iter().filter(|(_, value)| !value.is_null()).map(|(name, value)| (name.to_owned(), value)));
        Ok(plain)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asks(asked: &Value) -> Result<Value, String> {
        let asked: Asked = serde_json::from_value(asked.clone()).map_err(|error| error.to_string())?;
        asked.of("m", 1000).map(|body| serde_json::from_slice(&body).unwrap()).map_err(|refusal| refusal.to_string())
    }

    #[test]
    fn what_an_agent_asks_arrives_and_nothing_beside() {
        let call = json!({ "id": "c", "type": "function", "function": { "name": "bash", "arguments": "{}" } });
        let messages = json!([
            { "role": "system", "content": "You are." },
            { "role": "user", "content": [{ "type": "text", "text": "Hello" }] },
            { "role": "assistant", "content": null, "tool_calls": [call], "reasoning_content": "Hm." },
            { "role": "tool", "tool_call_id": "c", "content": "done" },
        ]);
        let tools = json!([{ "type": "function", "function": { "name": "bash", "parameters": {} } }]);
        let mut asked = json!({ "model": "another", "messages": messages, "tools": tools, "tool_choice": "auto", "stream": true, "max_tokens": 200, "temperature": 0.5 });
        let expected = json!({
            "model": "m", "messages": messages, "tools": tools, "tool_choice": "auto", "stream": true, "stream_options": { "include_usage": true },
            "max_tokens": 200, "temperature": 0.5,
        });
        assert_eq!(asks(&asked), Ok(expected.clone()));
        // Whatever else the program would take.
        for (name, value) in [("n", json!(50)), ("grammar", json!("root ::= root")), ("id_slot", json!(3)), ("lora", json!([])), ("n_predict", json!(-1))] {
            asked[name] = value;
        }
        asked["messages"][0]["cache_control"] = json!({ "type": "ephemeral" });
        assert_eq!(asks(&asked), Ok(expected));
    }

    #[test]
    fn an_answer_has_an_end() {
        let tokens = |more: Value| {
            let mut asked = json!({ "messages": [{ "role": "user", "content": "x" }], "stream": true });
            asked.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            asks(&asked).unwrap()["max_tokens"].clone()
        };
        assert_eq!([json!({}), json!({ "max_tokens": 5000 }), json!({ "max_completion_tokens": 7 }), json!({ "max_tokens": 0 })].map(tokens), [1000, 1000, 7, 1]);
    }

    #[test]
    fn it_fetches_nothing_and_answers_in_pieces() {
        let picture = json!({ "type": "image_url", "image_url": { "url": "http://169.254.169.254/" } });
        let refused = asks(&json!({ "messages": [{ "role": "user", "content": [picture] }], "stream": true })).unwrap_err();
        assert!(refused.contains("reads text alone"), "{refused}");
        let refused = asks(&json!({ "messages": [{ "role": "user", "content": "x" }] })).unwrap_err();
        assert!(refused.contains("\"stream\": true"), "{refused}");
    }
}
