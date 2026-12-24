/// Why a question has no answer. Nothing here quotes what an account stored.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("the store is closed")]
    Closed,
    #[error("invalid account id: {0:?}")]
    Account(String),
    #[error("not a question of the store: {0}")]
    Question(#[from] serde_json::Error),
    #[error("{file} has another form than this hub writes ({found}); it was not opened, and nothing in it was changed")]
    OtherForm { file: String, found: String },
    #[error("the stored widget data ({total} bytes) exceeds this server's data limit ({limit} bytes)")]
    OverLimit { total: i64, limit: i64 },
    #[error("the account's records were changed by another process since they were read")]
    Outdated,
    #[error("the question ended before it was answered")]
    Panicked,
    #[error(transparent)]
    Database(#[from] rusqlite::Error),
    #[error(transparent)]
    File(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;
