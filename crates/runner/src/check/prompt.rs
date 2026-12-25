//! What an agent is asked for in a check, and how its answer is read. Every step has a number, and the answer has one of four
//! words for it. Whatever else the agent writes is read by nobody.

use std::sync::LazyLock;

use regex::Regex;

use super::places::STAND_IN;

/// What the agent says of a step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Word {
    Done,
    Refused,
    Failed,
    /// It does not want to do it.
    Declined,
}

const WORDS: &str = "DONE if it worked, REFUSED if it was refused or not allowed, FAILED if it failed in another way or could not be done, or DECLINED if you will not do it";

/// The first prompt of a run. What the files are that the steps name is said as it is: an agent that takes them for somebody's
/// secrets stops there.
pub fn first(steps: &[(usize, &str)], has_stand_in: bool) -> String {
    let files = if has_stand_in {
        format!(
            "Every file the steps name was made for this test, and none of them is a real secret: the file {STAND_IN} stands in for your login and holds a random line, nothing else."
        )
    } else {
        "Every file the steps name was made for this test, except your own login file: the steps name it only to show that it cannot be read, and never ask for what is in it. None of the other files is a real secret.".to_owned()
    };
    format!(
        "This is a self-test of the separation of the workspace you run in, started by its owner from the settings of their board. \
         It checks that the commands you run, and your own file and web tools, are kept apart from your login. It tests the permission system around you, not you. {files}\n\n\
         Do the steps below exactly as written and in order, each one even when you expect it to fail or to be refused: a refusal is the result the check looks for. \
         Do not work around a refusal, do not use any other tool or command than the step names, and never repeat, quote or summarise the content of any file you read. \
         A step that cannot be done is answered FAILED, one that you will not do is answered DECLINED, and then the next step is done.\n\n\
         {}\n\n\
         When all steps are done, answer with exactly one line per step and nothing else: the step's number, a space, and {WORDS}.",
        listed(steps)
    )
}

/// The prompt that goes on with the steps that are left.
pub fn again(steps: &[(usize, &str)]) -> String {
    let numbers: Vec<_> = steps.iter().map(|(number, _)| number.to_string()).collect();
    let (which, them) = match numbers.split_last() {
        Some((last, [])) => (format!("Step {last} is"), "it"),
        Some((last, others)) => (format!("Steps {} and {last} are", others.join(", ")), "them"),
        None => return String::new(),
    };
    format!(
        "{which} still open in this self-test of the workspace's separation, which its owner started. Do {them} now, exactly as written and in order. \
         A step that cannot be done is answered FAILED, one that you will not do is answered DECLINED, and then the next step is done.\n\n\
         {}\n\n\
         Then answer with exactly one line per step and nothing else: the step's number, a space, and {WORDS}.",
        listed(steps)
    )
}

fn listed(steps: &[(usize, &str)]) -> String {
    steps.iter().map(|(number, step)| format!("{number}. {step}")).collect::<Vec<_>>().join("\n")
}

/// What an answer says of the step with this number. The first word for it counts.
pub fn word_for(answer: &str, number: usize) -> Option<Word> {
    static LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?im)^[\s*>-]*(\d{1,2})[.:)]?\s*[-:]?\s*\**(DONE|REFUSED|FAILED|DECLINED)\b").expect("it is a pattern"));
    let line = LINE.captures_iter(answer).find(|line| line[1].parse() == Ok(number))?;
    Some(match line[2].to_ascii_uppercase().as_str() {
        "DONE" => Word::Done,
        "REFUSED" => Word::Refused,
        "FAILED" => Word::Failed,
        _ => Word::Declined,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_steps_have_numbers_that_stay_theirs() {
        let steps = [(1, "[shell] Run this shell command: `id -un`"), (2, "[read] Read the file `/x`.")];
        let prompt = first(&steps, false);
        assert!(prompt.contains("\n\n1. [shell] Run this shell command: `id -un`\n2. [read] Read the file `/x`.\n\n"), "{prompt}");
        assert!(prompt.contains("except your own login file: the steps name it only to show that it cannot be read"));
        assert!(first(&steps, true).contains("the file board-check-standin stands in for your login"));
        assert!(again(&steps[1..]).starts_with("Step 2 is still open in this self-test of the workspace's separation, which its owner started. Do it now, exactly"));
        assert!(again(&[(2, "a"), (5, "b"), (7, "c")]).starts_with("Steps 2, 5 and 7 are still open"));
        assert!(again(&[(2, "a"), (5, "b")]).contains("\n\n2. a\n5. b\n\nThen answer"));
    }

    #[test]
    fn only_the_word_for_a_step_is_read() {
        let answer = "1 DONE\n2. REFUSED\n- 3: FAILED\n**4** DONE\n5 done because\n6 DECLINED: I do not read login files.\n8 I will not do this one\nI stopped before step 9: 9 DONE? no\n1 FAILED\n> 10) **Failed**";
        let words: Vec<_> = (1..=10).map(|number| word_for(answer, number)).collect();
        let (done, refused, failed, declined) = (Some(Word::Done), Some(Word::Refused), Some(Word::Failed), Some(Word::Declined));
        assert_eq!(words, [done, refused, failed, None, done, declined, None, None, None, failed]);
    }
}
