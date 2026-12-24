//! Pictures of each kind, made here, drawn anew and looked at again.

use std::borrow::Cow;
use std::io::Cursor;

use gif::{DecodeOptions, DisposalMethod, Frame, Repeat};
use image::codecs::png::PngDecoder;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
use image_webp::WebPDecoder;
use jpeg_encoder::{ColorType, Encoder};
use moxcms::ColorProfile;
use tilee_pictures::{Bounds, Drawn, Kind, Refusal, draw};
use zune_core::bytestream::ZCursor;
use zune_jpeg::JpegDecoder;

const BOUNDS: Bounds = Bounds { frame_pixels: 10_000, frames: 5, total_pixels: 20_000, bytes: 100_000 };
/// How far a colour may be from what it was, most at an edge: colours are kept for two by two pixels together.
const LOSSY: u8 = 50;
const HIDDEN: &[u8] = b"<script>alert(1)</script>";

/// Red on the left, blue on the right.
fn two_halves(width: u32, height: u32) -> RgbImage {
    RgbImage::from_fn(width, height, |x, _| if x < width / 2 { Rgb([200, 30, 40]) } else { Rgb([20, 60, 210]) })
}

fn png(picture: impl Into<DynamicImage>) -> Vec<u8> {
    let mut file = Cursor::new(Vec::new());
    picture.into().write_to(&mut file, ImageFormat::Png).unwrap();
    file.into_inner()
}

fn jpeg(picture: &RgbImage, with: impl FnOnce(&mut Encoder<&mut Vec<u8>>)) -> Vec<u8> {
    let mut file = Vec::new();
    let mut encoder = Encoder::new(&mut file, 95);
    with(&mut encoder);
    encoder.encode(picture, picture.width() as u16, picture.height() as u16, ColorType::Rgb).unwrap();
    file
}

fn webp(picture: &RgbaImage) -> Vec<u8> {
    webp::Encoder::from_rgba(picture, picture.width(), picture.height()).encode_lossless().to_vec()
}

fn animated_webp(frames: &[RgbaImage]) -> Vec<u8> {
    let mut config = webp::WebPConfig::new().unwrap();
    config.lossless = 1;
    let (width, height) = frames[0].dimensions();
    let mut encoder = webp::AnimEncoder::new(width, height, &config);
    encoder.set_loop_count(3);
    for (at, frame) in (0..).zip(frames) {
        encoder.add_frame(webp::AnimFrame::from_rgba(frame, width, height, at * 70));
    }
    encoder.encode().to_vec()
}

fn frame(palette: &[u8], pixels: &[u8], width: u16) -> Frame<'static> {
    Frame { width, height: pixels.len() as u16 / width, palette: Some(palette.to_vec()), buffer: Cow::Owned(pixels.to_vec()), ..Frame::default() }
}

fn gif(width: u16, height: u16, frames: &[Frame]) -> Vec<u8> {
    let mut encoder = gif::Encoder::new(Vec::new(), width, height, &[]).unwrap();
    encoder.set_repeat(Repeat::Finite(4)).unwrap();
    for frame in frames {
        encoder.write_frame(frame).unwrap();
    }
    encoder.into_inner().unwrap()
}

fn pixels_of(kind: Kind, file: &[u8]) -> DynamicImage {
    match kind {
        Kind::Png => DynamicImage::from_decoder(PngDecoder::new(Cursor::new(file)).unwrap()).unwrap(),
        Kind::Jpeg => {
            let mut decoder = JpegDecoder::new(ZCursor::new(file));
            let pixels = decoder.decode().unwrap();
            let info = decoder.info().unwrap();
            RgbImage::from_raw(info.width.into(), info.height.into(), pixels).unwrap().into()
        }
        Kind::Webp => {
            let mut decoder = WebPDecoder::new(Cursor::new(file)).unwrap();
            let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
            decoder.read_image(&mut pixels).unwrap();
            let (width, height) = decoder.dimensions();
            if decoder.has_alpha() { RgbaImage::from_raw(width, height, pixels).unwrap().into() } else { RgbImage::from_raw(width, height, pixels).unwrap().into() }
        }
        Kind::Gif => {
            let mut options = DecodeOptions::new();
            options.set_color_output(gif::ColorOutput::RGBA);
            let mut decoder = options.read_info(file).unwrap();
            let frame = decoder.read_next_frame().unwrap().unwrap();
            RgbaImage::from_raw(frame.width.into(), frame.height.into(), frame.buffer.to_vec()).unwrap().into()
        }
    }
}

