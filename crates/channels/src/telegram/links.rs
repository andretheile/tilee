//! What Telegram makes a link or a command of by itself, in a text that says nothing of links. Nobody else may put one into
//! a message that comes from the hub.

/// Whether Telegram would make a link or a command of something in a text.
pub fn makes_link(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let at = |at: usize| chars.get(at).copied();
    let is_word = |c: char| c.is_alphanumeric() || c == '_';
    (0..chars.len()).any(|here| {
        let before = here.checked_sub(1).and_then(at);
        match chars[here] {
            // `tilee.example`, also with the other full stops that a browser takes.
            '.' | '。' | '．' | '｡' => before.is_some_and(|c| is_word(c) || c == '-') && [1, 2].iter().all(|next| at(here + next).is_some_and(char::is_alphabetic)),
            ':' => at(here + 1) == Some('/') && at(here + 2) == Some('/'),
            '@' => at(here + 1).is_some_and(is_word),
            '/' => before.is_none_or(|c| !is_word(c) && c != '/') && at(here + 1).is_some_and(|c| c.is_ascii_alphabetic()),
            digit if digit.is_ascii_digit() => is_address(&chars[here..]),
            _ => false,
        }
    })
}

/// Whether a text begins with four numbers between dots.
fn is_address(text: &[char]) -> bool {
    let mut rest = text;
    (0..4).all(|part| {
        if part > 0 {
            let Some(('.', after)) = rest.split_first().map(|(c, after)| (*c, after)) else { return false };
            rest = after;
        }
        let digits = rest.iter().take_while(|c| c.is_ascii_digit()).count();
        // Of the last one Telegram would take the first three digits.
        let is_one = if part == 3 { digits > 0 } else { (1..=3).contains(&digits) };
        rest = &rest[digits..];
        is_one
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_telegram_would_make_a_link_of() {
        for text in ["see evil.example now", "t.me", "ä。co", "10.0.0.1", "a 1234.5.6.7", "x://y", "ask @bo", "/unpair", "do /unpair", "(/unpair)", "1.2.3.4567"] {
            assert!(makes_link(text), "{text}");
        }
        for text in ["", "Bins out. Paper too.", "3.5 kg", "1.2.3", "a/b", "either/or", "50/50", "e.g. this", "me @ home", "24.12.2026", "a: b", "//x", "x.", "z.B. so", "1.2.3."] {
            assert!(!makes_link(text), "{text}");
        }
    }
}
