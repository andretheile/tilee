//! What waits to be told to the hub. The reports of one job go in their order, and a job whose report the hub does not
//! take now waits alone: it holds up no other.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use indexmap::IndexMap;
use tilee_rules::provisioning::{JobId, Report};

/// So long the hub is left alone about a job, twice as long after each time that it refused, up to the most.
const FIRST_WAIT: Duration = Duration::from_secs(5);
const LONGEST_WAIT: Duration = Duration::from_secs(5 * 60);
/// A hub that never takes anything cannot fill the memory. The oldest go first.
const MOST_JOBS: usize = 5000;

#[derive(Default)]
pub(super) struct Outbox {
    lines: IndexMap<JobId, Line>,
    number: u64,
    /// The program ends: each job is tried once more, whatever it waits for, and then no more.
    pub is_closing: bool,
}

/// It is never empty.
#[derive(Default)]
struct Line {
    waiting: VecDeque<Queued>,
    refused: u32,
    not_before: Option<Instant>,
}

/// A report on its way. By its number it is known whether it still counts when the answer comes.
#[derive(Clone, Debug)]
pub(super) struct Queued {
    pub number: u64,
    pub report: Report,
}

pub(super) enum Next {
    Send(JobId, Queued),
    At(Instant),
    Nothing,
}

impl Outbox {
    pub fn tell(&mut self, job: JobId, report: Report) {
        self.number += 1;
        let line = self.lines.entry(job).or_default();
        // Only the newest of these two says what is so, and neither matters once the job has ended.
        line.waiting.retain(|waiting| match waiting.report {
            Report::Held { .. } => !matches!(report, Report::Held { .. } | Report::Ended(_)),
            Report::Accepted { .. } => !matches!(report, Report::Accepted { .. } | Report::Ended(_)),
            Report::Step(_) | Report::Ended(_) => true,
        });
        if let Report::Ended(_) = report {
            line.not_before = None;
            // The hub takes one end of a job.
            if line.waiting.iter().any(|waiting| matches!(waiting.report, Report::Ended(_))) {
                return;
            }
        }
        line.waiting.push_back(Queued { number: self.number, report });
        if self.lines.len() > MOST_JOBS {
            self.lines.shift_remove_index(0);
        }
    }

    pub fn forget(&mut self, job: &JobId) {
        self.lines.shift_remove(job);
    }

    pub fn next(&self, now: Instant) -> Next {
        let is_ready = |line: &Line| self.is_closing || line.not_before.is_none_or(|at| at <= now);
        if let Some((job, line)) = self.lines.iter().find(|(_, line)| is_ready(line)) {
            return Next::Send(job.clone(), line.waiting[0].clone());
        }
        self.lines.values().filter_map(|line| line.not_before).min().map_or(Next::Nothing, Next::At)
    }

    /// The hub answered this report. False when it does not count any more.
    pub fn answered(&mut self, job: &JobId, number: u64) -> bool {
        let Some(line) = self.lines.get_mut(job).filter(|line| line.is_first(number)) else { return false };
        line.waiting.pop_front();
        (line.refused, line.not_before) = (0, None);
        if line.waiting.is_empty() {
            self.lines.shift_remove(job);
        }
        true
    }

    /// The hub does not take this report now. Whether it is told once more later.
    pub fn refused(&mut self, job: &JobId, number: u64, now: Instant) -> bool {
        if !self.lines.get(job).is_some_and(|line| line.is_first(number)) {
            return false;
        }
        let Some(mut line) = self.lines.shift_remove(job) else { return false };
        // Of a job that has ended, only the end has to reach the hub.
        let is_over = line.waiting.iter().skip(1).any(|waiting| matches!(waiting.report, Report::Ended(_)));
        if is_over {
            line.waiting.pop_front();
        } else if self.is_closing {
            return false;
        } else {
            line.not_before = Some(now + LONGEST_WAIT.min(FIRST_WAIT * (1 << line.refused.min(10))));
            line.refused += 1;
        }
        // The other jobs have their turn first.
        self.lines.insert(job.clone(), line);
        !is_over
    }
}

impl Line {
    fn is_first(&self, number: u64) -> bool {
        self.waiting.front().is_some_and(|first| first.number == number)
    }
}

#[cfg(test)]
mod tests {
    use tilee_rules::provisioning::{Code, End, Step};

    use super::*;

    fn job(number: usize) -> JobId {
        format!("pj_{number:022}").as_str().try_into().unwrap()
    }

    /// The acceptance that names the token of this number.
    fn accepted(token: usize) -> Report {
        Report::Accepted { token: Some(format!("{token:016}").as_str().try_into().unwrap()) }
    }