fn close(a: &DynamicImage, b: &DynamicImage, most: u8) {
    let (a, b) = (a.to_rgba8(), b.to_rgba8());
    assert_eq!(a.dimensions(), b.dimensions());
    for (x, y, pixel) in a.enumerate_pixels() {
        let other = b.get_pixel(x, y);
        assert!(pixel.0.iter().zip(other.0).all(|(a, b)| a.abs_diff(b) <= most), "at {x}, {y}: {pixel:?} and {other:?}");
    }
}

fn holds(file: &[u8], text: &[u8]) -> bool {
    file.windows(text.len()).any(|part| part == text)
}

fn drawn(kind: Kind, given: &[u8]) -> Drawn {
    draw(kind, given, &BOUNDS).unwrap()
}

#[test]
fn only_the_pixels_come_through() {
    let picture = two_halves(32, 16);
    let hidden = [&png(picture.clone())[..], HIDDEN].concat();
    let commented = jpeg(&picture, |encoder| encoder.add_app_segment(9, HIDDEN.to_vec()).unwrap());
    let mut noted = webp(&DynamicImage::from(picture.clone()).into_rgba8());
    noted.extend([b"XMP ", &(HIDDEN.len() as u32 + 1).to_le_bytes()[..], HIDDEN, b" "].concat());
    let length = noted.len() as u32 - 8;
    noted[4..8].copy_from_slice(&length.to_le_bytes());
    let spelled = gif(2, 1, &[frame(&HIDDEN[..24], &[0, 1], 2)]);
    for (kind, given, most) in [(Kind::Png, hidden, 0), (Kind::Jpeg, commented, LOSSY), (Kind::Webp, noted, LOSSY), (Kind::Gif, spelled, 0)] {
        assert!(holds(&given, &HIDDEN[..24]), "{kind:?}");
        let anew = drawn(kind, &given);
        assert!(!holds(&anew.bytes, &HIDDEN[..8]), "{kind:?}");
        close(&pixels_of(kind, &given), &pixels_of(kind, &anew.bytes), most);
        assert_eq!((anew.width, anew.height, anew.frames), if kind == Kind::Gif { (2, 1, 1) } else { (32, 16, 1) });
    }
}

#[test]
fn what_only_starts_as_a_picture_is_none() {
    let picture = two_halves(32, 16);
    let files = [
        (Kind::Png, png(picture.clone())),
        (Kind::Jpeg, jpeg(&picture, |_| {})),
        (Kind::Webp, webp(&DynamicImage::from(picture).into_rgba8())),
        (Kind::Gif, gif(40, 10, &[frame(&[1, 2, 3, 4, 5, 6], &[0, 1].repeat(200), 40)])),
    ];
    for (kind, file) in files {
        assert_eq!(draw(kind, &file[..file.len() / 2], &BOUNDS).unwrap_err(), Refusal::Invalid, "half a {kind:?}");
        assert_eq!(draw(kind, &file[..12], &BOUNDS).unwrap_err(), Refusal::Invalid, "the start of a {kind:?}");
        assert_eq!(draw(kind, HIDDEN, &BOUNDS).unwrap_err(), Refusal::Invalid, "no {kind:?}");
    }
}

