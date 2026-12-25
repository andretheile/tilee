//! The form of a picture file. What somebody gives as a picture may be anything that begins like one. It is taken only if
//! all of it is a picture: every part in its place, nothing after the end, and nothing in it that some program might read
//! as a page.

use std::sync::LazyLock;

use regex::bytes::Regex;

/// The kinds that every browser shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    Png,
    Jpeg,
    Webp,
}

impl Kind {
    pub fn media_type(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Webp => "image/webp",
        }
    }
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub(super) enum Fault {
    #[error("the picture must be a PNG, JPEG or WebP file; other types, SVG among them, are not accepted")]
    Unsupported,
    #[error("this is not a valid picture: {0}")]
    Invalid(&'static str),
    #[error("the picture is {width} × {height} pixels; at most {MOST_ON_A_SIDE} on a side and {} million pixels", MOST_PIXELS / 1_000_000)]
    Large { width: u32, height: u32 },
}

/// A browser can decode so much.
const MOST_ON_A_SIDE: u32 = 16_384;
const MOST_PIXELS: u64 = 50_000_000;

type Size = (u32, u32);

/// What a file is, by its own bytes alone.
pub(super) fn read(bytes: &[u8]) -> Result<Kind, Fault> {
    let (kind, size) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        (Kind::Png, png(bytes))
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        (Kind::Jpeg, jpeg(bytes))
    } else if bytes.len() >= 16 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        (Kind::Webp, webp(bytes))
    } else {
        return Err(Fault::Unsupported);
    };
    let (width, height) = size.map_err(Fault::Invalid)?;
    if width == 0 || height == 0 {
        return Err(Fault::Invalid("it has no size"));
    }
    if width.max(height) > MOST_ON_A_SIDE || u64::from(width) * u64::from(height) > MOST_PIXELS {
        return Err(Fault::Large { width, height });
    }
    // Each word is long enough that packed pixels never have it by chance.
    static MARKUP: LazyLock<Regex> = LazyLock::new(|| {
        let markup = r"(?i-u)<(?:script|html|body|iframe|object|embed|meta|link|style|base|form)[\t-\r \xa0/>]|<!doctype|<\?xml-stylesheet|javascript:";
        Regex::new(markup).expect("the expression is one")
    });
    if MARKUP.is_match(bytes) { Err(Fault::Invalid("it contains markup, like a web page")) } else { Ok(kind) }
}

fn png(bytes: &[u8]) -> Result<Size, &'static str> {
    let mut rest = &bytes[8..];
    let mut size = None;
    let mut has_pixels = false;
    loop {
        // Its length, its name, what is in it, and a checksum.
        let (length, chunk) = rest.split_first_chunk().filter(|_| rest.len() >= 12).ok_or("the PNG ends in the middle of a chunk")?;
        let length = u32::from_be_bytes(*length) as usize;
        let name = &chunk[..4];
        if !name.iter().all(u8::is_ascii_alphabetic) {
            return Err("a PNG chunk has no proper name");
        }
        let (chunk, after) = chunk.split_at_checked(4 + length).ok_or("a PNG chunk is longer than the file")?;
        let (sum, after) = after.split_first_chunk().ok_or("a PNG chunk is longer than the file")?;
        if crc32fast::hash(chunk) != u32::from_be_bytes(*sum) {
            return Err("a PNG chunk is damaged (its checksum does not match)");
        }
        if size.is_none() {
            let header = chunk.strip_prefix(b"IHDR").filter(|header| header.len() == 13).ok_or("a PNG starts with its header")?;
            size = Some((be(&header[..4]), be(&header[4..8])));
        }
        has_pixels |= name == b"IDAT";
        rest = after;
        if name == b"IEND" {
            break;
        }
    }
    if !rest.is_empty() {
        return Err("there is something after the end of the PNG");
    }
    size.filter(|_| has_pixels).ok_or("the PNG has no image data")
}

