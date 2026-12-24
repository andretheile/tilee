//! What the tests of the container run inside it: a stand-in for the runner, and somebody who asks a service.

use std::io::{BufRead as _, BufReader, Read as _, Seek as _, Write as _};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::os::fd::{AsFd as _, BorrowedFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt as _;
use std::time::Duration;

use rustix::fs::{MemfdFlags, memfd_create};
use rustix::net::sockopt::socket_peercred;
use rustix::net::{SendAncillaryBuffer, SendAncillaryMessage, SendFlags, sendmsg};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["runner"] => runner(),
        ["ask", service, files, request, input] => ask(service, files.parse().unwrap(), request, input),
        ["opened", service, path] => opened(service, path),
        ["listen", address] => listen(address),
        ["connect", address] => println!("{}", connect(address)),
        ["after", file, program, ref args @ ..] => after(file, program, args),
        _ => panic!("{args:?}?"),
    }
}

/// Takes what the start hands over, and answers bin/board with what it says and who it is. Lines of JSON go to the
/// database's supervisor, and its answers come back; what it says by itself is written.
fn runner() {
    let handed = tilee_workspace::start::handed().unwrap();
    println!("handed {:?} {:?} {}", handed.role, handed.files, handed.token.display());
    let mut database = handed.database;
    let (tell, answers) = std::sync::mpsc::channel();
    if let Some(database) = &database {
        let says = BufReader::new(database.try_clone().unwrap());
        std::thread::spawn(move || {
            for line in says.lines().map_while(Result::ok) {
                if line.starts_with("{\"id\"") { tell.send(line).unwrap() } else { println!("database says {line}") }
            }
        });
    }
    for socket in handed.front.incoming() {
        let mut socket = socket.unwrap();
        let mut said = String::new();
        socket.read_to_string(&mut said).unwrap();
        if let Some(database) = database.as_mut().filter(|_| said.starts_with('{')) {
            database.write_all(said.as_bytes()).unwrap();
            for answer in answers.iter().take(said.lines().count()) {
                writeln!(socket, "{answer}").unwrap();
            }
        } else {
            write!(socket, "{} says {said}", socket_peercred(&socket).unwrap().uid).unwrap();
        }
    }
}

/// Sends one request, with so many files: the first holds `input`, and the others are this process's standard error.
/// It writes each answer, and sends on what it reads, until it is told to go away.
fn ask(service: &str, files: usize, request: &str, input: &str) {
    let socket = match UnixStream::connect(format!("/run/board/{service}/exec.sock")) {
        Ok(socket) => socket,
        Err(error) => return println!("no way: {error}"),
    };
    let (mut first, error) = (std::fs::File::from(memfd_create("input", MemfdFlags::CLOEXEC).unwrap()), std::io::stderr());
    first.write_all(input.as_bytes()).unwrap();
    first.rewind().unwrap();
    let files: Vec<BorrowedFd<'_>> = (0..files).map(|n| if n == 0 { first.as_fd() } else { error.as_fd() }).collect();
    let mut space = [std::mem::MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(253))];
    let mut control = SendAncillaryBuffer::new(&mut space);
    if !files.is_empty() {
        assert!(control.push(SendAncillaryMessage::ScmRights(&files)));
    }
    let mut there = socket.try_clone().unwrap();
    // A service that refuses early hears no more.
    let sent = sendmsg(&socket, &[std::io::IoSlice::new(request.as_bytes())], &mut control, SendFlags::empty()).unwrap_or(request.len());
    let _ = there.write_all(&request.as_bytes()[sent..]);
    std::thread::spawn(move || {
        for line in std::io::stdin().lines() {
            match line.unwrap().as_str() {
                "go away" => std::process::exit(0),
                line => drop(writeln!(there, "{line}")),
            }
        }
    });
    for answer in BufReader::new(socket).lines() {
        match answer {
            Ok(answer) => println!("{answer}"),
            Err(error) => return println!("cut off: {error}"),
        }
    }
}

/// Has a service's user open a file, and reads it as the runner does.
fn opened(service: &str, path: &str) {
    let service = UnixStream::connect(format!("/run/board/{service}/exec.sock")).unwrap();
    let (mine, its) = UnixStream::pair().unwrap();
    let (nothing, error) = (std::fs::File::open("/dev/null").unwrap(), std::io::stderr());
    let request = format!("{{\"argv\": [\"/opt/board/runner/exec/board-open\", {path:?}], \"cwd\": \"/\"}}\n");
    let mut space = [std::mem::MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(3))];
    let mut control = SendAncillaryBuffer::new(&mut space);
    let files = [nothing.as_fd(), its.as_fd(), error.as_fd()];
    assert!(control.push(SendAncillaryMessage::ScmRights(&files)));
    sendmsg(&service, &[std::io::IoSlice::new(request.as_bytes())], &mut control, SendFlags::empty()).unwrap();
    drop(its);
    match tilee_workspace::open::receive(&mine) {
        Ok(mut file) => println!("{}", std::io::read_to_string(&mut file).unwrap()),
        Err(refusal) => println!("{}: {refusal}", refusal.code),
    }
}

/// Becomes a program once there is a file: an agent's CLI that starts a command when its run has been named.
fn after(file: &str, program: &str, args: &[&str]) {
    while !std::path::Path::new(file).exists() {
        std::thread::sleep(Duration::from_millis(5));
    }
    panic!("{program}: {}", std::process::Command::new(program).args(args).exec());
}

/// Tells everybody who comes who is here.
fn listen(address: &str) {
    let listener = TcpListener::bind(address).unwrap();
    println!("listening");
    for stream in listener.incoming() {
        let _ = write!(stream.unwrap(), "uid {}", rustix::process::getuid());
    }
}

fn connect(address: &str) -> String {
    const WAIT: Duration = Duration::from_millis(700);
    let address: SocketAddr = address.parse().unwrap();
    let said = TcpStream::connect_timeout(&address, WAIT).and_then(|mut stream| {
        let mut said = String::new();
        stream.set_read_timeout(Some(WAIT))?;
        stream.shutdown(Shutdown::Write)?;
        stream.read_to_string(&mut said).map(|_| said)
    });
    said.unwrap_or_else(|error| format!("{:?}", error.kind()))
}
