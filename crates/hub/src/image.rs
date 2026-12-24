//! What whoever runs the hub's image asks the program about, beside the hub: Docker whether it is well, and the deployer
//! whether it can go on with the data that is there.

use std::time::Duration;

use tilee_kit::settings::{Env, Wrong};
use tilee_storage::Tables;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::time::timeout;

const PATIENCE: Duration = Duration::from_secs(4);

/// Whether the hub that runs here with these settings answers that it is well.
pub async fn is_well(env: &Env) -> bool {
    let Ok(port) = env.port("PORT", 4400) else { return false };
    let asked = async {
        let mut hub = TcpStream::connect(("127.0.0.1", port)).await?;
        hub.write_all(format!("GET /api/health HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n").as_bytes()).await?;
        let mut answer = [0; 12];
        hub.read_exact(&mut answer).await?;
        Ok::<_, std::io::Error>(answer == *b"HTTP/1.1 200")
    };
    matches!(timeout(PATIENCE, asked).await, Ok(Ok(true)))
}

/// The version of the data that is here (`none` without any), the one this hub brings it to, and the oldest it takes. It
/// changes nothing.
pub fn data_versions(env: &Env) -> Result<String, Wrong> {
    let file = env.folder("DATA_DIR", "data")?.join("hub.sqlite");
    let found = Tables::found(&file).map_err(|error| Wrong(format!("{} cannot be read ({error})", file.display())))?;
    let found = found.map_or_else(|| "none".to_owned(), |version| version.to_string());
    Ok(format!("{found} {} {}", Tables::HUB.newest(), Tables::HUB.oldest()))
}
