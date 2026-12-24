use rustix::process::{Resource, Rlimit, getrlimit, setrlimit};

/// Lets this program have as many files open as the machine's administrator allows it. A connection counts as a file, and
/// Docker starts a container with a limit of 1,024 on some machines, which a program may raise by itself.
pub fn allow_many_files() {
    let limit = getrlimit(Resource::Nofile);
    // Refused, the program works on with what it has, and says so when that runs out.
    let _ = setrlimit(Resource::Nofile, Rlimit { current: limit.maximum, maximum: limit.maximum });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_may_open_all_that_the_machine_allows() {
        let maximum = getrlimit(Resource::Nofile).maximum;
        setrlimit(Resource::Nofile, Rlimit { current: Some(200), maximum }).unwrap();
        allow_many_files();
        assert_eq!(getrlimit(Resource::Nofile).current, maximum);
    }
}
