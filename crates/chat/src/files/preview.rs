use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;
use tilee_kit::Refusal;
use tilee_rules::passed_files::PREVIEW_MAX_CHARS;

/// A small picture of a picture that a person attaches. The page draws it, so it is a PNG, a JPEG or a WebP and nothing
/// else, whatever else a picture may be.
#[derive(Clone, Debug)]
pub(crate) struct Preview(String);

pub(super) fn wrong() -> Refusal {
    Refusal::invalid("invalid_preview", "a preview is a PNG, JPEG or WebP data URL of at most 64 KB, of a picture")
}

impl TryFrom<Value> for Preview {
    type Error = Refusal;

    fn try_from(sent: Value) -> Result<Self, Refusal> {
        match sent {
            Value::String(url) if url.len() <= PREVIEW_MAX_CHARS && is_picture(&url) => Ok(Self(url)),
            _ => Err(wrong()),
        }
    }
}

impl From<Preview> for String {
    fn from(Preview(url): Preview) -> Self {
        url
    }
}

/// Whether it is a `data:` address of one of the three, whose bytes begin as that does.
fn is_picture(url: &str) -> bool {
    let Some((kind, bytes)) = url.strip_prefix("data:image/").and_then(|url| url.split_once(";base64,")) else { return false };
    let Ok(bytes) = STANDARD.decode(bytes) else { return false };
    match kind {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    }
}
