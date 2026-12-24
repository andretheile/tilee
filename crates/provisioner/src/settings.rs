//! What the administrator set for this machine, checked at the start: a wrong value stops the program there and never
//! reaches a command line.

use std::fmt;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Result, bail};
use tilee_rules::provisioning::{Kind, MachineName};

/// Whoever builds the image for tests puts this file there; the image for a server has none, and its root cannot be
/// written.
const TEST_BUILD: &str = "/opt/board-provisioner/TEST-BUILD";

/// The settings that only a provisioner built for tests obeys, since they weaken what protects a workspace from a hub
/// that is not its owner's any more.
const FOR_TESTS: [&str; 2] = ["PROVISION_TEST_SLEEP_YOUNG_SECONDS", "PROVISION_TEST_SLEEP_STOPS_PER_HOUR"];

/// What the administrator set, in the environment.
#[derive(Debug)]
pub struct Settings {
    pub(crate) socket: PathBuf,
    pub(crate) token_file: PathBuf,
    pub(crate) state_dir: PathBuf,
    pub(crate) scripts_dir: PathBuf,
    pub(crate) docker: PathBuf,

    pub(crate) machine: MachineName,
    pub(crate) hub_container: String,

    /// What a new workspace gets.
    pub(crate) image: String,
    pub(crate) memory: Size,
    pub(crate) cpus: String,
    pub(crate) pids: usize,
    pub(crate) allowance: Size,
    pub(crate) subnets: String,
    pub(crate) subnet_size: String,
    /// What `scripts/start-provisioner` found about the host's routes, for the script that makes a network. Empty for a
    /// provisioner that was started another way: it makes no workspace then.
    pub(crate) routes_checked: String,

    pub(crate) max_workspaces: usize,
    pub(crate) memory_budget: Size,
    pub(crate) creates_per_day: usize,
    pub(crate) removes_per_day: usize,
    /// How long the volumes of a removed workspace are kept.
    pub(crate) grace_days: f64,

    pub(crate) removes: bool,
    pub(crate) sleeps: bool,
    /// No container that started less than this ago is stopped.
    pub(crate) young_seconds: usize,
    pub(crate) stops_per_hour: usize,

    pub(crate) is_test_build: bool,
    /// Those of [`FOR_TESTS`] that were given and are not obeyed.
    pub(crate) not_obeyed: Vec<&'static str>,
}

/// A size as it was written, which is how Docker and the scripts get it, and what it is in bytes.
#[derive(Debug)]
pub(crate) struct Size {
    pub text: String,
    pub bytes: u64,
}

impl Settings {
    /// From this program's own environment.
    pub fn from_env() -> Result<Self> {
        Self::read(&|name| std::env::var(name).ok(), Path::new(TEST_BUILD).exists())
    }