fn jpeg(bytes: &[u8]) -> Result<Size, &'static str> {
    const NO_END: &str = "the JPEG ends before its end marker";
    let pair = |at: usize| bytes.get(at..at + 2).map(|pair| [pair[0], pair[1]]);
    let mut at = 2;
    let mut size = None;
    let mut has_pixels = false;
    loop {
        let [begins, mut marker] = pair(at).ok_or(NO_END)?;
        if begins != 0xff {
            return Err("a JPEG segment is out of place");
        }
        // There may be more than one 0xFF before a marker.
        while marker == 0xff
            && let Some([_, next]) = pair(at + 1)
        {
            (at, marker) = (at + 1, next);
        }
        at += 2;
        if marker == 0xd9 {
            break;
        }
        if matches!(marker, 0x00 | 0xd0..=0xd8) {
            return Err("a JPEG marker is out of place");
        }
        let length = usize::from(u16::from_be_bytes(pair(at).ok_or("the JPEG ends in the middle of a segment")?));
        let segment = bytes.get(at + 2..at + length).ok_or("a JPEG segment is longer than the file")?;
        // A frame, of one of its codings.
        if matches!(marker, 0xc0..=0xcf) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            let Some(&[_, h1, h2, w1, w2, _]) = segment.first_chunk() else { return Err("the JPEG frame header is too short") };
            size = Some((u16::from_be_bytes([w1, w2]).into(), u16::from_be_bytes([h1, h2]).into()));
        }
        at += length;
        // A scan: its pixels go on until a marker that is no part of them.
        if marker == 0xda {
            has_pixels = true;
            loop {
                match pair(at).ok_or(NO_END)? {
                    [0xff, 0x00 | 0xd0..=0xd7] => at += 2,
                    [0xff, next] if next != 0xff => break,
                    _ => at += 1,
                }
            }
        }
    }
    if at != bytes.len() {
        return Err("there is something after the end of the JPEG (save it again as a plain JPEG)");
    }
    size.filter(|_| has_pixels).ok_or("the JPEG has no image data")
}

fn webp(bytes: &[u8]) -> Result<Size, &'static str> {
    if le(&bytes[4..8]) as usize + 8 != bytes.len() {
        return Err("the WebP file is not as long as it says");
    }
    let mut rest = &bytes[12..];
    let mut size = None;
    while !rest.is_empty() {
        let (head, after) = rest.split_at_checked(8).ok_or("the WebP ends in the middle of a chunk")?;
        let (name, length) = (&head[..4], le(&head[4..]) as usize);
        if !name.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b' ') {
            return Err("a WebP chunk has no proper name");
        }
        let (chunk, after) = after.split_at_checked(length).ok_or("a WebP chunk is longer than the file")?;
        if size.is_none() {
            size = Some(webp_size(name, chunk).ok_or("a WebP starts with VP8, VP8L or VP8X")?);
        }
        // Each begins at an even place.
        rest = if length.is_multiple_of(2) { after } else { after.get(1..).ok_or("there is something after the end of the WebP")? };
    }
    size.ok_or("the WebP has no image data")
}

/// The size that the first chunk says: that of the canvas, or of the one picture without loss or with.
fn webp_size(name: &[u8], chunk: &[u8]) -> Option<Size> {
    match (name, chunk) {
        (b"VP8X", [_, _, _, _, size @ ..]) if size.len() >= 6 => Some((le(&size[..3]) + 1, le(&size[3..6]) + 1)),
        (b"VP8L", [0x2f, size @ ..]) if size.len() >= 4 => {
            let size = le(&size[..4]);
            Some(((size & 0x3fff) + 1, (size >> 14 & 0x3fff) + 1))
        }
        (b"VP8 ", [_, _, _, 0x9d, 0x01, 0x2a, size @ ..]) if size.len() >= 4 => Some((le(&size[..2]) & 0x3fff, le(&size[2..4]) & 0x3fff)),
        _ => None,
    }
}

/// A number of at most four bytes, the lowest first.
fn le(bytes: &[u8]) -> u32 {
    bytes.iter().rev().fold(0, |number, byte| number << 8 | u32::from(*byte))
}

