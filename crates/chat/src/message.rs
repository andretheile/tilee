use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_channels::Channel;
use tilee_kit::Time;
use tilee_kit::secrets::random;
use tilee_rules::names::TileName;
use tilee_rules::passed_files::ATTACHED_PER_MESSAGE;
use tilee_rules::said::{HUB, Part, Said, Sentence};
use tilee_rules::secrets::SecretName;
use tilee_rules::settings_pages::SettingsPage;
use tilee_rules::text::{code_points, is_control_or_bidi, trim, units};

use crate::conversation::Conversation;
use crate::files::Preview;
use crate::given::FileShown;
use crate::going::ANSWER;
use crate::run::{RoutineRef, Run};
use crate::tiles::{Changed, ChangedShown, ProposedFor};

/// How many of each stand under an answer at most: tiles, ideas, or what the person would likely say next.
pub(crate) const UNDER: usize = 3;
/// How long a sentence about an idea may be.
const SENTENCE: usize = 300;
/// How long a name may be that somebody else gave.
const NAME: usize = 400;
/// How long a suggestion for the builder may be, as a person counts.
pub(crate) const REQUEST: usize = 2000;
/// The same of what the person would likely say next.
const NEXT: usize = 80;

/// Something said in a conversation, as it is kept and as a page gets it.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    /// One in an archive has none, and gets another here.
    #[serde(default = "new_id")]
    #[schemars(description = "")]
    pub id: String,
    pub conversation: Conversation,
    pub role: Role,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<Notice>,
    pub text: String,
    /// The code of `text`, where it is the hub's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text_said: Option<Said>,
    pub at: Time,
    /// The run it started, or that it is about.
    pub run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routine: Option<RoutineRef>,
    /// What a person's message came by, when it was not typed on the board.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<Channel>,
    /// The name of the app that a person's message came through.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// How a person said it who did not type it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<Voice>,
    /// The files that a person sent with it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    /// Those that its text names, which an agent gave. They are looked up whenever it is shown.
    #[serde(skip)]
    pub files: Vec<FileShown>,
    /// The model that answered, where the agent says it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    /// What the person could write now, on the hub's own greeting.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    suggestions: Vec<String>,
    /// Their codes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    suggestions_said: Vec<Said>,
    #[serde(flatten)]
    pub under: Under,
}

/// A file that goes with a message. What it holds is with the hub until the workspace has it.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "ChatAttachment")]
pub(crate) struct Attachment {
    pub id: String,
    pub name: String,
    pub size: u64,
    /// As the browser named it.
    #[serde(rename = "type")]
    pub kind: String,
    /// A small picture of it, which the page made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

/// Somebody spoke a message, and gets the answer so.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "SpokenMessage")]
pub(crate) enum Voice {
    /// They read it.
    Read,
    /// Their device reads it to them.
    Aloud,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ChatRole")]
pub(crate) enum Role {
    User,
    Agent,
    Notice,
}

/// What stands under an agent's answer besides its text.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Under {
    /// What the assistant proposes for the builder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<Suggestion>,
    /// The ideas of the gallery that the builder offers instead of building.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub offers: Vec<OfferCard>,
    /// The tiles whose copy for others the builder made or changed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub prepared: Vec<TileName>,
    /// The tiles that the builder changed while they were in the gallery, without those of `prepared`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changed_offered: Vec<TileName>,
    /// The tiles that it made one of with their newer version, for the person to see.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub merged: Vec<TileName>,
    /// The tiles whose instructions for the assistant the builder changed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub playbooks: Vec<TileName>,
    /// The looks of the person's own that it made or changed, for them to try.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub looks: Vec<TileName>,
    /// The tiles whose contents it changed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schemars(with = "Vec<ChangedShown>")]
    pub contents: Vec<Changed>,
    /// The new contents that it proposed, one for each tile.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub proposed: Vec<ProposedFor>,
    /// The run proposes a change of settings (`settings::proposal`), which is found by the run.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub settings: bool,
    /// The names of the keys that the person is asked to type.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keys: Vec<SecretName>,
    /// The pages of the settings that it hands over.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pages: Vec<SettingsPage>,
    /// What the person would likely say next, each a message as it stands.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub next: Vec<String>,
    /// The builder's conversation has grown long, so that a new one would be faster.
    #[serde(default, rename = "long", skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub is_long: bool,
}

#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub(crate) struct Suggestion {
    pub request: String,
}

/// An idea of the gallery with a sentence of the builder's on how well it fits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct OfferCard {
    pub entry: String,
    pub sentence: String,
}

impl OfferCard {
    /// Whether it can be of a library, by its form alone: it stands in addresses.
    fn is_right(&self) -> bool {
        let Self { entry, sentence } = self;
        let is_of_one = entry.split_once('_').is_some_and(|(kind, name)| matches!(kind, "le" | "st" | "gi") && !name.is_empty());
        is_of_one && entry.len() <= 64 && entry.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte)) && units(sentence) <= SENTENCE
    }
}

/// What a notice of the hub's in a conversation is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
#[schemars(rename = "ChatNotice")]
pub enum Notice {
    /// A new conversation begins here.
    Conversation,
    /// What came of a command that the hub answers itself.
    Command,
    /// The run ended before its answer, because somebody wanted it so.
    Cancelled,
    Failed,
    /// It did not begin, as its agent may not now.
    Unavailable,
    /// Its agent is signed out.
    Auth,
    /// The agent is signed in again.
    SignedIn,
    /// Another agent answers now, as the one before was signed out.
    Agent,
    /// It had another level of internet than was chosen.
    Internet,
    /// Its agent did not take the model or the thinking level that was chosen.
    Model,
    /// Files that came with a message did not go with it, as they had waited too long.
    Attachment,
    /// The assistant changed what it may not, which was put back.
    Reverted,
    /// It proposes a routine, or a change of one.
    Routine,
    Welcome,
    Workspace,
    /// Something did not reach the person on a channel.
    Channel,
    /// What an assistant told them there by itself.
    Told,
}

