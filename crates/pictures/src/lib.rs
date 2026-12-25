//! Draws a picture anew. What somebody gives as a picture may be anything that starts like one, so none
//! of its bytes go on: it is decoded to its pixels, and they are encoded again, as the same kind of
//! picture. No comment, no profile, no EXIF and no file hidden behind the pixels comes through.
//!
//! A still picture is turned as its EXIF says, and its colours become those of sRGB, because what says so
//! goes with the rest.

mod animation;
mod gif;
mod still;
mod webp;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Png,
    Jpeg,
    Webp,
    Gif,
}

/// How large a picture may be. Looked at before its pixels are decoded.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    /// Pixels of one frame.
    pub frame_pixels: u64,
    pub frames: u64,
    /// Pixels of all frames together.
    pub total_pixels: u64,
    /// Bytes of the picture as it is encoded anew.
    pub bytes: u64,
}

/// A picture that was drawn anew.
#[derive(Debug)]
pub struct Drawn {
    pub width: u32,
    pub height: u32,
    pub frames: u64,
    pub bytes: Vec<u8>,
}

/// Why there is no picture; the numbers are what was found beyond a bound.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "refusal", content = "found", rename_all = "snake_case")]
pub enum Refusal {
    /// It cannot be read as what it starts as.
    Invalid,
    FramePixels(u64),
    Frames(u64),
    TotalPixels(u64),
    Size(u64),
}

pub type Result<T> = std::result::Result<T, Refusal>;

pub fn draw(kind: Kind, given: &[u8], bounds: &Bounds) -> Result<Drawn> {
    let drawn = match kind {
        Kind::Png => still::png(given, bounds),
        Kind::Jpeg => still::jpeg(given, bounds),
        Kind::Webp => webp::draw(given, bounds),
        Kind::Gif => gif::draw(given, bounds),
    }?;
    let bytes = drawn.bytes.len() as u64;
    if bytes > bounds.bytes { Err(Refusal::Size(bytes)) } else { Ok(drawn) }
}

impl Bounds {
    fn check(&self, width: u32, height: u32, frames: u64) -> Result<()> {
        let frame = u64::from(width) * u64::from(height);
        if frame == 0 || frames == 0 {
            return Err(Refusal::Invalid);
        }
        if frame > self.frame_pixels {
            return Err(Refusal::FramePixels(frame));
        }
        if frames > self.frames {
            return Err(Refusal::Frames(frames));
        }
        if frame * frames > self.total_pixels {
            return Err(Refusal::TotalPixels(frame * frames));
        }
        Ok(())
    }
}

/// Whatever a decoder has against a file, it is no picture.
fn invalid<E>(_: E) -> Refusal {
    Refusal::Invalid
}