#[test]
fn every_bound_says_what_it_found() {
    let wide = two_halves(101, 100);
    let alpha = DynamicImage::from(wide.clone()).into_rgba8();
    let line = frame(&[0, 0, 0, 255, 255, 255], &[0; 101], 101);
    for (kind, given) in [(Kind::Png, png(wide.clone())), (Kind::Jpeg, jpeg(&wide, |_| {})), (Kind::Webp, webp(&alpha)), (Kind::Gif, gif(101, 100, &[line]))] {
        assert_eq!(draw(kind, &given, &BOUNDS).unwrap_err(), Refusal::FramePixels(10_100), "{kind:?}");
    }
    let dot = |colour: u8| frame(&[colour, 0, 0], &[0], 1);
    let dots: Vec<Frame> = (0..6).map(dot).collect();
    assert_eq!(draw(Kind::Gif, &gif(1, 1, &dots), &BOUNDS).unwrap_err(), Refusal::Frames(6));
    assert_eq!(draw(Kind::Gif, &gif(90, 90, &dots[..3]), &BOUNDS).unwrap_err(), Refusal::TotalPixels(24_300));
    let frames: Vec<RgbaImage> = (0..6).map(|n| RgbaImage::from_pixel(8, 8, Rgba([n * 40, 0, 0, 255]))).collect();
    assert_eq!(draw(Kind::Webp, &animated_webp(&frames), &BOUNDS).unwrap_err(), Refusal::Frames(6));
    let small = Bounds { bytes: 20, ..BOUNDS };
    assert!(matches!(draw(Kind::Png, &png(two_halves(8, 8)), &small).unwrap_err(), Refusal::Size(found) if found > 20));
}

#[test]
fn a_picture_is_turned_and_its_colours_are_those_of_srgb() {
    let picture = two_halves(32, 16);
    // An EXIF block in big-endian with one entry: orientation 6, a quarter to the right.
    let turned = [&b"MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0"[..]].concat();
    let anew = drawn(Kind::Jpeg, &jpeg(&picture, |encoder| encoder.add_exif_metadata(&turned).unwrap()));
    assert_eq!((anew.width, anew.height), (16, 32));
    close(&pixels_of(Kind::Jpeg, &anew.bytes), &DynamicImage::from(picture.clone()).rotate90(), LOSSY);

    let wide = ColorProfile::new_display_p3().encode().unwrap();
    let plain = pixels_of(Kind::Jpeg, &drawn(Kind::Jpeg, &jpeg(&picture, |_| {})).bytes).into_rgb8();
    let other = pixels_of(Kind::Jpeg, &drawn(Kind::Jpeg, &jpeg(&picture, |encoder| encoder.add_icc_profile(&wide).unwrap())).bytes).into_rgb8();
    let (plain, other) = (plain.get_pixel(2, 2), other.get_pixel(2, 2));
    assert!(other[0] > plain[0] + 8, "a red of Display P3 is a stronger one in sRGB: {other:?} from {plain:?}");
    let unreadable = drawn(Kind::Jpeg, &jpeg(&picture, |encoder| encoder.add_icc_profile(HIDDEN).unwrap()));
    close(&pixels_of(Kind::Jpeg, &unreadable.bytes), &picture.into(), LOSSY);
}

#[test]
fn pixels_of_every_form_are_kept() {
    let deep = image::ImageBuffer::<image::LumaA<u16>, _>::from_fn(9, 5, |x, y| image::LumaA([(x * 7000) as u16, (y * 13_000) as u16]));
    let deep = DynamicImage::ImageLumaA16(deep);
    close(&pixels_of(Kind::Png, &drawn(Kind::Png, &png(deep.clone())).bytes), &deep.into_luma_alpha8().into(), 0);
    let grey = image::GrayImage::from_fn(16, 16, |x, _| image::Luma([x as u8 * 16]));
    let mut file = Vec::new();
    Encoder::new(&mut file, 95).encode(&grey, 16, 16, ColorType::Luma).unwrap();
    let anew = drawn(Kind::Jpeg, &file);
    let mut decoder = JpegDecoder::new(ZCursor::new(&anew.bytes));
    decoder.decode_headers().unwrap();
    assert_eq!(decoder.info().unwrap().components, 1);
}

