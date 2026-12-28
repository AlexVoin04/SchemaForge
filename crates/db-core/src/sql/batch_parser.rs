use crate::models::DbEngine;

/// A single executable SQL batch/statement extracted from a script,
/// along with its 1-based starting line and 0-based char offset in the original text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedBatch {
    pub sql: String,
    pub start_line: u32,
    pub start_offset: usize,
}

/// Splits a SQL script into executable batches according to the target database dialect:
/// - **SQL Server (`DbEngine::Mssql`):** splits on standalone `GO [count]` lines outside
///   strings, identifiers, and comments.
/// - **PostgreSQL (`DbEngine::Postgres`):** splits on top-level `;` outside strings
///   (including `E'...'`), identifiers, dollar-quoted blocks (`$$...$$`, `$tag$...$tag$`),
///   and comments (including nested `/* ... */`).
pub fn split_batches(engine: DbEngine, sql: &str) -> Vec<ParsedBatch> {
    match engine {
        DbEngine::Mssql => split_mssql_batches(sql),
        DbEngine::Postgres => split_postgres_statements(sql),
    }
}

/// Converts a 1-based character position (as reported by PostgreSQL `ErrorPosition`)
/// into a 1-based `(line, column)` pair within `sql`.
pub fn offset_to_line_col(sql: &str, char_pos_1based: u32) -> (u32, u32) {
    if char_pos_1based == 0 {
        return (1, 1);
    }
    let target = (char_pos_1based - 1) as usize;
    let mut line: u32 = 1;
    let mut col: u32 = 1;

    for (idx, ch) in sql.chars().enumerate() {
        if idx >= target {
            break;
        }
        if ch == '\n' {
            line += 1;
            col = 1;
        } else if ch != '\r' {
            col += 1;
        }
    }

    (line, col)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum LexState {
    Normal,
    SingleQuote { escape_backslash: bool },
    DoubleQuote,
    BracketIdent,
    LineComment,
    BlockComment { depth: usize },
    DollarQuote { tag: String },
}

fn is_dollar_tag_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b >= 0x80
}

fn is_dollar_tag_cont(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80
}

/// Checks if `bytes[pos..]` starts a valid PostgreSQL dollar-quote delimiter (`$$` or `$tag$`).
/// Returns `Some((tag_including_dollars, total_byte_len))` on match.
fn try_parse_dollar_tag(bytes: &[u8], pos: usize) -> Option<(String, usize)> {
    if bytes.get(pos).copied() != Some(b'$') {
        return None;
    }
    let len = bytes.len();
    if pos + 1 < len && bytes[pos + 1] == b'$' {
        return Some(("$$".to_string(), 2));
    }
    if pos + 1 >= len || !is_dollar_tag_start(bytes[pos + 1]) {
        return None;
    }
    let mut j = pos + 2;
    while j < len && is_dollar_tag_cont(bytes[j]) {
        j += 1;
    }
    if j < len && bytes[j] == b'$' {
        let slice = std::str::from_utf8(&bytes[pos..=j]).ok()?;
        Some((slice.to_string(), j - pos + 1))
    } else {
        None
    }
}

/// Checks whether a chunk contains meaningful SQL (not just whitespace and comments).
fn has_meaningful_sql(chunk: &str, engine: DbEngine) -> bool {
    let bytes = chunk.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut block_depth: usize = 0;

    while i < len {
        if block_depth > 0 {
            if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                block_depth += 1;
                i += 2;
            } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                block_depth -= 1;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }

        if bytes[i].is_ascii_whitespace() {
            i += 1;
            continue;
        }

        if bytes[i] == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            block_depth = 1;
            i += 2;
            continue;
        }

        if engine == DbEngine::Postgres && bytes[i] == b';' {
            i += 1;
            continue;
        }

        return true;
    }

    false
}