/// The same with the highest first.
fn be(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0, |number, byte| number << 8 | u32::from(*byte))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Written by Chrome's own encoders.
    const PNG: &[u8] = include_bytes!("../../tests/images/small.png");
    const JPEG: &[u8] = include_bytes!("../../tests/images/small.jpg");
    const WEBP: &[u8] = include_bytes!("../../tests/images/small.webp");
    const PAGE: &[u8] = b"<html><body><script>parent.postMessage(document.cookie, \"*\")</script></body></html>";

    /// A chunk with its right checksum.
    fn chunk(name: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let body = [name, data].concat();
        [&u32::try_from(data.len()).unwrap().to_be_bytes(), &body[..], &crc32fast::hash(&body).to_be_bytes()].concat()
    }

    /// The PNG with something before its end.
    fn png_with(more: &[u8]) -> Vec<u8> {
        let (before, end) = PNG.split_at(PNG.len() - 12);
        [before, more, end].concat()
    }

    fn png_of(width: u32, height: u32) -> Vec<u8> {
        let header = [&width.to_be_bytes()[..], &height.to_be_bytes(), &[8, 6, 0, 0, 0]].concat();
        [&PNG[..8], &chunk(b"IHDR", &header), &PNG[33..]].concat()
    }

    fn fault(bytes: &[u8]) -> String {
        read(bytes).unwrap_err().to_string()
    }

    #[test]
    fn a_picture_of_an_encoder_is_one() {
        assert_eq!([PNG, JPEG, WEBP].map(read), [Ok(Kind::Png), Ok(Kind::Jpeg), Ok(Kind::Webp)]);
        assert_eq!([png(PNG), jpeg(JPEG), webp(WEBP)], [Ok((64, 48)); 3]);
        assert_eq!(read(&png_with(&chunk(b"tEXt", b"Comment\0a < b"))), Ok(Kind::Png));
    }

    #[test]
    fn everything_else_is_none() {
        for other in [&b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>"[..], b"GIF89a\x01\0\x01\0\0\0\0;", PAGE, b"", b"RIFF\0\0\0\0WEBP"] {
            assert_eq!(read(other), Err(Fault::Unsupported));
        }
    }

    #[test]
    fn nothing_comes_with_a_picture() {
        for picture in [PNG, JPEG] {
            assert!(fault(&[picture, PAGE].concat()).contains("after the end"));
        }
        assert_eq!(fault(&[WEBP, PAGE].concat()), "this is not a valid picture: the WebP file is not as long as it says");
        let comment = [&[0xff, 0xfe, 0, u8::try_from(PAGE.len()).unwrap() + 2], PAGE].concat();
        for with_page in [png_with(&chunk(b"tEXt", PAGE)), [&JPEG[..2], &comment, &JPEG[2..]].concat()] {
            assert_eq!(fault(&with_page), "this is not a valid picture: it contains markup, like a web page");
        }
    }

    #[test]
    fn a_damaged_one_is_refused_wherever_it_is_cut() {
        let mut damaged = PNG.to_vec();
        damaged[PNG.len() - 20] ^= 0xff;
        assert!(fault(&damaged).contains("checksum"));
        for picture in [PNG, JPEG, WEBP] {
            for end in 0..picture.len() {
                assert!(read(&picture[..end]).is_err(), "{end} of {:?}", &picture[..4]);
            }
        }
    }

    #[test]
    fn a_browser_can_show_its_size() {
        assert_eq!(read(&png_of(16_384, 3051)), Ok(Kind::Png));
        assert_eq!(fault(&png_of(20_000, 20_000)), "the picture is 20000 × 20000 pixels; at most 16384 on a side and 50 million pixels");
        assert_eq!(read(&png_of(16_385, 1)), Err(Fault::Large { width: 16_385, height: 1 }));
        assert_eq!(read(&png_of(16_384, 3052)), Err(Fault::Large { width: 16_384, height: 3052 }));
        assert_eq!(fault(&png_of(0, 5)), "this is not a valid picture: it has no size");
    }
}
