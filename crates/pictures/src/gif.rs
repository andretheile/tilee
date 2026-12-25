//! GIF. Its frames keep their colours, their places and their times, so nothing is lost; what is written
//! anew are the pixels and the lists of colours.

use std::collections::BTreeSet;

use gif::{ColorOutput, DecodeOptions, Encoder, Frame, MemoryLimit, Repeat};

use crate::{Bounds, Drawn, Refusal, Result, invalid};

pub fn draw(given: &[u8], bounds: &Bounds) -> Result<Drawn> {
    let mut options = DecodeOptions::new();
    options.set_color_output(ColorOutput::Indexed);
    options.check_frame_consistency(true);
    // A frame is never larger than the picture, whose size is looked at before the first of them.
    options.set_memory_limit(MemoryLimit::Unlimited);
    let frames = count(options.clone(), given, bounds.frames)?;
    let mut decoder = options.read_info(given).map_err(invalid)?;
    let (width, height) = (decoder.width(), decoder.height());
    bounds.check(width.into(), height.into(), frames)?;

    let global = decoder.global_palette().map(<[u8]>::to_vec);
    let mut encoder = Encoder::new(Vec::new(), width, height, &[]).map_err(invalid)?;
    for number in 0..frames {
        let frame = decoder.read_next_frame().map_err(invalid)?.ok_or(Refusal::Invalid)?;
        let colours = frame.palette.as_ref().or(global.as_ref()).ok_or(Refusal::Invalid)?;
        let frame = with_its_colours(frame, colours)?;
        // How often it plays stands before the first frame, or nowhere.
        if number == 0 && decoder.repeat() != Repeat::Finite(0) {
            encoder.set_repeat(decoder.repeat()).map_err(invalid)?;
        }
        encoder.write_frame(&frame).map_err(invalid)?;
    }
    Ok(Drawn { width: width.into(), height: height.into(), frames, bytes: encoder.into_inner().map_err(invalid)? })
}

/// How many frames there are, without decoding them; one more than `most` stands for any number beyond it.
fn count(mut options: DecodeOptions, given: &[u8], most: u64) -> Result<u64> {
    options.skip_frame_decoding(true);
    let mut decoder = options.read_info(given).map_err(invalid)?;
    let mut frames = 0;
    while frames <= most && decoder.next_frame_info().map_err(invalid)?.is_some() {
        frames += 1;
    }
    Ok(frames)
}

/// The frame with a list of its own that has the colours it uses, in the order of their values: a list as it
/// came could spell something.
fn with_its_colours(frame: &Frame, colours: &[u8]) -> Result<Frame<'static>> {
    let colours = colours.as_chunks::<3>().0;
    let mut used = [false; 256];
    for index in &*frame.buffer {
        used[usize::from(*index)] = true;
    }
    let clear = frame.transparent.map(usize::from);
    let mut list = BTreeSet::new();
    for index in (0..used.len()).filter(|index| used[*index] && Some(*index) != clear) {
        list.insert(*colours.get(index).ok_or(Refusal::Invalid)?);
    }
    let list: Vec<[u8; 3]> = list.into_iter().collect();
    let mut place = [0; 256];
    for index in (0..used.len()).filter(|index| used[*index]) {
        // What is clear comes after the colours. All 256 of them and it cannot be: it is one of 256 itself.
        let at = if Some(index) == clear { list.len() } else { list.binary_search(&colours[index]).map_err(invalid)? };
        place[index] = u8::try_from(at).map_err(invalid)?;
    }
    let shows_through = clear.filter(|index| used[*index]);
    let mut palette = list.concat();
    if shows_through.is_some() || palette.is_empty() {
        palette.extend([0; 3]);
    }
    Ok(Frame {
        delay: frame.delay,
        dispose: frame.dispose,
        transparent: shows_through.map(|index| place[index]),
        needs_user_input: false,
        top: frame.top,
        left: frame.left,
        width: frame.width,
        height: frame.height,
        interlaced: false,
        palette: Some(palette),
        buffer: frame.buffer.iter().map(|index| place[usize::from(*index)]).collect(),
    })
}
