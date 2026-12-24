//! A picture is what this server drew itself: never the bytes that came, which can be anything that begins like one. A
//! program of its own draws each (`crates/pictures`), with nothing in its environment. What a hostile file does to it finds
//! none of the hub's secrets, and one that takes too long is ended for good. No other code of the hub looks into a picture.

use std::fmt;
use std::io;
use std::os::unix::process::ExitStatusExt as _;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use rustix::process::Signal;
use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncReadExt as _;
use tokio::process::Command;
use tokio::time::timeout;

const FRAME_PIXELS: u64 = 24_000_000;
const FRAMES: u64 = 200;
const ALL_PIXELS: u64 = 100_000_000;
/// How long one may take, to be read and to be written.
pub const TIME: Duration = Duration::from_secs(10);
/// The largest one that is allowed needs 300 MB.
const MEMORY: u64 = 512 * MB;
const MB: u64 = 1024 * 1024;
/// The program answers in one line.
const ANSWER: u64 = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Png,
    Jpeg,
    Webp,
    Gif,
}

/// A picture that is to be drawn.
pub struct Original<'a> {
    pub file: &'a Path,
    pub kind: Kind,
    /// Where it is drawn to, a file that is not there yet.
    pub to: &'a Path,
    /// So many bytes it may have then.
    pub most: u64,
}

/// A picture that was drawn.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Drawn {
    #[serde(skip)]
    pub mime: &'static str,
    #[serde(rename = "size")]
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
}

/// Why a file is no picture, with what was found where there may be only so much of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "refusal", content = "found", rename_all = "snake_case")]
pub enum NoPicture {
    #[serde(skip)]
    OtherKind,
    Invalid,
    FramePixels(u64),
    Frames(u64),
    TotalPixels(u64),
    Size(u64),
    #[serde(skip)]
    TooSlow,
    #[serde(skip)]
    TooMuchMemory,
    /// The program ended otherwise than it does.
    #[serde(skip)]
    Broke,
    /// The program cannot be started.
    #[serde(skip)]
    Unavailable,
}

/// What the program says.
#[derive(Deserialize)]
#[serde(untagged)]
enum Said {
    Drawn(Drawn),
    Refused(NoPicture),
}

impl Kind {
    /// What a file begins like.
    pub fn of(beginning: &[u8]) -> Option<Self> {
        match beginning {
            [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => Some(Self::Png),
            [0xff, 0xd8, 0xff, ..] => Some(Self::Jpeg),
            [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some(Self::Webp),
            [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some(Self::Gif),
            _ => None,
        }
    }

    const fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Webp => "image/webp",
            Self::Gif => "image/gif",
        }
    }

    /// As the program calls it.
    fn name(self) -> &'static str {
        self.mime().trim_start_matches("image/")
    }
}

impl NoPicture {
    /// The code of the refusal for a tile, which has pictures only.
    pub const fn code(self) -> &'static str {
        match self {
            Self::OtherKind => "unsupported_image",
            Self::Invalid | Self::Broke => "invalid_image",
            Self::FramePixels(_) | Self::Frames(_) | Self::TotalPixels(_) | Self::Size(_) => "image_too_large",
            Self::TooSlow | Self::TooMuchMemory => "image_too_costly",
            Self::Unavailable => "pictures_unavailable",
        }
    }
}

impl fmt::Display for NoPicture {
    fn fmt(&self, to: &mut fmt::Formatter<'_>) -> fmt::Result {
        let megapixels = |pixels: u64| pixels as f64 / 1e6;
        match *self {
            Self::OtherKind => write!(to, "it is not a PNG, JPEG, WebP or GIF picture"),
            Self::Invalid | Self::Broke => write!(to, "it could not be read as the PNG, JPEG, WebP or GIF picture it starts as"),
            Self::FramePixels(found) => {
                write!(to, "a frame of it has {:.1} megapixels; a picture has at most {} megapixels a frame", megapixels(found), megapixels(FRAME_PIXELS))
            }
            Self::Frames(found) => {
                // Nobody counts on once there are too many.
                write!(to, "it has ")?;
                if found > FRAMES + 1 {
                    write!(to, "{found}")?
                } else {
                    write!(to, "more than {FRAMES}")?
                }
                write!(to, " frames; an animated picture has at most {FRAMES}")
            }
            Self::TotalPixels(found) => {
                let most = megapixels(ALL_PIXELS);
                write!(to, "its frames have {:.1} megapixels together; an animated picture has at most {most} megapixels over all its frames", megapixels(found))
            }
            Self::Size(most) => write!(to, "encoded anew it would be larger than {} MB", most.div_ceil(MB)),
            Self::TooSlow => write!(to, "decoding and encoding it anew took longer than {} seconds", TIME.as_secs()),
            Self::TooMuchMemory => write!(to, "decoding and encoding it anew needed more memory than the hub gives one picture ({} MB)", MEMORY / MB),
            Self::Unavailable => write!(to, "this server cannot draw pictures now: the program that draws them anew could not be started"),
        }
    }
}

/// Has `program` draw a picture, within `time`. Dropped before that, it ends the program.
pub async fn draw(program: &Path, given: &Original<'_>, time: Duration) -> io::Result<Result<Drawn, NoPicture>> {
    // By the time on a processor it ends by itself also when there is no hub any more.
    let limits = json!({ "framePixels": FRAME_PIXELS, "frames": FRAMES, "totalPixels": ALL_PIXELS, "bytes": given.most, "memory": MEMORY, "seconds": time.as_secs() + 1 });
    let mut command = Command::new(program);
    command.arg(given.kind.name()).arg(given.file).arg(given.to).arg(limits.to_string()).env_clear();
    let mut drawing = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn()?;
    let mut says = drawing.stdout.take().ok_or_else(|| io::Error::other("what it says is not heard"))?.take(ANSWER);
    let mut said = Vec::new();
    let ends = async {
        says.read_to_end(&mut said).await?;
        drawing.wait().await
    };
    let Ok(ended) = timeout(time, ends).await else { return Ok(Err(NoPicture::TooSlow)) };
    let ended = ended?;
    let ended_by = |signal: Signal| ended.signal() == Some(signal.as_raw());
    if ended_by(Signal::XCPU) || ended_by(Signal::KILL) {
        return Ok(Err(NoPicture::TooSlow));
    }
    // A program in Rust that gets no memory ends itself so.
    if ended_by(Signal::ABORT) {
        return Ok(Err(NoPicture::TooMuchMemory));
    }
    Ok(match serde_json::from_slice(&said) {
        Ok(Said::Drawn(drawn)) if ended.success() => Ok(Drawn { mime: given.kind.mime(), ..drawn }),
        // It says how large the picture is. What there is to tell is how large it may be.
        Ok(Said::Refused(NoPicture::Size(_))) if ended.success() => Err(NoPicture::Size(given.most)),
        Ok(Said::Refused(why)) if ended.success() => Err(why),
        _ => Err(NoPicture::Broke),
    })
}