    fn read(env: &dyn Fn(&str) -> Option<String>, is_test_build: bool) -> Result<Self> {
        let given = |name: &str| env(name).filter(|value| !value.is_empty());
        let not_obeyed = FOR_TESTS.into_iter().filter(|name| !is_test_build && given(name).is_some()).collect();
        let obeyed = |name: &str| if is_test_build || !FOR_TESTS.contains(&name) { given(name) } else { None };
        let mut read = Reader { given: &obeyed, wrong: vec![] };

        let subnets =
            read.text("PROVISION_SUBNETS", "10.84.0.0/16", "an IPv4 network written as a.b.c.d/n with its host bits 0, such as 10.84.0.0/16", |text| prefix_of(text).is_some());
        // The scripts check these two once more. Here a wrong one stops the start, and not every job.
        let widest = prefix_of(&subnets).unwrap_or(0);
        let a_size = format!("a prefix length from the range's own ({widest}) to 29, such as 28");
        let subnet_size = read.text("PROVISION_SUBNET_SIZE", "28", &a_size, |text| prefix_length(text).is_some_and(|size| (widest..=29).contains(&size)));
        let checked = "the range PROVISION_SUBNETS that scripts/start-provisioner checked at this start, or left-out: start the provisioner with scripts/start-provisioner";
        let routes_checked = read.text("PROVISION_ROUTES_CHECKED", "", checked, |text| ["", "left-out", &subnets].contains(&text));

        let settings = Self {
            socket: read.path("PROVISION_SOCKET", "/run/board-provision/hub.sock"),
            token_file: read.path("PROVISION_TOKEN_FILE", "/run/secrets/provisioner-token"),
            state_dir: read.path("PROVISION_STATE_DIR", "/var/lib/board-provisioner"),
            scripts_dir: read.path("PROVISION_SCRIPTS_DIR", "/opt/board/scripts"),
            docker: read.path("PROVISION_DOCKER", "/usr/local/bin/docker"),
            machine: read
                .any("PROVISION_MACHINE", "main", "lower-case letters, digits, - and _, at most 40 characters, starting with a letter or digit", |text| text.try_into().ok()),
            hub_container: read.text("PROVISION_HUB_CONTAINER", "board-hub", "a container name such as board-hub", |text| is_name(text, 128, "_.-")),
            image: read.text("PROVISION_IMAGE", "board-workspace:latest", "an image reference such as board-workspace:latest", |text| is_name(text, 255, "._/:@-")),
            memory: read.any("PROVISION_MEMORY", "1536m", "a size such as 1536m or 12g, of at least 6m", |text| Size::read(text, "bkmg").filter(|size| size.bytes >= LEAST_MEMORY)),
            cpus: read.text("PROVISION_CPUS", "2", "a number of processors such as 2 or 1.5", |text| decimal(text, 3, 3).is_some_and(|cpus| cpus > 0.0)),
            pids: read.whole("PROVISION_PIDS", "1024", 16, 1_000_000),
            allowance: read.any("PROVISION_ALLOWANCE", "8g", "a size such as 1536m or 12g", |text| Size::read(text, "bkmgt")),
            subnets,
            subnet_size,
            routes_checked,
            max_workspaces: read.whole("PROVISION_MAX_WORKSPACES", "8", 0, 1000),
            memory_budget: read.any("PROVISION_MEMORY_BUDGET", "12g", "a size such as 1536m or 12g", |text| Size::read(text, "bkmgt")),
            creates_per_day: read.whole("PROVISION_CREATES_PER_DAY", "10", 0, 1000),
            removes_per_day: read.whole("PROVISION_REMOVES_PER_DAY", "2", 0, 1000),
            grace_days: read.any("PROVISION_GRACE_DAYS", "7", "a number of days from 0 to 3650", |text| decimal(text, 4, 8).filter(|days| *days <= 3650.0)),
            removes: read.switch("PROVISION_REMOVE"),
            sleeps: read.switch("PROVISION_SLEEP"),
            young_seconds: read.whole("PROVISION_TEST_SLEEP_YOUNG_SECONDS", "120", 0, 3600),
            stops_per_hour: read.whole("PROVISION_TEST_SLEEP_STOPS_PER_HOUR", "6", 1, 1000),
            is_test_build,
            not_obeyed,
        };
        if !read.wrong.is_empty() {
            bail!(read.wrong.join("; "));
        }
        Ok(settings)
    }

    /// How many jobs of this kind begin within any 24 hours. Starts and stops have limits of their own.
    pub(crate) fn per_day(&self, kind: Kind) -> Option<usize> {
        match kind {
            Kind::Create => Some(self.creates_per_day),
            Kind::Remove => Some(self.removes_per_day),
            Kind::Start | Kind::Stop => None,
        }
    }

    /// Why no job of this kind is taken here.
    pub(crate) fn switched_off(&self, kind: Kind) -> Option<&'static str> {
        match kind {
            Kind::Remove if !self.removes => Some("Refused: removals are switched off on this provisioner (PROVISION_REMOVE)."),
            Kind::Start | Kind::Stop if !self.sleeps => Some("Refused: sleeping is switched off on this provisioner (PROVISION_SLEEP)."),
            _ => None,
        }
    }

    /// How long no container is stopped after it started, in words.
    pub(crate) fn young(&self) -> String {
        match self.young_seconds {
            seconds if seconds.is_multiple_of(60) => format!("{} minutes", seconds / 60),
            seconds => format!("{seconds} seconds"),
        }
    }

    pub(crate) fn grace(&self) -> Duration {
        Duration::from_secs_f64(self.grace_days * 24.0 * 60.0 * 60.0)
    }
}

/// Docker gives no container less.
const LEAST_MEMORY: u64 = 6 << 20;

/// Reads one setting after the other and remembers what is wrong with them, so that all of it is said at once.
struct Reader<'a> {
    given: &'a dyn Fn(&str) -> Option<String>,
    wrong: Vec<String>,
}