impl Message {
    /// `run` answers it, or the hub itself does.
    pub(crate) fn by_person(conversation: Conversation, text: String, run: Option<String>, now: Time) -> Self {
        Self { run, ..Self::of(Role::User, conversation, Sentence::plain(text), now) }
    }

    pub fn notice(conversation: Conversation, about: Notice, sentence: Sentence, now: Time) -> Self {
        Self { notice: Some(about), ..Self::of(Role::Notice, conversation, sentence, now) }
    }

    /// The same, about something that a run said on a channel, or that did not go there.
    pub fn on(self, channel: Channel, run: Option<String>) -> Self {
        Self { channel: Some(channel), run, ..self }
    }

    /// The same, about a run, in its conversation.
    pub fn about(run: &Run, about: Notice, sentence: Sentence, now: Time) -> Self {
        Self { run: Some(run.id.clone()), routine: run.routine.clone(), ..Self::notice(run.conversation.clone(), about, sentence, now) }
    }

    /// What the run's agent answers, or the hub in its place.
    pub fn answer(run: &Run, words: Sentence, under: Under, model: Option<String>, now: Time) -> Self {
        Self { run: Some(run.id.clone()), routine: run.routine.clone(), under, model, ..Self::of(Role::Agent, run.conversation.clone(), words, now) }
    }

    fn of(role: Role, conversation: Conversation, words: Sentence, now: Time) -> Self {
        Self {
            id: new_id(),
            conversation,
            role,
            notice: None,
            text: words.text,
            text_said: words.said,
            at: now,
            run: None,
            routine: None,
            channel: None,
            app: None,
            voice: None,
            attachments: Vec::new(),
            files: Vec::new(),
            model: None,
            suggestions: Vec::new(),
            suggestions_said: Vec::new(),
            under: Under::default(),
        }
    }

    /// Why no hub has written it, for one from outside: there is something in it that is longer or more than it gets
    /// here, or that a page could not show safely.
    pub fn is_right(&self) -> Result<(), &'static str> {
        let Self { text, text_said, routine, app, attachments, model, suggestions, suggestions_said, under, .. } = self;
        let Under { suggestion, offers, prepared, changed_offered, merged, playbooks, looks, contents: _, proposed: _, settings: _, keys: _, pages: _, next, is_long: _ } = under;
        let is_short = |text: &Option<String>| text.as_deref().is_none_or(|text| units(text) <= NAME);
        let is_said = |said: &Said| Said::from_outside(&json!(said)).is_some();
        let is_file = |file: &Attachment| [&file.id, &file.name, &file.kind].into_iter().all(|text| units(text) <= NAME);
        let has_preview = |file: &Attachment| file.preview.clone().is_none_or(|preview| Preview::try_from(Value::from(preview)).is_ok());
        [
            (code_points(text) <= ANSWER, "its text is too long"),
            (text_said.iter().chain(suggestions_said).all(is_said), "it has what is not the code of a text"),
            (routine.as_ref().is_none_or(|routine| units(&routine.id) <= NAME && units(&routine.title) <= NAME), "its routine is none"),
            (is_short(app) && is_short(model), "it has a name that is too long"),
            (attachments.len() <= ATTACHED_PER_MESSAGE && attachments.iter().all(is_file), "it has a file that is none, or too many"),
            (attachments.iter().all(has_preview), "it has what is not a preview the page makes"),
            (suggestions.len().max(suggestions_said.len()) <= UNDER && suggestions.iter().all(|text| no_next_step(text).is_none()), "it suggests what nobody could write"),
            (suggestion.as_ref().is_none_or(|suggestion| code_points(&suggestion.request) <= REQUEST), "its suggestion for the builder is too long"),
            (offers.len() <= UNDER && offers.iter().all(OfferCard::is_right), "it offers what is not an entry of a library"),
            ([prepared, changed_offered, merged, playbooks, looks].iter().all(|names| names.len() <= UNDER), "it names too many tiles or looks"),
            (next.len() <= UNDER && next.iter().all(|text| no_next_step(text).is_none()), "it has what is not a next step"),
        ]
        .into_iter()
        .find_map(|(is_right, why)| (!is_right).then_some(Err(why)))
        .unwrap_or(Ok(()))
    }

    pub fn suggests<const N: usize>(&mut self, what: [Sentence; N]) {
        let (texts, codes): (Vec<_>, Vec<_>) = what.into_iter().map(|sentence| (sentence.text, sentence.said)).unzip();
        (self.suggestions, self.suggestions_said) = (texts, codes.into_iter().flatten().collect());
    }
}

/// Of several sentences that are alike, the one whose code ends in `which`.
pub(crate) fn one_of<const N: usize>(code: &str, which: &str, values: [(&str, Part); N]) -> Sentence {
    HUB.code(&format!("{code}.{which}")).expect("there is one for each").say(values)
}

/// Why a page could not have the person send this text with one touch.
pub(crate) fn no_next_step(text: &str) -> Option<String> {
    if trim(text) != text || text.is_empty() {
        Some("a suggestion is one line of text, without spaces around it".into())
    } else if code_points(text) > NEXT {
        Some(format!("a suggestion has at most {NEXT} characters"))
    } else if text.contains(is_control_or_bidi) {
        Some("a suggestion may not hold a line break, a control character or one that changes the direction of text".into())
    } else {
        None
    }
}

fn new_id() -> String {
    format!("msg_{}", random::<12>())
}