/// Computes the trimmed SQL plus its adjusted 1-based start line and 0-based char offset.
fn make_batch(full_sql: &str, byte_start: usize, byte_end: usize, engine: DbEngine) -> Option<ParsedBatch> {
    let raw = &full_sql[byte_start..byte_end];
    if !has_meaningful_sql(raw, engine) {
        return None;
    }

    let leading_ws = raw.len() - raw.trim_start().len();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let effective_start = byte_start + leading_ws;
    let prefix = &full_sql[..effective_start];
    let start_line = prefix.bytes().filter(|&b| b == b'\n').count() as u32 + 1;
    let start_offset = prefix.chars().count();

    Some(ParsedBatch {
        sql: trimmed.to_string(),
        start_line,
        start_offset,
    })
}

/// Splits a PostgreSQL script into individual statements on top-level `;`.
fn split_postgres_statements(sql: &str) -> Vec<ParsedBatch> {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut state = LexState::Normal;
    let mut batches = Vec::new();
    let mut seg_start = 0;
    let mut i = 0;

    while i < len {
        match &mut state {
            LexState::Normal => {
                let b = bytes[i];
                if b == b';' {
                    if let Some(batch) = make_batch(sql, seg_start, i, DbEngine::Postgres) {
                        batches.push(batch);
                    }
                    i += 1;
                    seg_start = i;
                    continue;
                }
                if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
                    state = LexState::LineComment;
                    i += 2;
                    continue;
                }
                if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                    state = LexState::BlockComment { depth: 1 };
                    i += 2;
                    continue;
                }
                // PostgreSQL E'...' escape string literal
                if (b == b'E' || b == b'e') && i + 1 < len && bytes[i + 1] == b'\'' {
                    let prev_is_ident = i > 0
                        && (bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_' || bytes[i - 1] == b'$');
                    if !prev_is_ident {
                        state = LexState::SingleQuote {
                            escape_backslash: true,
                        };
                        i += 2;
                        continue;
                    }
                }
                if b == b'\'' {
                    state = LexState::SingleQuote {
                        escape_backslash: false,
                    };
                    i += 1;
                    continue;
                }
                if b == b'"' {
                    state = LexState::DoubleQuote;
                    i += 1;
                    continue;
                }
                if b == b'$' {
                    if let Some((tag, tag_len)) = try_parse_dollar_tag(bytes, i) {
                        state = LexState::DollarQuote { tag };
                        i += tag_len;
                        continue;
                    }
                }
                i += 1;
            }
            LexState::SingleQuote { escape_backslash } => {
                if *escape_backslash && bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2;
                    } else {
                        state = LexState::Normal;
                        i += 1;
                    }
                } else {
                    i += 1;
                }
            }
            LexState::DoubleQuote => {
                if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        i += 2;
                    } else {
                        state = LexState::Normal;
                        i += 1;
                    }
                } else {
                    i += 1;
                }
            }
            LexState::LineComment => {
                if bytes[i] == b'\n' {
                    state = LexState::Normal;
                }
                i += 1;
            }
            LexState::BlockComment { depth } => {
                if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                    *depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    *depth -= 1;
                    i += 2;
                    if *depth == 0 {
                        state = LexState::Normal;
                    }
                } else {
                    i += 1;
                }
            }
            LexState::DollarQuote { tag } => {
                let tag_bytes = tag.as_bytes();
                if i + tag_bytes.len() <= len && &bytes[i..i + tag_bytes.len()] == tag_bytes {
                    i += tag_bytes.len();
                    state = LexState::Normal;
                } else {
                    i += 1;
                }
            }
            LexState::BracketIdent => {
                // Not used in PostgreSQL
                state = LexState::Normal;
                i += 1;
            }
        }
    }

    if seg_start < len {
        if let Some(batch) = make_batch(sql, seg_start, len, DbEngine::Postgres) {
            batches.push(batch);
        }
    }

    batches
}