impl Reader<'_> {
    /// `default` stands in for a wrong one too, until the end tells.
    fn any<T>(&mut self, name: &str, default: &str, what: &str, read: impl Fn(&str) -> Option<T>) -> T {
        let given = (self.given)(name);
        read(given.as_deref().unwrap_or(default)).unwrap_or_else(|| {
            self.wrong.push(format!("{name} must be {what}"));
            read(default).expect("a default is right")
        })
    }

    fn text(&mut self, name: &str, default: &str, what: &str, is_right: impl Fn(&str) -> bool) -> String {
        let text = (self.given)(name).unwrap_or_else(|| default.to_owned());
        if !is_right(&text) {
            self.wrong.push(format!("{name} must be {what}"));
        }
        text
    }

    fn path(&mut self, name: &str, default: &str) -> PathBuf {
        self.text(name, default, "an absolute path", |text| text.starts_with('/') && !text.contains(['\0', '\r', '\n'])).into()
    }

    fn whole(&mut self, name: &str, default: &str, least: usize, most: usize) -> usize {
        self.any(name, default, &format!("a whole number from {least} to {most}"), |text| {
            let number = text.parse().ok().filter(|_| is_digits(text, 7))?;
            (least..=most).contains(&number).then_some(number)
        })
    }

    fn switch(&mut self, name: &str) -> bool {
        self.any(name, "off", "on or off", |text| match text {
            "on" => Some(true),
            "off" => Some(false),
            _ => None,
        })
    }
}

impl Size {
    /// A whole number, more than 0, with one of the units or none, in steps of 1024.
    fn read(text: &str, units: &str) -> Option<Self> {
        let digits = text.trim_end_matches(|c: char| c.is_ascii_alphabetic());
        let unit = match text[digits.len()..].to_ascii_lowercase() {
            none if none.is_empty() => 0,
            unit if unit.len() == 1 && units.contains(&unit) => "bkmgt".find(&unit)?,
            _ => return None,
        };
        let number: u64 = digits.parse().ok().filter(|_| is_digits(digits, 15))?;
        let bytes = number.checked_mul(1 << (10 * unit))?;
        (bytes > 0).then(|| Self { text: text.to_owned(), bytes })
    }
}

impl fmt::Display for Size {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text)
    }
}

fn is_digits(text: &str, most: usize) -> bool {
    (1..=most).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit())
}

/// A number with at most so many digits before and behind its point.
fn decimal(text: &str, before: usize, behind: usize) -> Option<f64> {
    let (whole, fraction) = text.split_once('.').unwrap_or((text, "0"));
    (is_digits(whole, before) && is_digits(fraction, behind)).then(|| text.parse().ok())?
}

/// Letters and digits, and behind the first also some others. So Docker never reads it as an option.
fn is_name(text: &str, most: usize, others: &str) -> bool {
    text.len() <= most && text.starts_with(|c: char| c.is_ascii_alphanumeric()) && text.chars().all(|c| c.is_ascii_alphanumeric() || others.contains(c))
}

/// How many bits of an address name the network, from 0 to 32.
fn prefix_length(text: &str) -> Option<u8> {
    text.parse().ok().filter(|length: &u8| *length <= 32 && length.to_string() == text)
}

/// The prefix length of a network such as 10.84.0.0/16. None for an address in the middle of one.
fn prefix_of(network: &str) -> Option<u8> {
    let (address, length) = network.split_once('/')?;
    let (address, length) = (address.parse::<Ipv4Addr>().ok()?, prefix_length(length)?);
    let of_the_host = u32::MAX.checked_shr(length.into()).unwrap_or(0);
    (address.to_bits() & of_the_host == 0).then_some(length)
}

