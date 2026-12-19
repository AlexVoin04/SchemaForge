use crate::error::DbError;
use crate::models::DbEngine;

/// Safely quotes a single SQL identifier according to the target database dialect.
///
/// - PostgreSQL: wraps in `"..."` and doubles any embedded `"`.
/// - SQL Server: wraps in `[...]` and doubles any embedded `]`.
///
/// Rejects empty identifiers and identifiers containing NUL bytes (`\0`).
pub fn quote_identifier(engine: DbEngine, ident: &str) -> Result<String, DbError> {
    if ident.is_empty() {
        return Err(DbError::InvalidIdentifier(
            "identifier must not be empty".to_string(),
        ));
    }
    if ident.contains('\0') {
        return Err(DbError::InvalidIdentifier(
            "identifier must not contain NUL bytes".to_string(),
        ));
    }

    let quoted = match engine {
        DbEngine::Postgres => {
            let escaped = ident.replace('"', "\"\"");
            format!("\"{escaped}\"")
        }
        DbEngine::Mssql => {
            let escaped = ident.replace(']', "]]");
            format!("[{escaped}]")
        }
    };

    Ok(quoted)
}

/// Quotes a multi-part identifier (e.g. `["public", "students"]` -> `"public"."students"`).
pub fn quote_qualified_name(engine: DbEngine, parts: &[&str]) -> Result<String, DbError> {
    if parts.is_empty() {
        return Err(DbError::InvalidIdentifier(
            "qualified identifier must have at least one part".to_string(),
        ));
    }

    let mut out = Vec::with_capacity(parts.len());
    for part in parts {
        out.push(quote_identifier(engine, part)?);
    }
    Ok(out.join("."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postgres_quotes_simple_and_special_identifiers() {
        assert_eq!(
            quote_identifier(DbEngine::Postgres, "students").unwrap(),
            "\"students\""
        );
        assert_eq!(
            quote_identifier(DbEngine::Postgres, "User Groups").unwrap(),
            "\"User Groups\""
        );
        assert_eq!(
            quote_identifier(DbEngine::Postgres, "Студенты").unwrap(),
            "\"Студенты\""
        );
        assert_eq!(
            quote_identifier(DbEngine::Postgres, "schema.table").unwrap(),
            "\"schema.table\""
        );
    }

    #[test]
    fn postgres_escapes_sql_injection_payloads() {
        let payload = "users\"; DROP TABLE students; --";
        assert_eq!(
            quote_identifier(DbEngine::Postgres, payload).unwrap(),
            "\"users\"\"; DROP TABLE students; --\""
        );
        assert_eq!(
            quote_identifier(DbEngine::Postgres, "a\"\"b").unwrap(),
            "\"a\"\"\"\"b\""
        );
        assert_eq!(
            quote_identifier(DbEngine::Postgres, "\"").unwrap(),
            "\"\"\"\""
        );
    }

    #[test]
    fn mssql_quotes_simple_and_special_identifiers() {
        assert_eq!(
            quote_identifier(DbEngine::Mssql, "students").unwrap(),
            "[students]"
        );
        assert_eq!(
            quote_identifier(DbEngine::Mssql, "User Groups").unwrap(),
            "[User Groups]"
        );
        assert_eq!(
            quote_identifier(DbEngine::Mssql, "Студенты").unwrap(),
            "[Студенты]"
        );
        assert_eq!(
            quote_identifier(DbEngine::Mssql, "dbo.table").unwrap(),
            "[dbo.table]"
        );
    }

    #[test]
    fn mssql_escapes_sql_injection_payloads() {
        let payload = "users]; DROP TABLE students; --";
        assert_eq!(
            quote_identifier(DbEngine::Mssql, payload).unwrap(),
            "[users]]; DROP TABLE students; --]"
        );
        assert_eq!(
            quote_identifier(DbEngine::Mssql, "a]]b").unwrap(),
            "[a]]]]b]"
        );
        assert_eq!(
            quote_identifier(DbEngine::Mssql, "a[b]c").unwrap(),
            "[a[b]]c]"
        );
        assert_eq!(quote_identifier(DbEngine::Mssql, "]").unwrap(), "[]]]");
    }

    #[test]
    fn rejects_empty_and_nul_bytes() {
        for engine in [DbEngine::Postgres, DbEngine::Mssql] {
            assert!(matches!(
                quote_identifier(engine, ""),
                Err(DbError::InvalidIdentifier(_))
            ));
            assert!(matches!(
                quote_identifier(engine, "users\0admin"),
                Err(DbError::InvalidIdentifier(_))
            ));
        }
    }

    #[test]
    fn qualified_names_quote_each_segment() {
        assert_eq!(
            quote_qualified_name(DbEngine::Postgres, &["public", "students"]).unwrap(),
            "\"public\".\"students\""
        );
        assert_eq!(
            quote_qualified_name(DbEngine::Mssql, &["college", "dbo", "grades]--"]).unwrap(),
            "[college].[dbo].[grades]]--]"
        );
        assert!(matches!(
            quote_qualified_name(DbEngine::Postgres, &[]),
            Err(DbError::InvalidIdentifier(_))
        ));
        assert!(matches!(
            quote_qualified_name(DbEngine::Postgres, &["public", ""]),
            Err(DbError::InvalidIdentifier(_))
        ));
    }
}