/// Checks if a single line (without trailing `\r` or `\n`) is a standalone SQL Server `GO [count]` directive.
/// Returns `Some(repeat_count)` if it is a valid `GO` batch separator line.
fn parse_mssql_go_line(line: &str) -> Option<usize> {
    let trimmed = line.trim_start();
    if trimmed.len() < 2 {
        return None;
    }
    if !trimmed.as_bytes()[..2].eq_ignore_ascii_case(b"GO") {
        return None;
    }

    let mut rest = &trimmed[2..];
    // `GO` must be followed by end-of-line, whitespace, or a comment start (`--` or `/*`).
    if let Some(first) = rest.bytes().next() {
        let ok_boundary = first.is_ascii_whitespace()
            || rest.starts_with("--")
            || rest.starts_with("/*");
        if !ok_boundary {
            return None;
        }
    }

    rest = rest.trim_start();
    if rest.is_empty() || rest.starts_with("--") {
        return Some(1);
    }

    // Optional repeat count: `GO 5`
    let mut repeat: usize = 1;
    let digit_end = rest
        .bytes()
        .take_while(|b| b.is_ascii_digit())
        .count();

    if digit_end > 0 {
        let num_str = &rest[..digit_end];
        repeat = num_str.parse::<usize>().ok()?.clamp(1, 100);
        rest = &rest[digit_end..];
        if let Some(first) = rest.bytes().next() {
            let ok_boundary = first.is_ascii_whitespace()
                || rest.starts_with("--")
                || rest.starts_with("/*");
            if !ok_boundary {
                return None;
            }
        }
        rest = rest.trim_start();
    }

    // Only optional inline comments/whitespace may remain on the line.
    while !rest.is_empty() {
        if rest.starts_with("--") {
            return Some(repeat);
        }
        if rest.starts_with("/*") {
            if let Some(close_idx) = rest[2..].find("*/") {
                rest = rest[2 + close_idx + 2..].trim_start();
                continue;
            } else {
                // Unclosed block comment on a GO line — treat conservatively as not a separator
                return None;
            }
        }
        return None;
    }

    Some(repeat)
}

/// Splits a T-SQL script into batches on standalone `GO [count]` lines
/// strictly outside strings, identifiers, and comments.
fn split_mssql_batches(sql: &str) -> Vec<ParsedBatch> {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut state = LexState::Normal;
    let mut batches = Vec::new();
    let mut seg_start = 0;
    let mut line_start = 0;

    while line_start < len {
        // Find end of current line
        let mut line_end = line_start;
        while line_end < len && bytes[line_end] != b'\n' {
            line_end += 1;
        }
        let next_line_start = if line_end < len { line_end + 1 } else { len };
        let line_slice = sql[line_start..line_end].trim_end_matches('\r');

        // Only if we enter this line in Normal state can it be a standalone GO separator.
        if state == LexState::Normal {
            if let Some(repeat_count) = parse_mssql_go_line(line_slice) {
                if let Some(batch) = make_batch(sql, seg_start, line_start, DbEngine::Mssql) {
                    for _ in 0..repeat_count {
                        batches.push(batch.clone());
                    }
                }
                seg_start = next_line_start;
                line_start = next_line_start;
                continue;
            }
        }

        // Advance lexer state across this line (including its newline)
        let mut i = line_start;
        while i < next_line_start {
            match &mut state {
                LexState::Normal => {
                    let b = bytes[i];
                    if b == b'-' && i + 1 < next_line_start && bytes[i + 1] == b'-' {
                        state = LexState::LineComment;
                        i += 2;
                        continue;
                    }
                    if b == b'/' && i + 1 < next_line_start && bytes[i + 1] == b'*' {
                        state = LexState::BlockComment { depth: 1 };
                        i += 2;
                        continue;
                    }
                    if b == b'\'' {
                        state = LexState::SingleQuote {
                            escape_backslash: false,
                        };
                        i += 1;
                        continue;
                    }
                    if b == b'"' {
                        state = LexState::DoubleQuote;
                        i += 1;
                        continue;
                    }
                    if b == b'[' {
                        state = LexState::BracketIdent;
                        i += 1;
                        continue;
                    }
                    i += 1;
                }
                LexState::SingleQuote { .. } => {
                    if bytes[i] == b'\'' {
                        if i + 1 < len && bytes[i + 1] == b'\'' {
                            i += 2;
                        } else {
                            state = LexState::Normal;
                            i += 1;
                        }
                    } else {
                        i += 1;
                    }
                }
                LexState::DoubleQuote => {
                    if bytes[i] == b'"' {
                        if i + 1 < len && bytes[i + 1] == b'"' {
                            i += 2;
                        } else {
                            state = LexState::Normal;
                            i += 1;
                        }
                    } else {
                        i += 1;
                    }
                }
                LexState::BracketIdent => {
                    if bytes[i] == b']' {
                        if i + 1 < len && bytes[i + 1] == b']' {
                            i += 2;
                        } else {
                            state = LexState::Normal;
                            i += 1;
                        }
                    } else {
                        i += 1;
                    }
                }
                LexState::LineComment => {
                    if bytes[i] == b'\n' {
                        state = LexState::Normal;
                    }
                    i += 1;
                }
                LexState::BlockComment { depth } => {
                    if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                        *depth += 1;
                        i += 2;
                    } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                        *depth -= 1;
                        i += 2;
                        if *depth == 0 {
                            state = LexState::Normal;
                        }
                    } else {
                        i += 1;
                    }
                }
                LexState::DollarQuote { .. } => {
                    state = LexState::Normal;
                    i += 1;
                }
            }
        }

        line_start = next_line_start;
    }

    if seg_start < len {
        if let Some(batch) = make_batch(sql, seg_start, len, DbEngine::Mssql) {
            batches.push(batch);
        }
    }

    batches
}

