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
        ["host", folder, proxy] => host(folder, proxy),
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

/// The host `githost.test` behind the runner's proxy, with the certificate `ca.pem` in this folder. It has the
/// repositories in `git`, those below `/private` for `anna` with the password `secret` alone, and the wheels in `files`
/// as an index of packages. What the proxy is asked for, and every request, is a line on standard output.
#[tokio::main]
async fn host(folder: &str, proxy: &str) {
    use tilee_stand_ins::{Certificate, Reply, Web};
    let certificate = Certificate::of(&["githost.test"]);
    std::fs::write(format!("{folder}/ca.pem"), certificate.pem()).unwrap();
    let root = std::path::PathBuf::from(folder);
    let web = Web::start(Some(&certificate), move |asked| {
        println!("{} {} {}", asked.method, asked.path, asked.header("authorization").unwrap_or("-"));
        let root = root.clone();
        async move {
            if asked.path.starts_with("/private/") && asked.header("authorization") != Some("Basic YW5uYTpzZWNyZXQ=") {
                Reply::status(401).with("www-authenticate", "Basic realm=\"x\"")
            } else if let Some(name) = asked.path.strip_prefix("/simple/") {
                let wheels = std::fs::read_dir(root.join("files")).unwrap().map(|file| file.unwrap().file_name().into_string().unwrap());
                let name = name.trim_matches('/').replace('-', "_");
                Reply::ok(wheels.filter(|wheel| wheel.starts_with(&format!("{name}-"))).map(|wheel| format!("<a href=\"/files/{wheel}\">{wheel}</a>\n")).collect::<String>())
                    .with("content-type", "text/html")
            } else if asked.path.starts_with("/files/") {
                Reply::ok(std::fs::read(root.join(&asked.path[1..])).unwrap())
            } else {
                tokio::task::spawn_blocking(move || Reply::Raw(git(&root.join("git"), &asked))).await.unwrap()
            }
        }
    })
    .await;
    let listener = tokio::net::TcpListener::bind(proxy).await.unwrap();
    println!("listening");
    while let Ok((mut stream, _)) = listener.accept().await {
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
            let mut head = Vec::new();
            while !head.ends_with(b"\r\n\r\n") {
                head.push(stream.read_u8().await?);
            }
            println!("{}", String::from_utf8_lossy(&head).lines().next().unwrap_or_default());
            if !head.starts_with(b"CONNECT githost.test:443 ") {
                return stream.write_all(b"HTTP/1.1 403 No\r\n\r\n").await;
            }
            stream.write_all(b"HTTP/1.1 200 Yes\r\n\r\n").await?;
            tokio::io::copy_bidirectional(&mut stream, &mut tokio::net::TcpStream::connect(web.address).await?).await.map(drop)
        });
    }
}

/// What git's own program for a server answers to a request.
fn git(repositories: &std::path::Path, asked: &tilee_stand_ins::Asked) -> Vec<u8> {
    use std::process::{Command, Stdio};
    let (path, query) = asked.path.split_once('?').unwrap_or((&asked.path, ""));
    let mut backend = Command::new("git");
    backend.arg("http-backend").env("GIT_PROJECT_ROOT", repositories).env("GIT_HTTP_EXPORT_ALL", "1").env("PATH_INFO", path).env("QUERY_STRING", query);
    backend.env("REQUEST_METHOD", &asked.method).env("CONTENT_LENGTH", asked.body.len().to_string());
    for (name, header) in [("CONTENT_TYPE", "content-type"), ("HTTP_CONTENT_ENCODING", "content-encoding"), ("GIT_PROTOCOL", "git-protocol")] {
        backend.envs(asked.header(header).map(|value| (name, value)));
    }
    let mut backend = backend.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    backend.stdin.take().unwrap().write_all(&asked.body).unwrap();
    let said = backend.wait_with_output().unwrap().stdout;
    // It says its status as a header, if it is another than 200.
    let status = said.strip_prefix(b"Status: ").map_or("200 OK".into(), |said| String::from_utf8_lossy(said).lines().next().unwrap_or_default().to_owned());
    [format!("HTTP/1.1 {status}\r\nconnection: close\r\n").as_bytes(), &said].concat()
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
