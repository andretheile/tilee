//! Text that comes from somewhere else, before a person or an agent sees it.

/// Whether a character shows as itself: no control or format character (one of those that turn the
/// direction of a line among them), no line separator, no space but the plain one, nothing of private use.
pub fn shows(c: char) -> bool {
    !matches!(c,
        '\0'..='\u{1f}' | '\u{7f}'..='\u{a0}' | '\u{ad}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}' | '\u{890}'..='\u{891}'
        | '\u{8e2}' | '\u{1680}' | '\u{180e}' | '\u{2000}'..='\u{200f}' | '\u{2028}'..='\u{202f}' | '\u{205f}'..='\u{206f}' | '\u{3000}'
        | '\u{e000}'..='\u{f8ff}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{110bd}' | '\u{110cd}' | '\u{13430}'..='\u{1343f}'
        | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}' | '\u{f0000}'..='\u{10ffff}')
}

#[cfg(test)]
mod tests {
    use super::shows;

    #[test]
    fn a_character_that_hides_or_turns_a_line_does_not_show() {
        assert!("Grüße, 日本 – “ok” 🙂".chars().all(shows));
        for c in ['\n', '\u{1b}', '\u{202e}', '\u{2028}', '\u{200b}', '\u{feff}', '\u{a0}', '\u{85}'] {
            assert!(!shows(c), "{c:?}");
        }
    }
}