    fn ended(message: &str) -> Report {
        Report::Ended(End::new(Some(Code::Busy), message, "image"))
    }

    /// Everything that is sent by and by to a hub that takes it.
    fn all(outbox: &mut Outbox, now: Instant) -> Vec<(JobId, Report)> {
        let mut sent = vec![];
        while let Next::Send(job, queued) = outbox.next(now) {
            assert!(outbox.answered(&job, queued.number));
            sent.push((job, queued.report));
        }
        sent
    }

    fn first(outbox: &Outbox, now: Instant) -> (JobId, Queued) {
        let Next::Send(job, queued) = outbox.next(now) else { panic!("nothing is ready") };
        (job, queued)
    }

    #[test]
    fn the_reports_of_a_job_go_in_their_order_and_only_what_still_says_something() {
        let (mut outbox, now) = (Outbox::default(), Instant::now());
        outbox.tell(job(1), Report::Held { until: None });
        outbox.tell(job(2), accepted(1));
        outbox.tell(job(1), Report::Held { until: Some(tilee_clock::Time(5)) });
        outbox.tell(job(2), accepted(2));
        outbox.tell(job(2), Report::Step(Step::Network));
        outbox.tell(job(2), ended("a"));
        outbox.tell(job(2), ended("b"));
        let expected = [(job(1), Report::Held { until: Some(tilee_clock::Time(5)) }), (job(2), Report::Step(Step::Network)), (job(2), ended("a"))];
        assert_eq!(all(&mut outbox, now), expected);
        assert!(matches!(outbox.next(now), Next::Nothing));
    }

    #[test]
    fn a_job_that_the_hub_refuses_waits_longer_each_time_and_holds_up_no_other() {
        let (mut outbox, start) = (Outbox::default(), Instant::now());
        outbox.tell(job(1), accepted(1));
        outbox.tell(job(2), accepted(2));
        let mut now = start;
        for wait in [5, 10, 20, 40, 80, 160, 300, 300] {
            let (id, queued) = first(&outbox, now);
            assert_eq!(id, job(1));
            assert!(outbox.refused(&id, queued.number, now));
            assert_eq!(all(&mut outbox, now).len(), usize::from(wait == 5), "the other one");
            let Next::At(at) = outbox.next(now) else { panic!("it waits") };
            assert_eq!(at - now, Duration::from_secs(wait));
            now = at;
        }
        // Its end does not wait for that, and what was refused before it is told no more.
        let (id, queued) = first(&outbox, now);
        outbox.refused(&id, queued.number, now);
        outbox.tell(job(1), Report::Step(Step::Start));
        outbox.tell(job(1), ended("a"));
        let (id, queued) = first(&outbox, now);
        assert_eq!(queued.report, Report::Step(Step::Start));
        assert!(!outbox.refused(&id, queued.number, now));
        assert_eq!(all(&mut outbox, now), [(job(1), ended("a"))]);
    }

    #[test]
    fn an_answer_to_what_does_not_count_any_more_changes_nothing() {
        let (mut outbox, now) = (Outbox::default(), Instant::now());
        outbox.tell(job(1), accepted(1));
        let (id, on_its_way) = first(&outbox, now);
        outbox.tell(job(1), ended("cancelled"));
        assert!(!outbox.answered(&id, on_its_way.number) && !outbox.refused(&id, on_its_way.number, now));
        let (id, on_its_way) = first(&outbox, now);
        assert_eq!(on_its_way.report, ended("cancelled"));
        outbox.forget(&id);
        assert!(!outbox.answered(&id, on_its_way.number) && matches!(outbox.next(now), Next::Nothing));
    }

    #[test]
    fn at_the_end_each_job_is_tried_once_more_whatever_it_waits_for() {
        let (mut outbox, now) = (Outbox::default(), Instant::now());
        for number in 0..30 {
            outbox.tell(job(number), ended("x"));
            let (id, queued) = first(&outbox, now);
            assert!(outbox.refused(&id, queued.number, now));
        }
        outbox.is_closing = true;
        for _ in 0..30 {
            let (id, queued) = first(&outbox, now);
            assert!(!outbox.refused(&id, queued.number, now));
        }
        assert!(matches!(outbox.next(now), Next::Nothing));
    }

    #[test]
    fn a_hub_that_takes_nothing_fills_no_memory() {
        let mut outbox = Outbox::default();
        (0..MOST_JOBS + 7).for_each(|number| outbox.tell(job(number), ended("x")));
        assert_eq!((outbox.lines.len(), first(&outbox, Instant::now()).0), (MOST_JOBS, job(7)));
    }
}
