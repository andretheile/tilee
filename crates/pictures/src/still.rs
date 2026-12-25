//! Pictures of one frame: PNG and JPEG, and what they have in common with a WebP of one.

use std::io::Cursor;

use image::codecs::png::{CompressionType, FilterType, PngDecoder, PngEncoder};
use image::metadata::Orientation;
use image::{DynamicImage, GrayImage, ImageDecoder, Limits, RgbImage};
use jpeg_encoder::{ColorType, Encoder, SamplingFactor};
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};
use zune_core::bytestream::ZCursor;
use zune_core::colorspace::ColorSpace;
use zune_core::options::DecoderOptions;
use zune_jpeg::JpegDecoder;

use crate::{Bounds, Drawn, Refusal, Result, invalid};

const JPEG_QUALITY: u8 = 90;

pub fn png(given: &[u8], bounds: &Bounds) -> Result<Drawn> {
    // The bounds are the limit. The decoder's own would refuse a picture for how it stores its pixels.
    let mut decoder = PngDecoder::with_limits(Cursor::new(given), Limits::no_limits()).map_err(invalid)?;
    let (width, height) = decoder.dimensions();
    bounds.check(width, height, 1)?;
    let profile = decoder.icc_profile().map_err(invalid)?;
    let orientation = decoder.orientation().map_err(invalid)?;
    let picture = eight_bits(DynamicImage::from_decoder(decoder).map_err(invalid)?);
    let picture = upright_in_srgb(picture, orientation, profile.as_deref());
    let mut bytes = Vec::new();
    let encoder = PngEncoder::new_with_quality(&mut bytes, CompressionType::Fast, FilterType::Adaptive);
    picture.write_with_encoder(encoder).map_err(invalid)?;
    Ok(drawn(&picture, bytes))
}

pub fn jpeg(given: &[u8], bounds: &Bounds) -> Result<Drawn> {
    let options = DecoderOptions::default().set_strict_mode(true).set_max_width(usize::MAX).set_max_height(usize::MAX);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(given), options);
    decoder.decode_headers().map_err(invalid)?;
    let info = decoder.info().ok_or(Refusal::Invalid)?;
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    bounds.check(width, height, 1)?;
    let grey = decoder.input_colorspace() == Some(ColorSpace::Luma);
    decoder.set_options(options.jpeg_set_out_colorspace(if grey { ColorSpace::Luma } else { ColorSpace::RGB }));
    let pixels = decoder.decode().map_err(invalid)?;
    let picture =
        if grey { GrayImage::from_raw(width, height, pixels).map(DynamicImage::ImageLuma8) } else { RgbImage::from_raw(width, height, pixels).map(DynamicImage::ImageRgb8) };
    let orientation = decoder.exif().and_then(|exif| Orientation::from_exif_chunk(exif)).unwrap_or(Orientation::NoTransforms);
    let picture = upright_in_srgb(picture.ok_or(Refusal::Invalid)?, orientation, decoder.icc_profile().as_deref());

    let mut bytes = Vec::new();
    let mut encoder = Encoder::new(&mut bytes, JPEG_QUALITY);
    encoder.set_sampling_factor(SamplingFactor::F_2_2);
    // A side of a JPEG has at most 65,535 pixels, before and after it is turned.
    let side = |length: u32| u16::try_from(length).map_err(invalid);
    let colours = if grey { ColorType::Luma } else { ColorType::Rgb };
    encoder.encode(picture.as_bytes(), side(picture.width())?, side(picture.height())?, colours).map_err(invalid)?;
    Ok(drawn(&picture, bytes))
}

pub fn drawn(picture: &DynamicImage, bytes: Vec<u8>) -> Drawn {
    Drawn { width: picture.width(), height: picture.height(), frames: 1, bytes }
}

fn eight_bits(picture: DynamicImage) -> DynamicImage {
    match picture {
        DynamicImage::ImageLuma16(_) => picture.into_luma8().into(),
        DynamicImage::ImageLumaA16(_) => picture.into_luma_alpha8().into(),
        DynamicImage::ImageRgb16(_) => picture.into_rgb8().into(),
        DynamicImage::ImageRgba16(_) => picture.into_rgba8().into(),
        eight => eight,
    }
}

/// The picture as it is meant to be seen, without what said so beside its pixels.
pub(crate) fn upright_in_srgb(mut picture: DynamicImage, orientation: Orientation, profile: Option<&[u8]>) -> DynamicImage {
    picture.apply_orientation(orientation);
    match profile.map(|profile| in_srgb(&picture, profile)) {
        Some(Some(picture)) => picture,
        _ => picture,
    }
}

/// The picture's colours in sRGB; `None` when the profile is not one of RGB, or none that can be read. The
/// colours then stay what they are, as in every program that does not know profiles.
fn in_srgb(picture: &DynamicImage, profile: &[u8]) -> Option<DynamicImage> {
    let layout = match picture {
        DynamicImage::ImageRgb8(_) => Layout::Rgb,
        DynamicImage::ImageRgba8(_) => Layout::Rgba,
        _ => return None,
    };
    let profile = ColorProfile::new_from_slice(profile).ok()?;
    if profile.color_space != DataColorSpace::Rgb {
        return None;
    }
    let transform = profile.create_transform_8bit(layout, &ColorProfile::new_srgb(), layout, TransformOptions::default()).ok()?;
    let mut converted = vec![0; picture.as_bytes().len()];
    let row = picture.width() as usize * layout.channels();
    for (from, to) in picture.as_bytes().chunks_exact(row).zip(converted.chunks_exact_mut(row)) {
        transform.transform(from, to).ok()?;
    }
    let (width, height) = (picture.width(), picture.height());
    match layout {
        Layout::Rgb => image::RgbImage::from_raw(width, height, converted).map(DynamicImage::ImageRgb8),
        _ => image::RgbaImage::from_raw(width, height, converted).map(DynamicImage::ImageRgba8),
    }
}
