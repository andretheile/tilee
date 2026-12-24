//! WebP, still and animated.

use std::io::Cursor;

use image::metadata::Orientation;
use image::{DynamicImage, RgbImage, RgbaImage};
use image_webp::{LoopCount, WebPDecoder};

use crate::animation::{Animation, HAS_ALPHA, HAS_FRAMES};
use crate::still::{drawn, upright_in_srgb};
use crate::{Bounds, Drawn, Refusal, Result, invalid};

/// Which quality libwebp aims at, and how hard it tries, from 0 to 6.
#[derive(Clone, Copy)]
pub struct Effort {
    pub quality: f32,
    pub method: i32,
}

/// With less, libwebp cannot encode the largest pictures at this quality.
const STILL: Effort = Effort { quality: 90.0, method: 2 };

pub fn draw(given: &[u8], bounds: &Bounds) -> Result<Drawn> {
    let mut given = given.to_vec();
    // Where no frame has painted yet an animation is clear, and its header need not say that it has any such
    // place. The decoder would paint it black.
    if given.get(12..16) == Some(b"VP8X") && given.get(20).is_some_and(|flags| flags & HAS_FRAMES != 0) {
        given[20] |= HAS_ALPHA;
    }
    let mut decoder = WebPDecoder::new(Cursor::new(&given)).map_err(invalid)?;
    let (width, height) = decoder.dimensions();
    let frames = if decoder.is_animated() { u64::from(decoder.num_frames()) } else { 1 };
    bounds.check(width, height, frames)?;
    let mut pixels = vec![0; decoder.output_buffer_size().ok_or(Refusal::Invalid)?];

    if frames > 1 {
        let times = match decoder.loop_count() {
            LoopCount::Forever => 0,
            LoopCount::Times(times) => times.get(),
        };
        let mut animation = Animation::new(width, height, times);
        for _ in 0..frames {
            let shown = decoder.read_frame(&mut pixels).map_err(invalid)?;
            animation.add(picture(width, height, pixels.clone(), decoder.has_alpha())?.into_rgba8(), shown)?;
        }
        return Ok(Drawn { width, height, frames, bytes: animation.end()? });
    }

    decoder.read_image(&mut pixels).map_err(invalid)?;
    let profile = decoder.icc_profile().map_err(invalid)?;
    let exif = decoder.exif_metadata().map_err(invalid)?;
    let orientation = exif.and_then(|exif| Orientation::from_exif_chunk(&exif)).unwrap_or(Orientation::NoTransforms);
    let picture = upright_in_srgb(picture(width, height, pixels, decoder.has_alpha())?, orientation, profile.as_deref());
    let bytes = encode(&picture, STILL)?;
    Ok(drawn(&picture, bytes))
}

fn picture(width: u32, height: u32, pixels: Vec<u8>, alpha: bool) -> Result<DynamicImage> {
    let picture =
        if alpha { RgbaImage::from_raw(width, height, pixels).map(DynamicImage::ImageRgba8) } else { RgbImage::from_raw(width, height, pixels).map(DynamicImage::ImageRgb8) };
    picture.ok_or(Refusal::Invalid)
}

/// A WebP file of one picture in RGB or RGBA.
pub fn encode(picture: &DynamicImage, effort: Effort) -> Result<Vec<u8>> {
    let mut config = webp::WebPConfig::new().map_err(invalid)?;
    config.quality = effort.quality;
    config.method = effort.method;
    let layout = if picture.color().has_alpha() { webp::PixelLayout::Rgba } else { webp::PixelLayout::Rgb };
    let encoder = webp::Encoder::new(picture.as_bytes(), layout, picture.width(), picture.height());
    Ok(encoder.encode_advanced(&config).map_err(invalid)?.to_vec())
}
