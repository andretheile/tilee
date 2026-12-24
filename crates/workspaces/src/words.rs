//! Kinds of things that have a word each in the database.

/// Makes an enum of each kind, with the word that stands for each of it.
macro_rules! words {
    ($($(#[$meta:meta])* $pub:vis enum $name:ident { $($(#[$one_meta:meta])* $one:ident = $word:literal),+ $(,)? })+) => {$(
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        $pub enum $name { $($(#[$one_meta])* $one),+ }

        impl $name {
            pub(crate) const fn word(self) -> &'static str {
                match self { $(Self::$one => $word),+ }
            }

            pub(crate) fn of(word: &str) -> Option<Self> {
                [$(Self::$one),+].into_iter().find(|one| one.word() == word)
            }
        }

        impl ::rusqlite::types::ToSql for $name {
            fn to_sql(&self, to: ::rusqlite::types::Assign<'_>) -> ::rusqlite::Result<()> {
                self.word().to_sql(to)
            }
        }

        impl ::rusqlite::types::FromSql for $name {
            fn column_result(value: ::rusqlite::types::ValueRef<'_>) -> ::rusqlite::types::FromSqlResult<Self> {
                Self::of(value.as_str()?).ok_or(::rusqlite::types::FromSqlError::InvalidType)
            }
        }
    )+};
}

pub(crate) use words;
