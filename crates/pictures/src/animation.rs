//! Writes an animated WebP frame by frame, so that never more than two of them are in memory. A frame
//! holds the smallest part of the picture that changed.

use image::{DynamicImage, RgbaImage, imageops};

use crate::webp::{Effort, encode};
use crate::{Refusal, Result, invalid};

/// Quick, for the many frames an animation may have.
const FRAME: Effort = Effort { quality: 80.0, method: 0 };
/// What a file's header says of it.
pub(crate) const HAS_ALPHA: u8 = 1 << 4;
pub(crate) const HAS_FRAMES: u8 = 1 << 1;
/// The frame takes the place of what is there, and is not laid over it.
const REPLACES: u8 = 1 << 1;

pub struct Animation {
    before: Option<RgbaImage>,
    chunks: Vec<u8>,
}

struct Part {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

impl Animation {
    /// `times` is how often it plays; 0 is for ever.
    pub fn new(width: u32, height: u32, times: u16) -> Self {
        let mut chunks = Vec::new();
        chunk(&mut chunks, *b"VP8X", &[&[HAS_ALPHA | HAS_FRAMES, 0, 0, 0], &three(width - 1), &three(height - 1)]);
        chunk(&mut chunks, *b"ANIM", &[&[0; 4], &times.to_le_bytes()]);
        Self { before: None, chunks }
    }

    /// Adds the whole picture as it is for the next `shown` milliseconds.
    pub fn add(&mut self, picture: RgbaImage, shown: u32) -> Result<()> {
        let part = match &self.before {
            Some(before) => changed(before, &picture),
            None => Part { x: 0, y: 0, width: picture.width(), height: picture.height() },
        };
        let cut = imageops::crop_imm(&picture, part.x, part.y, part.width, part.height).to_image();
        let file = encode(&DynamicImage::ImageRgba8(cut), FRAME)?;
        let position = [three(part.x / 2), three(part.y / 2), three(part.width - 1), three(part.height - 1), three(shown)].concat();
        chunk(&mut self.chunks, *b"ANMF", &[&position, &[REPLACES], &pixels(&file).ok_or(Refusal::Invalid)?]);
        self.before = Some(picture);
        Ok(())
    }

    pub fn end(self) -> Result<Vec<u8>> {
        let length = u32::try_from(self.chunks.len() + 4).map_err(invalid)?;
        Ok([b"RIFF", &length.to_le_bytes()[..], b"WEBP", &self.chunks].concat())
    }
}

/// The smallest part that has every pixel that changed. It begins at an even place, as the format wants it,
/// and is never empty.
fn changed(before: &RgbaImage, after: &RgbaImage) -> Part {
    let (mut left, mut top, mut right, mut bottom) = (u32::MAX, u32::MAX, 0, 0);
    let row = after.width() as usize * 4;
    for (y, (old, new)) in (0..).zip(before.as_raw().chunks_exact(row).zip(after.as_raw().chunks_exact(row))) {
        if old == new {
            continue;
        }
        let differs = |x: &usize| old[*x..*x + 4] != new[*x..*x + 4];
        let first = (0..row).step_by(4).find(differs).map_or(0, |x| x / 4);
        let last = (0..row).step_by(4).rfind(differs).map_or(0, |x| x / 4);
        left = left.min(first as u32);
        right = right.max(last as u32 + 1);
        top = top.min(y);
        bottom = y + 1;
    }
    if bottom == 0 {
        return Part { x: 0, y: 0, width: 1, height: 1 };
    }
    let (x, y) = (left & !1, top & !1);
    Part { x, y, width: right - x, height: bottom - y }
}

/// Of a WebP file of one picture, the chunks with its pixels: `VP8 `, `VP8L`, and `ALPH` before the first.
fn pixels(file: &[u8]) -> Option<Vec<u8>> {
    let mut found = Vec::new();
    let mut rest = file.get(12..)?;
    while !rest.is_empty() {
        let length = u32::from_le_bytes(*rest.get(4..)?.first_chunk()?) as usize;
        let (whole, next) = rest.split_at_checked((8 + length).next_multiple_of(2))?;
        if matches!(&whole[..4], b"VP8 " | b"VP8L" | b"ALPH") {
            found.extend_from_slice(whole);
        }
        rest = next;
    }
    Some(found)
}

fn chunk(out: &mut Vec<u8>, name: [u8; 4], parts: &[&[u8]]) {
    let length = parts.iter().map(|part| part.len()).sum::<usize>();
    out.extend_from_slice(&name);
    out.extend_from_slice(&(length as u32).to_le_bytes());
    out.extend(parts.iter().copied().flatten());
    out.resize(out.len().next_multiple_of(2), 0);
}

/// A number in the format's three bytes.
fn three(number: u32) -> [u8; 3] {
    let [a, b, c, _] = number.min(0xff_ffff).to_le_bytes();
    [a, b, c]
}