#[cfg(test)]
impl Settings {
    /// As an administrator would set them, for a test.
    pub(crate) fn given(settings: &[(&str, &str)], is_test_build: bool) -> Result<Self> {
        Self::read(&|name| settings.iter().rev().find(|(given, _)| *given == name).map(|(_, value)| (*value).to_owned()), is_test_build)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wrong(name: &str, value: &str) -> String {
        Settings::given(&[(name, value)], true).expect_err(value).to_string()
    }

    #[test]
    fn have_their_defaults() {
        // Set to nothing is not set.
        let settings = Settings::given(&[("PROVISION_MACHINE", "")], false).unwrap();
        assert_eq!((&*settings.machine, &*settings.image, &*settings.hub_container), ("main", "board-workspace:latest", "board-hub"));
        assert_eq!((settings.memory.bytes, settings.memory_budget.bytes, &*settings.allowance.text), (1536 << 20, 12 << 30, "8g"));
        assert_eq!((settings.max_workspaces, settings.creates_per_day, settings.removes_per_day, settings.pids), (8, 10, 2, 1024));
        assert_eq!((settings.grace(), settings.removes, settings.sleeps), (Duration::from_secs(7 * 24 * 60 * 60), false, false));
        assert_eq!((&*settings.subnets, &*settings.subnet_size, &*settings.routes_checked), ("10.84.0.0/16", "28", ""));
        assert_eq!((settings.young_seconds, settings.stops_per_hour), (120, 6));
        assert_eq!(settings.socket, Path::new("/run/board-provision/hub.sock"));
        assert!(settings.switched_off(Kind::Remove).is_some() && settings.switched_off(Kind::Stop).is_some() && settings.switched_off(Kind::Create).is_none());
    }

    #[test]
    fn what_could_become_an_option_or_is_no_value_of_its_kind_is_refused() {
        let cases: &[(&str, &[&str])] = &[
            ("PROVISION_MACHINE", &["Main", "-a", "a b", "a;b", &"a".repeat(41)]),
            ("PROVISION_IMAGE", &["--privileged", "a b", "a\nb", "$(id)", &"a".repeat(256)]),
            ("PROVISION_HUB_CONTAINER", &["--all", "a/b", "a b", &"a".repeat(129)]),
            ("PROVISION_MEMORY", &["lots", "1536", "5m", "-1g", "1t", "1.5g", "1 g", "1gb", "0"]),
            ("PROVISION_MEMORY_BUDGET", &["0", "12x", "", " ", "99999999999999999g", "999999999999999t"]),
            ("PROVISION_CPUS", &["0", "0.0", "two", "-1", "1.", ".5", "1e2", "1000", "inf"]),
            ("PROVISION_PIDS", &["15", "1000001", "+20", "1.5"]),
            ("PROVISION_MAX_WORKSPACES", &["-1", "1001", "many"]),
            ("PROVISION_GRACE_DAYS", &["-1", "3651", "week", "1e3", "NaN"]),
            ("PROVISION_REMOVE", &["ON", "yes", "1"]),
            ("PROVISION_SLEEP", &["true"]),
            ("PROVISION_SUBNETS", &["10.84.0.1/16", "10.84.0.0", "10.84.0.0/33", "10.84.0.0/+8", "10.084.0.0/16", "10.84.0/16", "::/0", "10.84.0.0/016"]),
            ("PROVISION_SUBNET_SIZE", &["15", "30", "028", "+28", "/28"]),
            ("PROVISION_ROUTES_CHECKED", &["yes", "10.85.0.0/16"]),
            ("PROVISION_SOCKET", &["hub.sock", "/a\nb"]),
            ("PROVISION_DOCKER", &["docker"]),
            ("PROVISION_TEST_SLEEP_YOUNG_SECONDS", &["3601"]),
            ("PROVISION_TEST_SLEEP_STOPS_PER_HOUR", &["0"]),
        ];
        for (name, values) in cases {
            for value in values.iter().filter(|value| !value.is_empty()) {
                assert!(wrong(name, value).starts_with(&format!("{name} must be ")), "{name}={value}");
            }
        }
        // All of it at once.
        let all = Settings::given(&[("PROVISION_REMOVE", "maybe"), ("PROVISION_CPUS", "none")], false).unwrap_err().to_string();
        assert_eq!(all, "PROVISION_CPUS must be a number of processors such as 2 or 1.5; PROVISION_REMOVE must be on or off");
        assert_eq!(wrong("PROVISION_SUBNETS", "10.84.0.0/29"), "PROVISION_SUBNET_SIZE must be a prefix length from the range's own (29) to 29, such as 28");
    }

    #[test]
    fn values_are_read_as_docker_and_the_scripts_do() {
        let bytes = |text: &str| Settings::given(&[("PROVISION_ALLOWANCE", text)], false).unwrap().allowance.bytes;
        assert_eq!([bytes("7"), bytes("7b"), bytes("7K"), bytes("7m"), bytes("7g"), bytes("7T")], [7, 7, 7 << 10, 7 << 20, 7 << 30, 7 << 40]);
        let settings = Settings::given(
            &[("PROVISION_GRACE_DAYS", "0.5"), ("PROVISION_SUBNETS", "0.0.0.0/0"), ("PROVISION_SUBNET_SIZE", "0"), ("PROVISION_ROUTES_CHECKED", "0.0.0.0/0")],
            false,
        )
        .unwrap();
        assert_eq!((settings.grace(), &*settings.subnet_size), (Duration::from_secs(12 * 60 * 60), "0"));
    }

    #[test]
    fn only_one_built_for_tests_obeys_the_settings_for_tests() {
        let given = [("PROVISION_TEST_SLEEP_YOUNG_SECONDS", "1"), ("PROVISION_TEST_SLEEP_STOPS_PER_HOUR", "100")];
        let settings = Settings::given(&given, false).unwrap();
        assert_eq!((settings.young_seconds, settings.stops_per_hour, &settings.not_obeyed[..]), (120, 6, &FOR_TESTS[..]));
        let settings = Settings::given(&given, true).unwrap();
        assert_eq!((settings.young_seconds, settings.stops_per_hour, &settings.not_obeyed[..]), (1, 100, &[][..]));
    }
}