#[derive(Debug, PartialEq, Eq)]
enum PgSqlToken {
    Word(String),
    QuotedIdent(String),
    Semicolon,
    Other,
}

fn is_pg_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b >= 0x80
}

fn is_pg_ident_cont(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80
}

fn next_pg_token(sql: &str, pos: &mut usize) -> Option<PgSqlToken> {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = *pos;

    // Skip whitespace, line comments (`-- ...`), and nested block comments (`/* ... */`).
    loop {
        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i + 1 < len && bytes[i] == b'-' && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if i + 1 < len && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            let mut depth: usize = 1;
            i += 2;
            while i < len && depth > 0 {
                if i + 1 < len && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                } else if i + 1 < len && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if depth > 0 {
                *pos = len;
                return None;
            }
            continue;
        }
        break;
    }

    if i >= len {
        *pos = len;
        return None;
    }

    let b = bytes[i];

    if b == b';' {
        *pos = i + 1;
        return Some(PgSqlToken::Semicolon);
    }

    // Double-quoted identifier: preserve exact case and unescape `""` -> `"`.
    if b == b'"' {
        i += 1;
        let mut out = String::new();
        while i < len {
            if bytes[i] == b'"' {
                if i + 1 < len && bytes[i + 1] == b'"' {
                    out.push('"');
                    i += 2;
                } else {
                    *pos = i + 1;
                    return Some(PgSqlToken::QuotedIdent(out));
                }
            } else {
                let ch = sql[i..].chars().next()?;
                out.push(ch);
                i += ch.len_utf8();
            }
        }
        *pos = len;
        return None;
    }

    // PostgreSQL escape string literal `E'...'` / `e'...'`.
    if (b == b'E' || b == b'e') && i + 1 < len && bytes[i + 1] == b'\'' {
        i += 2;
        while i < len {
            if bytes[i] == b'\\' && i + 1 < len {
                i += 2;
            } else if bytes[i] == b'\'' {
                if i + 1 < len && bytes[i + 1] == b'\'' {
                    i += 2;
                } else {
                    i += 1;
                    break;
                }
            } else {
                i += 1;
            }
        }
        *pos = i;
        return Some(PgSqlToken::Other);
    }

    // Standard single-quoted string literal `'...'`.
    if b == b'\'' {
        i += 1;
        while i < len {
            if bytes[i] == b'\'' {
                if i + 1 < len && bytes[i + 1] == b'\'' {
                    i += 2;
                } else {
                    i += 1;
                    break;
                }
            } else {
                i += 1;
            }
        }
        *pos = i;
        return Some(PgSqlToken::Other);
    }

    // Dollar-quoted literal `$$...$$` or `$tag$...$tag$`.
    if b == b'$' {
        if let Some((tag, tag_len)) = try_parse_dollar_tag(bytes, i) {
            i += tag_len;
            let tag_bytes = tag.as_bytes();
            while i < len {
                if i + tag_bytes.len() <= len && &bytes[i..i + tag_bytes.len()] == tag_bytes {
                    i += tag_bytes.len();
                    break;
                }
                i += 1;
            }
            *pos = i;
            return Some(PgSqlToken::Other);
        }
        *pos = i + 1;
        return Some(PgSqlToken::Other);
    }

    // Unquoted identifier or keyword.
    if is_pg_ident_start(b) {
        let start = i;
        i += 1;
        while i < len && is_pg_ident_cont(bytes[i]) {
            i += 1;
        }
        *pos = i;
        return Some(PgSqlToken::Word(sql[start..i].to_string()));
    }

    // Any other token (digits, operators, punctuation).
    let ch = sql[i..].chars().next()?;
    *pos = i + ch.len_utf8();
    Some(PgSqlToken::Other)
}