#[test]
fn an_animated_gif_loses_nothing() {
    let mut first = frame(&[9, 9, 9, 250, 0, 0, 0, 250, 0], &[1, 2, 1, 2, 1, 2, 1, 2], 4);
    first.delay = 12;
    first.dispose = DisposalMethod::Keep;
    let mut second = frame(&[0, 0, 0, 1, 1, 1, 0, 0, 250], &[2, 0, 0, 2], 2);
    second.transparent = Some(0);
    (second.left, second.top, second.delay, second.dispose) = (1, 0, 34, DisposalMethod::Previous);
    let anew = drawn(Kind::Gif, &gif(4, 2, &[first, second]));
    assert_eq!((anew.width, anew.height, anew.frames), (4, 2, 2));

    let mut options = DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::RGBA);
    let mut decoder = options.read_info(&anew.bytes[..]).unwrap();
    let frame = decoder.read_next_frame().unwrap().unwrap();
    assert_eq!((frame.left, frame.top, frame.delay, frame.dispose), (0, 0, 12, DisposalMethod::Keep));
    assert_eq!(*frame.buffer, [250, 0, 0, 255, 0, 250, 0, 255].repeat(4));
    let frame = decoder.read_next_frame().unwrap().unwrap();
    assert_eq!((frame.left, frame.top, frame.delay, frame.dispose), (1, 0, 34, DisposalMethod::Previous));
    assert_eq!(frame.buffer[..4], [0, 0, 250, 255]);
    assert_eq!(frame.buffer[7], 0, "clear stays clear");
    assert!(decoder.read_next_frame().unwrap().is_none());
    assert_eq!(decoder.repeat(), Repeat::Finite(4));
}

#[test]
fn an_animated_webp_keeps_its_frames_and_times() {
    let frames: Vec<RgbaImage> = (0..4)
        .map(|n| {
            RgbaImage::from_fn(40, 30, |x, y| match (x / 10, y / 10) {
                (place, 1) if place == n => Rgba([20, 200, 60, 255]),
                (_, 2) => Rgba([0, 0, 0, 0]),
                _ => Rgba([120, 120, 130, 255]),
            })
        })
        .collect();
    let given = animated_webp(&frames);
    let anew = drawn(Kind::Webp, &given);
    assert_eq!((anew.width, anew.height, anew.frames), (40, 30, 4));
    let (mut before, mut after) = (WebPDecoder::new(Cursor::new(&given)).unwrap(), WebPDecoder::new(Cursor::new(&anew.bytes)).unwrap());
    assert_eq!(after.loop_count(), before.loop_count());
    let mut pixels = [&before, &after].map(|decoder| vec![0; decoder.output_buffer_size().unwrap()]);
    for (n, frame) in frames.iter().enumerate() {
        let shown = (before.read_frame(&mut pixels[0]).unwrap(), after.read_frame(&mut pixels[1]).unwrap());
        assert_eq!(shown.0, shown.1, "how long frame {n} is shown");
        let anew = RgbaImage::from_raw(40, 30, pixels[1].clone()).unwrap();
        for (x, y, pixel) in frame.enumerate_pixels().filter(|(x, y, _)| x % 10 == 5 && y % 10 == 5) {
            let other = anew.get_pixel(x, y);
            assert_eq!(pixel[3], other[3], "frame {n} at {x}, {y}");
            assert!(pixel[3] == 0 || pixel.0.iter().zip(other.0).all(|(a, b)| a.abs_diff(b) < 30), "frame {n} at {x}, {y}: {pixel:?} and {other:?}");
        }
    }
}