/// Extracts the target database name from a PostgreSQL `CREATE DATABASE` statement batch.
///
/// - Ignores line comments (`-- ...`), nested block comments (`/* ... */`), string literals
///   (`'...'`, `E'...'`), and dollar-quoted blocks (`$$...$$`, `$tag$...$tag$`).
/// - Applies PostgreSQL identifier case folding:
///   - Unquoted identifiers (`CREATE DATABASE ShopDB;`) are folded to ASCII lowercase (`"shopdb"`).
///   - Double-quoted identifiers (`CREATE DATABASE "My""DB";`) preserve exact case and unescape
///     doubled quotes (`"My\"DB"`).
/// - Returns `None` if the batch is not a top-level `CREATE DATABASE <name>` statement.
pub fn extract_pg_create_database_name(sql: &str) -> Option<String> {
    let mut pos = 0;

    let first = loop {
        match next_pg_token(sql, &mut pos)? {
            PgSqlToken::Semicolon => continue,
            tok => break tok,
        }
    };

    match first {
        PgSqlToken::Word(w) if w.eq_ignore_ascii_case("CREATE") => {}
        _ => return None,
    }

    match next_pg_token(sql, &mut pos)? {
        PgSqlToken::Word(w) if w.eq_ignore_ascii_case("DATABASE") => {}
        _ => return None,
    }

    match next_pg_token(sql, &mut pos)? {
        PgSqlToken::Word(ident) if !ident.is_empty() => Some(ident.to_ascii_lowercase()),
        PgSqlToken::QuotedIdent(ident) if !ident.is_empty() => Some(ident),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mssql_splits_on_go_case_insensitive_and_crlf() {
        let script = "SELECT 1;\r\nGO\r\n  go  \r\nSELECT 2;\nGo -- comment\nSELECT 3;";
        let batches = split_batches(DbEngine::Mssql, script);
        assert_eq!(batches.len(), 3);
        assert_eq!(batches[0].sql, "SELECT 1;");
        assert_eq!(batches[0].start_line, 1);
        assert_eq!(batches[1].sql, "SELECT 2;");
        assert_eq!(batches[1].start_line, 4);
        assert_eq!(batches[2].sql, "SELECT 3;");
        assert_eq!(batches[2].start_line, 6);
    }

    #[test]
    fn mssql_ignores_go_inside_strings_comments_and_identifiers() {
        let script = r#"
SELECT 'line 1
GO
line 3' AS txt;
/*
GO
/* nested
GO
*/
*/
-- GO
SELECT [col
GO
name], "quoted
GO
ident" FROM dbo.t;
SELECT 'GOTO is not GO';
GO
SELECT 42;
"#;
        let batches = split_batches(DbEngine::Mssql, script);
        assert_eq!(batches.len(), 2);
        assert!(batches[0].sql.contains("SELECT 'line 1\nGO\nline 3'"));
        assert!(batches[0].sql.contains("SELECT 'GOTO is not GO';"));
        assert_eq!(batches[1].sql, "SELECT 42;");
    }

    #[test]
    fn mssql_does_not_split_go_on_same_line_or_prefix_word() {
        let script = "SELECT 1; GO\nGOTO done;\ndone:\nSELECT 2;";
        let batches = split_batches(DbEngine::Mssql, script);
        assert_eq!(batches.len(), 1);
        assert!(batches[0].sql.contains("GOTO done;"));
    }

    #[test]
    fn mssql_supports_go_repeat_count_and_inline_block_comment() {
        let script = "INSERT INTO log VALUES (1);\nGO 3 /* repeat 3 times */\nSELECT COUNT(*) FROM log;";
        let batches = split_batches(DbEngine::Mssql, script);
        assert_eq!(batches.len(), 4);
        assert_eq!(batches[0].sql, "INSERT INTO log VALUES (1);");
        assert_eq!(batches[1].sql, "INSERT INTO log VALUES (1);");
        assert_eq!(batches[2].sql, "INSERT INTO log VALUES (1);");
        assert_eq!(batches[3].sql, "SELECT COUNT(*) FROM log;");
    }

    #[test]
    fn postgres_splits_simple_statements_and_tracks_lines() {
        let script = "SELECT 1;\n\nSELECT 2;\nSELECT 3";
        let batches = split_batches(DbEngine::Postgres, script);
        assert_eq!(batches.len(), 3);
        assert_eq!(batches[0].sql, "SELECT 1");
        assert_eq!(batches[0].start_line, 1);
        assert_eq!(batches[1].sql, "SELECT 2");
        assert_eq!(batches[1].start_line, 3);
        assert_eq!(batches[2].sql, "SELECT 3");
        assert_eq!(batches[2].start_line, 4);
    }

    #[test]
    fn postgres_preserves_dollar_quoted_functions_and_tagged_blocks() {
        let script = r#"
CREATE OR REPLACE FUNCTION public.calc(a int) RETURNS int AS $$
DECLARE
    res int;
BEGIN
    res := a + 1;
    RETURN res;
END;
$$ LANGUAGE plpgsql;

DO $outer$
BEGIN
    PERFORM $inner$SELECT 'a;b';$$not closed$$$inner$;
END;
$outer$;

SELECT public.calc(10);
"#;
        let batches = split_batches(DbEngine::Postgres, script);
        assert_eq!(batches.len(), 3);
        assert!(batches[0].sql.starts_with("CREATE OR REPLACE FUNCTION"));
        assert!(batches[0].sql.contains("res := a + 1;"));
        assert!(batches[1].sql.starts_with("DO $outer$"));
        assert!(batches[1].sql.contains("$inner$SELECT 'a;b';$$not closed$$$inner$"));
        assert_eq!(batches[2].sql, "SELECT public.calc(10)");
    }

    #[test]
    fn postgres_handles_strings_escape_strings_positional_params_and_nested_comments() {
        let script = r#"
SELECT 'semi;colon', 'it''s;fine', E'escaped\';quote', "col;name", $1 + $2;
/* outer comment ;
   /* inner comment ; */
   still comment ; */
-- line comment ;
SELECT 99;
"#;
        let batches = split_batches(DbEngine::Postgres, script);
        assert_eq!(batches.len(), 2);
        assert!(batches[0].sql.contains("E'escaped\\';quote'"));
        assert!(batches[0].sql.contains("$1 + $2"));
        assert!(batches[1].sql.ends_with("SELECT 99"));
    }

    #[test]
    fn skips_comment_only_and_empty_scripts() {
        assert!(split_batches(DbEngine::Postgres, "  -- only comment\n/* block */  ; ").is_empty());
        assert!(split_batches(DbEngine::Mssql, "   \nGO\n-- just a comment\nGO\n").is_empty());
    }

    #[test]
    fn offset_to_line_col_computes_accurate_coordinates() {
        let sql = "SELECT 1\nFROM missing_table\nWHERE id = 5";
        assert_eq!(offset_to_line_col(sql, 1), (1, 1));
        assert_eq!(offset_to_line_col(sql, 10), (2, 1));
        assert_eq!(offset_to_line_col(sql, 15), (2, 6));
    }

    #[test]
    fn pg_create_database_detector_handles_case_folding_quotes_and_options() {
        assert_eq!(
            extract_pg_create_database_name("CREATE DATABASE shopdb;"),
            Some("shopdb".to_string())
        );
        assert_eq!(
            extract_pg_create_database_name("CREATE DATABASE ShopDB WITH OWNER = test;"),
            Some("shopdb".to_string())
        );
        assert_eq!(
            extract_pg_create_database_name(r#"CREATE DATABASE "MyDB";"#),
            Some("MyDB".to_string())
        );
        assert_eq!(
            extract_pg_create_database_name(r#"CREATE DATABASE "a""b";"#),
            Some(r#"a"b"#.to_string())
        );
        assert_eq!(
            extract_pg_create_database_name(
                "  -- leading\nCREATE\n  /* nested /* comment */ */\n  DATABASE\n  -- mid\n  \"Shop DB\" WITH ENCODING = 'UTF8' TEMPLATE = template0;"
            ),
            Some("Shop DB".to_string())
        );
        assert_eq!(
            extract_pg_create_database_name("create\tdatabase\r\nLab_2026"),
            Some("lab_2026".to_string())
        );
    }

    #[test]
    fn pg_create_database_detector_ignores_comments_strings_dollar_quotes_and_non_create_db() {
        assert_eq!(
            extract_pg_create_database_name("-- CREATE DATABASE fake;\nSELECT 1;"),
            None
        );
        assert_eq!(
            extract_pg_create_database_name(
                "/* CREATE DATABASE fake; /* nested CREATE DATABASE fake2; */ */ SELECT 1;"
            ),
            None
        );
        assert_eq!(
            extract_pg_create_database_name("SELECT 'CREATE DATABASE fake';"),
            None
        );
        assert_eq!(
            extract_pg_create_database_name(r"SELECT E'CREATE \' DATABASE fake';"),
            None
        );
        assert_eq!(
            extract_pg_create_database_name(
                "DO $$ BEGIN PERFORM 'CREATE DATABASE fake'; END $$;"
            ),
            None
        );
        assert_eq!(
            extract_pg_create_database_name(
                "SELECT $tag$CREATE DATABASE fake;$tag$;"
            ),
            None
        );
        assert_eq!(
            extract_pg_create_database_name("CREATE TABLE shopdb (id int);"),
            None
        );
        assert_eq!(extract_pg_create_database_name("CREATE DATABASE;"), None);
        assert_eq!(extract_pg_create_database_name(r#"CREATE DATABASE "";"#), None);
        assert_eq!(
            extract_pg_create_database_name(r#"CREATE DATABASE "unclosed"#),
            None
        );
    }

    #[test]
    fn pg_create_database_detector_across_multiple_batches() {
        let script = r#"
-- Batch 1: comment mentioning CREATE DATABASE ignored
SELECT 'CREATE DATABASE fake_in_str';
CREATE DATABASE ShopDB WITH OWNER = student;
GRANT CONNECT ON DATABASE shopdb TO PUBLIC;
DO $$
BEGIN
    PERFORM 'CREATE DATABASE fake_in_dollar';
END;
$$;
CREATE DATABASE "My""DB" ENCODING 'UTF8';
"#;
        let batches = split_batches(DbEngine::Postgres, script);
        assert_eq!(batches.len(), 5);
        let detected: Vec<Option<String>> = batches
            .iter()
            .map(|b| extract_pg_create_database_name(&b.sql))
            .collect();
        assert_eq!(
            detected,
            vec![
                None,
                Some("shopdb".to_string()),
                None,
                None,
                Some(r#"My"DB"#.to_string()),
            ]
        );
    }
}
