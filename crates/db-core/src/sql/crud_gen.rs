use std::collections::HashMap;

use crate::error::DbError;
use crate::models::{
    CellValue, ColumnInfo, DbEngine, FilterOperator, SortDirection, TableDataRequest,
    TableDefinition, TableMutationRequest,
};
use crate::security::{quote_identifier, quote_qualified_name};

#[derive(Debug, Clone, PartialEq)]
pub struct SqlParam {
    pub column_name: String,
    pub value: CellValue,
    pub data_type: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PgParamKind {
    /// Bind directly as TEXT (`$n::text`) — text, varchar, char, name, citext.
    Text,
    /// Bind as binary BYTEA (`$n`) — decoded from hex (`0x...` / `\x...`) into `Vec<u8>`.
    Bytea,
    /// Bind as TEXT and explicitly cast in SQL: `CAST($n::text AS <target_type>)`.
    CastFromText(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MutationKind {
    Insert,
    Update,
    Delete,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GeneratedStatement {
    pub parameterized_sql: String,
    pub params: Vec<SqlParam>,
    pub preview_sql: String,
    pub kind: MutationKind,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GeneratedMutationBatch {
    pub statements: Vec<GeneratedStatement>,
    pub full_preview_sql: String,
    pub insert_count: usize,
    pub update_count: usize,
    pub delete_count: usize,
}

fn param_placeholder(engine: DbEngine, index_1based: usize) -> String {
    match engine {
        DbEngine::Postgres => format!("${index_1based}"),
        DbEngine::Mssql => format!("@P{index_1based}"),
    }
}

/// Formats a `CellValue` into a safe SQL literal for human-readable SQL preview scripts.
pub fn format_cell_literal(engine: DbEngine, value: &CellValue) -> String {
    match value {
        CellValue::Null => "NULL".to_string(),
        CellValue::Bool(b) => match engine {
            DbEngine::Postgres => {
                if *b {
                    "TRUE".to_string()
                } else {
                    "FALSE".to_string()
                }
            }
            DbEngine::Mssql => {
                if *b {
                    "1".to_string()
                } else {
                    "0".to_string()
                }
            }
        },
        CellValue::Int(i) => i.to_string(),
        CellValue::BigInt(s) | CellValue::Decimal(s) => {
            if is_safe_numeric_literal(s) {
                s.clone()
            } else {
                quote_sql_string(engine, s)
            }
        }
        CellValue::Float(f) => {
            if f.is_finite() {
                f.to_string()
            } else {
                quote_sql_string(engine, &f.to_string())
            }
        }
        CellValue::Text(s)
        | CellValue::Uuid(s)
        | CellValue::Date(s)
        | CellValue::Time(s)
        | CellValue::Timestamp(s) => quote_sql_string(engine, s),
        CellValue::Bytes(hex) => {
            if let Some(rest) = hex
                .strip_prefix("0x")
                .or_else(|| hex.strip_prefix("0X"))
                .or_else(|| hex.strip_prefix("\\x"))
                .or_else(|| hex.strip_prefix("\\X"))
            {
                match engine {
                    DbEngine::Postgres => format!("'\\x{rest}'::bytea"),
                    DbEngine::Mssql => format!("0x{rest}"),
                }
            } else {
                quote_sql_string(engine, hex)
            }
        }
        CellValue::Json(v) => {
            let raw = serde_json::to_string(v).unwrap_or_else(|_| "null".to_string());
            match engine {
                DbEngine::Postgres => format!("{}::jsonb", quote_sql_string(engine, &raw)),
                DbEngine::Mssql => quote_sql_string(engine, &raw),
            }
        }
    }
}

fn is_safe_numeric_literal(s: &str) -> bool {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return false;
    }
    let bytes = trimmed.as_bytes();
    let start = if bytes[0] == b'-' || bytes[0] == b'+' { 1 } else { 0 };
    if start >= bytes.len() {
        return false;
    }
    let mut seen_dot = false;
    for &b in &bytes[start..] {
        if b == b'.' && !seen_dot {
            seen_dot = true;
        } else if !b.is_ascii_digit() {
            return false;
        }
    }
    true
}

fn quote_sql_string(engine: DbEngine, s: &str) -> String {
    let escaped = s.replace('\'', "''");
    match engine {
        DbEngine::Postgres => format!("'{escaped}'"),
        DbEngine::Mssql => format!("N'{escaped}'"),
    }
}

/// Builds a parameterized paginated `SELECT` query and matching `SELECT COUNT(*)` query
/// with validated, safely quoted identifiers and parameterized filter predicates.
pub fn build_select_page_query(
    engine: DbEngine,
    def: &TableDefinition,
    req: &TableDataRequest,
) -> Result<(String, String, Vec<SqlParam>), DbError> {
    let col_map: HashMap<&str, &ColumnInfo> = def
        .columns
        .iter()
        .map(|c| (c.name.as_str(), c))
        .collect();

    let qualified = quote_qualified_name(engine, &[&def.schema, &def.name])?;
    let select_cols = if def.columns.is_empty() {
        "*".to_string()
    } else {
        def.columns
            .iter()
            .map(|c| quote_identifier(engine, &c.name))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ")
    };

    let mut where_parts: Vec<String> = Vec::new();
    let mut params: Vec<SqlParam> = Vec::new();

    for filter in &req.filters {
        let col_info = col_map.get(filter.column.as_str()).ok_or_else(|| {
            DbError::InvalidIdentifier(format!(
                "Filter references unknown column '{}'",
                filter.column
            ))
        })?;

        let q_col = quote_identifier(engine, &col_info.name)?;
        match filter.operator {
            FilterOperator::IsNull => where_parts.push(format!("{q_col} IS NULL")),
            FilterOperator::IsNotNull => where_parts.push(format!("{q_col} IS NOT NULL")),
            op => {
                let raw_val = filter.value.clone().unwrap_or_default();
                let next_idx = params.len() + 1;
                let ph = param_placeholder(engine, next_idx);

                let (expr, bound_val, bound_type) = match op {
                    FilterOperator::Contains
                    | FilterOperator::StartsWith
                    | FilterOperator::EndsWith => {
                        let normalized_val = normalize_like_temporal_value(
                            engine,
                            &col_info.data_type,
                            &raw_val,
                        );
                        let escaped = escape_like(&normalized_val);
                        let pattern = match op {
                            FilterOperator::Contains => format!("%{escaped}%"),
                            FilterOperator::StartsWith => format!("{escaped}%"),
                            FilterOperator::EndsWith => format!("%{escaped}"),
                            _ => unreachable!(),
                        };
                        let expr = build_like_predicate(engine, &q_col, &col_info.data_type, &ph);
                        let bound_type = match engine {
                            DbEngine::Postgres => "text".to_string(),
                            DbEngine::Mssql => "nvarchar".to_string(),
                        };
                        (expr, CellValue::Text(pattern), bound_type)
                    }
                    _ => {
                        let sql_op = match op {
                            FilterOperator::Eq => "=",
                            FilterOperator::Neq => "<>",
                            FilterOperator::Gt => ">",
                            FilterOperator::Gte => ">=",
                            FilterOperator::Lt => "<",
                            FilterOperator::Lte => "<=",
                            _ => unreachable!(),
                        };
                        let typed_val = coerce_filter_value(&raw_val, &col_info.data_type);
                        let cast_ph =
                            param_placeholder_with_cast(engine, next_idx, &col_info.data_type)?;
                        let expr = format!("{q_col} {sql_op} {cast_ph}");
                        (expr, typed_val, col_info.data_type.clone())
                    }
                };

                where_parts.push(expr);
                params.push(SqlParam {
                    column_name: col_info.name.clone(),
                    value: bound_val,
                    data_type: bound_type,
                });
            }
        }
    }

    let where_sql = if where_parts.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", where_parts.join(" AND "))
    };

    let mut order_parts: Vec<String> = Vec::new();
    for sort in &req.sort {
        if !col_map.contains_key(sort.column.as_str()) {
            return Err(DbError::InvalidIdentifier(format!(
                "Sort references unknown column '{}'",
                sort.column
            )));
        }
        let q_col = quote_identifier(engine, &sort.column)?;
        let dir = match sort.direction {
            SortDirection::Asc => "ASC",
            SortDirection::Desc => "DESC",
        };
        order_parts.push(format!("{q_col} {dir}"));
    }

    // Default deterministic order by primary key when no explicit sort is given.
    if order_parts.is_empty() && !def.primary_key.is_empty() {
        for pk in &def.primary_key {
            let q_col = quote_identifier(engine, pk)?;
            order_parts.push(format!("{q_col} ASC"));
        }
    }

    let page = req.page.max(1);
    let page_size = req.page_size.clamp(1, 50_000);
    let offset = (page - 1).saturating_mul(page_size);

    let count_sql = format!("SELECT COUNT(*) FROM {qualified}{where_sql}");

    let data_sql = match engine {
        DbEngine::Postgres => {
            let order_sql = if order_parts.is_empty() {
                String::new()
            } else {
                format!(" ORDER BY {}", order_parts.join(", "))
            };
            format!(
                "SELECT {select_cols} FROM {qualified}{where_sql}{order_sql} LIMIT {page_size} OFFSET {offset}"
            )
        }
        DbEngine::Mssql => {
            let order_sql = if order_parts.is_empty() {
                " ORDER BY (SELECT NULL)".to_string()
            } else {
                format!(" ORDER BY {}", order_parts.join(", "))
            };
            format!(
                "SELECT {select_cols} FROM {qualified}{where_sql}{order_sql} OFFSET {offset} ROWS FETCH NEXT {page_size} ROWS ONLY"
            )
        }
    };

    Ok((data_sql, count_sql, params))
}

fn escape_like(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

pub(crate) fn is_text_like_type(data_type: &str) -> bool {
    let lower = data_type.trim().to_lowercase();
    let base = lower.split('(').next().unwrap_or(&lower).trim();
    matches!(
        base,
        "text"
            | "ntext"
            | "varchar"
            | "nvarchar"
            | "character varying"
            | "char"
            | "nchar"
            | "character"
            | "bpchar"
            | "name"
            | "citext"
            | "sysname"
            | "xml"
    )
}

fn is_pg_timestamptz(data_type: &str) -> bool {
    let lower = data_type.trim().to_lowercase();
    lower == "timestamptz"
        || lower.starts_with("timestamptz(")
        || (lower.starts_with("timestamp") && lower.contains("with time zone"))
}

fn is_pg_timestamp_no_tz(data_type: &str) -> bool {
    let lower = data_type.trim().to_lowercase();
    lower.starts_with("timestamp") && !is_pg_timestamptz(&lower)
}

fn is_mssql_datetimeoffset(data_type: &str) -> bool {
    let lower = data_type.trim().to_lowercase();
    lower == "datetimeoffset" || lower.starts_with("datetimeoffset(")
}

fn is_mssql_datetime_no_tz(data_type: &str) -> bool {
    let lower = data_type.trim().to_lowercase();
    let base = lower.split('(').next().unwrap_or(&lower).trim();
    matches!(base, "datetime" | "datetime2" | "smalldatetime")
}

fn normalize_like_temporal_value(engine: DbEngine, data_type: &str, raw: &str) -> String {
    if engine == DbEngine::Postgres && is_pg_timestamptz(data_type) {
        let trimmed = raw.trim();
        if let Some(prefix) = trimmed.strip_suffix('Z').or_else(|| trimmed.strip_suffix('z')) {
            if prefix.chars().last().is_some_and(|c| c.is_ascii_digit()) {
                return format!("{prefix}+00:00");
            }
        }
    }
    raw.to_string()
}

fn build_like_predicate(engine: DbEngine, q_col: &str, data_type: &str, ph: &str) -> String {
    match engine {
        DbEngine::Postgres => {
            if is_pg_timestamptz(data_type) {
                format!(
                    "((replace(CAST({q_col} AT TIME ZONE 'UTC' AS TEXT), ' ', 'T') || '+00:00') ILIKE {ph}::text ESCAPE '\\' OR CAST({q_col} AS TEXT) ILIKE {ph}::text ESCAPE '\\')"
                )
            } else if is_pg_timestamp_no_tz(data_type) {
                format!(
                    "(replace(CAST({q_col} AS TEXT), ' ', 'T') ILIKE {ph}::text ESCAPE '\\' OR CAST({q_col} AS TEXT) ILIKE {ph}::text ESCAPE '\\')"
                )
            } else {
                format!("CAST({q_col} AS TEXT) ILIKE {ph}::text ESCAPE '\\'")
            }
        }
        DbEngine::Mssql => {
            if is_mssql_datetimeoffset(data_type) {
                format!(
                    "(CONVERT(NVARCHAR(64), {q_col}, 126) LIKE {ph} ESCAPE '\\' OR CONVERT(NVARCHAR(64), {q_col}, 127) LIKE {ph} ESCAPE '\\' OR CAST({q_col} AS NVARCHAR(MAX)) LIKE {ph} ESCAPE '\\')"
                )
            } else if is_mssql_datetime_no_tz(data_type) {
                format!(
                    "(CONVERT(NVARCHAR(64), {q_col}, 126) LIKE {ph} ESCAPE '\\' OR CAST({q_col} AS NVARCHAR(MAX)) LIKE {ph} ESCAPE '\\')"
                )
            } else {
                format!("CAST({q_col} AS NVARCHAR(MAX)) LIKE {ph} ESCAPE '\\'")
            }
        }
    }
}

fn coerce_filter_value(raw: &str, data_type: &str) -> CellValue {
    let lower = data_type.trim().to_lowercase();
    let base = lower.split('(').next().unwrap_or(&lower).trim();
    let trimmed = raw.trim();
    if base == "bool" || base == "boolean" || base == "bit" {
        if let Ok(b) = trimmed.to_lowercase().parse::<bool>() {
            return CellValue::Bool(b);
        }
        if trimmed == "1" {
            return CellValue::Bool(true);
        }
        if trimmed == "0" {
            return CellValue::Bool(false);
        }
    }
    if matches!(
        base,
        "int2" | "int4" | "smallint" | "tinyint" | "integer" | "int" | "serial" | "smallserial"
    ) {
        if let Ok(v) = trimmed.parse::<i64>() {
            return CellValue::Int(v);
        }
    }
    if matches!(base, "int8" | "bigint" | "bigserial") && trimmed.parse::<i64>().is_ok() {
        return CellValue::BigInt(trimmed.to_string());
    }
    if matches!(base, "float4" | "float8" | "float" | "real" | "double precision") {
        if let Ok(v) = trimmed.parse::<f64>() {
            if v.is_finite() {
                return CellValue::Float(v);
            }
        }
    }
    if matches!(base, "numeric" | "decimal" | "money" | "smallmoney")
        && is_safe_numeric_literal(trimmed)
    {
        return CellValue::Decimal(trimmed.to_string());
    }
    CellValue::Text(raw.to_string())
}

pub(crate) fn decode_hex_bytes(
    column_name: &str,
    data_type: &str,
    raw: &str,
) -> Result<Vec<u8>, DbError> {
    let trimmed = raw.trim();
    let clean = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .or_else(|| trimmed.strip_prefix("\\x"))
        .or_else(|| trimmed.strip_prefix("\\X"))
        .unwrap_or(trimmed);

    if !clean.len().is_multiple_of(2) || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(DbError::InvalidConfig(format!(
            "Invalid value for column \"{column_name}\" ({data_type}): expected hex bytes (e.g. 0xdeadbeef or \\xdeadbeef), got '{raw}'"
        )));
    }

    let mut out = Vec::with_capacity(clean.len() / 2);
    let bytes = clean.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let pair = std::str::from_utf8(&bytes[i..i + 2]).map_err(|_| {
            DbError::InvalidConfig(format!(
                "Invalid value for column \"{column_name}\" ({data_type}): invalid UTF-8 in hex literal"
            ))
        })?;
        let b = u8::from_str_radix(pair, 16).map_err(|_| {
            DbError::InvalidConfig(format!(
                "Invalid value for column \"{column_name}\" ({data_type}): invalid hex byte '{pair}'"
            ))
        })?;
        out.push(b);
        i += 2;
    }
    Ok(out)
}

pub(crate) fn is_valid_pg_numeric_str(s: &str) -> bool {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_lowercase();
    if matches!(lower.as_str(), "nan" | "infinity" | "+infinity" | "-infinity") {
        return true;
    }
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    if bytes[i] == b'+' || bytes[i] == b'-' {
        i += 1;
        if i >= bytes.len() {
            return false;
        }
    }
    let mut digits_before = 0usize;
    let mut digits_after = 0usize;
    let mut seen_dot = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_digit() {
            if seen_dot {
                digits_after += 1;
            } else {
                digits_before += 1;
            }
            i += 1;
        } else if b == b'.' && !seen_dot {
            seen_dot = true;
            i += 1;
        } else {
            break;
        }
    }
    if digits_before == 0 && digits_after == 0 {
        return false;
    }
    if i == bytes.len() {
        return true;
    }
    if bytes[i] == b'e' || bytes[i] == b'E' {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        return i > exp_start && i == bytes.len();
    }
    false
}

fn validate_pg_cast_type(raw: &str) -> Result<(), DbError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidConfig(
            "Column data type must not be empty".to_string(),
        ));
    }
    if trimmed.contains('\0')
        || trimmed.contains(';')
        || trimmed.contains("--")
        || trimmed.contains("/*")
        || trimmed.contains("*/")
        || trimmed.contains('\'')
    {
        return Err(DbError::InvalidConfig(format!(
            "Column data type '{trimmed}' contains disallowed SQL tokens"
        )));
    }
    Ok(())
}

/// Resolves the safe PostgreSQL parameter binding and SQL cast strategy for a column's `data_type`.
pub(crate) fn pg_param_kind(data_type: &str) -> Result<PgParamKind, DbError> {
    let trimmed = data_type.trim();
    validate_pg_cast_type(trimmed)?;
    let lower = trimmed.to_lowercase();

    // Array types (e.g. integer[], text[], character varying(50)[], my_enum[])
    if lower.ends_with("[]") {
        return Ok(PgParamKind::CastFromText(trimmed.to_string()));
    }

    // Handle multi-word timestamp / time with or without precision qualifiers
    if is_pg_timestamptz(&lower) {
        return Ok(PgParamKind::CastFromText(
            "timestamp with time zone".to_string(),
        ));
    }
    if is_pg_timestamp_no_tz(&lower) {
        return Ok(PgParamKind::CastFromText(
            "timestamp without time zone".to_string(),
        ));
    }
    if lower == "timetz"
        || lower.starts_with("timetz(")
        || (lower.starts_with("time") && lower.contains("with time zone"))
    {
        return Ok(PgParamKind::CastFromText("time with time zone".to_string()));
    }
    if lower == "time"
        || lower.starts_with("time(")
        || (lower.starts_with("time") && lower.contains("without time zone"))
    {
        return Ok(PgParamKind::CastFromText(
            "time without time zone".to_string(),
        ));
    }
    if lower == "interval" || lower.starts_with("interval ") || lower.starts_with("interval(") {
        return Ok(PgParamKind::CastFromText("interval".to_string()));
    }

    let base = lower.split('(').next().unwrap_or(&lower).trim();
    let kind = match base {
        "text" | "varchar" | "character varying" | "char" | "character" | "bpchar" | "name"
        | "citext" => PgParamKind::Text,
        "bytea" => PgParamKind::Bytea,
        "int2" | "smallint" | "smallserial" | "serial2" => {
            PgParamKind::CastFromText("smallint".to_string())
        }
        "int4" | "int" | "integer" | "serial" | "serial4" => {
            PgParamKind::CastFromText("integer".to_string())
        }
        "int8" | "bigint" | "bigserial" | "serial8" => {
            PgParamKind::CastFromText("bigint".to_string())
        }
        "numeric" | "decimal" => PgParamKind::CastFromText("numeric".to_string()),
        "float4" | "real" => PgParamKind::CastFromText("real".to_string()),
        "float8" | "double precision" => {
            PgParamKind::CastFromText("double precision".to_string())
        }
        "bool" | "boolean" => PgParamKind::CastFromText("boolean".to_string()),
        "date" => PgParamKind::CastFromText("date".to_string()),
        "uuid" => PgParamKind::CastFromText("uuid".to_string()),
        "json" => PgParamKind::CastFromText("json".to_string()),
        "jsonb" => PgParamKind::CastFromText("jsonb".to_string()),
        "xml" => PgParamKind::CastFromText("xml".to_string()),
        "money" => PgParamKind::CastFromText("money".to_string()),
        "bit varying" | "varbit" => PgParamKind::CastFromText("bit varying".to_string()),
        "bit" => PgParamKind::CastFromText("bit".to_string()),
        "inet" | "cidr" | "macaddr" | "macaddr8" | "tsvector" | "tsquery" | "oid"
        | "regclass" | "point" | "line" | "lseg" | "box" | "path" | "polygon" | "circle"
        | "int4range" | "int8range" | "numrange" | "tsrange" | "tstzrange" | "daterange" => {
            PgParamKind::CastFromText(base.to_string())
        }
        // Custom enums, domains, composite types (already validated above)
        _ => PgParamKind::CastFromText(trimmed.to_string()),
    };

    Ok(kind)
}

fn should_skip_insert_column(col: &ColumnInfo, val: &CellValue) -> bool {
    let is_empty_text = matches!(val, CellValue::Text(s) if s.trim().is_empty());
    let is_null = matches!(val, CellValue::Null);
    let has_default = col
        .default_value
        .as_deref()
        .is_some_and(|d| !d.trim().is_empty());

    // Skip unset identity/serial columns so the database generates the value.
    if col.is_identity && (is_null || is_empty_text) {
        return true;
    }

    // For columns with a DEFAULT value, skip an empty text placeholder on non-text columns,
    // or a NULL placeholder on a NOT NULL column, so the database applies DEFAULT.
    if has_default && !is_text_like_type(&col.data_type) && is_empty_text {
        return true;
    }
    if has_default && !col.is_nullable && is_null {
        return true;
    }

    false
}

/// Generates parameterized CRUD statements (INSERT, UPDATE by PK, DELETE by PK)
/// plus a transactional preview SQL script.
pub fn build_mutations(
    engine: DbEngine,
    def: &TableDefinition,
    req: &TableMutationRequest,
) -> Result<GeneratedMutationBatch, DbError> {
    if req.inserts.is_empty() && req.updates.is_empty() && req.deletes.is_empty() {
        return Err(DbError::InvalidConfig(
            "No changes provided to preview or apply".to_string(),
        ));
    }

    let col_map: HashMap<&str, &ColumnInfo> = def
        .columns
        .iter()
        .map(|c| (c.name.as_str(), c))
        .collect();

    if (!req.updates.is_empty() || !req.deletes.is_empty()) && def.primary_key.is_empty() {
        return Err(DbError::InvalidConfig(format!(
            "Table '{}.{}' has no primary key; UPDATE and DELETE via Data Grid require a primary key",
            def.schema, def.name
        )));
    }

    let qualified = quote_qualified_name(engine, &[&def.schema, &def.name])?;
    let mut statements: Vec<GeneratedStatement> = Vec::new();

    // 1. Deletes first (avoids PK collisions when re-inserting)
    for del in &req.deletes {
        let (where_param_sql, where_preview_sql, params) =
            build_pk_where(engine, def, &col_map, &del.primary_key, 1)?;
        let parameterized_sql = format!("DELETE FROM {qualified} WHERE {where_param_sql}");
        let preview_sql = format!("DELETE FROM {qualified} WHERE {where_preview_sql};");
        statements.push(GeneratedStatement {
            parameterized_sql,
            params,
            preview_sql,
            kind: MutationKind::Delete,
        });
    }

    // 2. Updates by PK
    for upd in &req.updates {
        if upd.changes.is_empty() {
            continue;
        }
        let mut set_param_parts = Vec::with_capacity(upd.changes.len());
        let mut set_preview_parts = Vec::with_capacity(upd.changes.len());
        let mut params: Vec<SqlParam> = Vec::new();

        for (col_name, val) in &upd.changes {
            let col_info = col_map.get(col_name.as_str()).ok_or_else(|| {
                DbError::InvalidIdentifier(format!("Unknown column '{col_name}' in UPDATE"))
            })?;
            let q_col = quote_identifier(engine, &col_info.name)?;
            if matches!(val, CellValue::Null) {
                set_param_parts.push(format!("{q_col} = NULL"));
                set_preview_parts.push(format!("{q_col} = NULL"));
            } else {
                let idx = params.len() + 1;
                let ph = param_placeholder_with_cast(engine, idx, &col_info.data_type)?;
                set_param_parts.push(format!("{q_col} = {ph}"));
                set_preview_parts.push(format!("{q_col} = {}", format_cell_literal(engine, val)));
                params.push(SqlParam {
                    column_name: col_info.name.clone(),
                    value: val.clone(),
                    data_type: col_info.data_type.clone(),
                });
            }
        }

        let (where_param_sql, where_preview_sql, where_params) =
            build_pk_where(engine, def, &col_map, &upd.primary_key, params.len() + 1)?;
        params.extend(where_params);

        let parameterized_sql = format!(
            "UPDATE {qualified} SET {} WHERE {where_param_sql}",
            set_param_parts.join(", ")
        );
        let preview_sql = format!(
            "UPDATE {qualified} SET {} WHERE {where_preview_sql};",
            set_preview_parts.join(", ")
        );
        statements.push(GeneratedStatement {
            parameterized_sql,
            params,
            preview_sql,
            kind: MutationKind::Update,
        });
    }

    // 3. Inserts
    for ins in &req.inserts {
        let mut col_names = Vec::with_capacity(ins.values.len());
        let mut val_param_parts = Vec::with_capacity(ins.values.len());
        let mut val_preview_parts = Vec::with_capacity(ins.values.len());
        let mut params: Vec<SqlParam> = Vec::new();

        for (col_name, val) in &ins.values {
            let col_info = col_map.get(col_name.as_str()).ok_or_else(|| {
                DbError::InvalidIdentifier(format!("Unknown column '{col_name}' in INSERT"))
            })?;
            if should_skip_insert_column(col_info, val) {
                continue;
            }
            col_names.push(quote_identifier(engine, &col_info.name)?);
            if matches!(val, CellValue::Null) {
                val_param_parts.push("NULL".to_string());
                val_preview_parts.push("NULL".to_string());
            } else {
                let idx = params.len() + 1;
                let ph = param_placeholder_with_cast(engine, idx, &col_info.data_type)?;
                val_param_parts.push(ph);
                val_preview_parts.push(format_cell_literal(engine, val));
                params.push(SqlParam {
                    column_name: col_info.name.clone(),
                    value: val.clone(),
                    data_type: col_info.data_type.clone(),
                });
            }
        }

        if col_names.is_empty() {
            let parameterized_sql = format!("INSERT INTO {qualified} DEFAULT VALUES");
            let preview_sql = format!("INSERT INTO {qualified} DEFAULT VALUES;");
            statements.push(GeneratedStatement {
                parameterized_sql,
                params: Vec::new(),
                preview_sql,
                kind: MutationKind::Insert,
            });
            continue;
        }

        let cols_joined = col_names.join(", ");
        let parameterized_sql = format!(
            "INSERT INTO {qualified} ({cols_joined}) VALUES ({})",
            val_param_parts.join(", ")
        );
        let preview_sql = format!(
            "INSERT INTO {qualified} ({cols_joined}) VALUES ({});",
            val_preview_parts.join(", ")
        );
        statements.push(GeneratedStatement {
            parameterized_sql,
            params,
            preview_sql,
            kind: MutationKind::Insert,
        });
    }

    let begin_kw = match engine {
        DbEngine::Postgres => "BEGIN;",
        DbEngine::Mssql => "BEGIN TRANSACTION;",
    };
    let commit_kw = match engine {
        DbEngine::Postgres => "COMMIT;",
        DbEngine::Mssql => "COMMIT TRANSACTION;",
    };

    let mut script_lines = Vec::with_capacity(statements.len() + 2);
    script_lines.push(begin_kw.to_string());
    for st in &statements {
        script_lines.push(st.preview_sql.clone());
    }
    script_lines.push(commit_kw.to_string());

    let insert_count = statements.iter().filter(|s| s.kind == MutationKind::Insert).count();
    let update_count = statements.iter().filter(|s| s.kind == MutationKind::Update).count();
    let delete_count = statements.iter().filter(|s| s.kind == MutationKind::Delete).count();

    Ok(GeneratedMutationBatch {
        full_preview_sql: script_lines.join("\n"),
        statements,
        insert_count,
        update_count,
        delete_count,
    })
}

pub(crate) fn param_placeholder_with_cast(
    engine: DbEngine,
    idx: usize,
    data_type: &str,
) -> Result<String, DbError> {
    let base = param_placeholder(engine, idx);
    if engine == DbEngine::Postgres {
        return match pg_param_kind(data_type)? {
            PgParamKind::Text => Ok(format!("{base}::text")),
            PgParamKind::Bytea => Ok(base),
            PgParamKind::CastFromText(pg_type) => Ok(format!("CAST({base}::text AS {pg_type})")),
        };
    }
    Ok(base)
}

fn build_pk_where(
    engine: DbEngine,
    def: &TableDefinition,
    col_map: &HashMap<&str, &ColumnInfo>,
    pk_values: &std::collections::BTreeMap<String, CellValue>,
    start_param_idx: usize,
) -> Result<(String, String, Vec<SqlParam>), DbError> {
    let mut param_parts = Vec::with_capacity(def.primary_key.len());
    let mut preview_parts = Vec::with_capacity(def.primary_key.len());
    let mut params = Vec::new();
    let mut next_idx = start_param_idx;

    for pk_col in &def.primary_key {
        let val = pk_values.get(pk_col).ok_or_else(|| {
            DbError::InvalidConfig(format!("Missing primary key column '{pk_col}' in mutation"))
        })?;
        if matches!(val, CellValue::Null) {
            return Err(DbError::InvalidConfig(format!(
                "Primary key column '{pk_col}' must not be NULL"
            )));
        }
        let col_info = col_map.get(pk_col.as_str()).ok_or_else(|| {
            DbError::InvalidIdentifier(format!("Primary key column '{pk_col}' not found in table"))
        })?;
        let q_col = quote_identifier(engine, pk_col)?;
        let ph = param_placeholder_with_cast(engine, next_idx, &col_info.data_type)?;
        next_idx += 1;

        param_parts.push(format!("{q_col} = {ph}"));
        preview_parts.push(format!("{q_col} = {}", format_cell_literal(engine, val)));
        params.push(SqlParam {
            column_name: col_info.name.clone(),
            value: val.clone(),
            data_type: col_info.data_type.clone(),
        });
    }

    Ok((
        param_parts.join(" AND "),
        preview_parts.join(" AND "),
        params,
    ))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::models::{FilterSpec, RowDelete, RowInsert, RowUpdate, SortSpec};

    fn make_test_table(pk: Vec<&str>) -> TableDefinition {
        TableDefinition {
            schema: "public".to_string(),
            name: "students".to_string(),
            columns: vec![
                ColumnInfo {
                    name: "id".to_string(),
                    data_type: "int4".to_string(),
                    is_nullable: false,
                    default_value: None,
                    is_primary_key: pk.contains(&"id"),
                    is_identity: true,
                    identity_generation: Some("always".to_string()),
                    max_length: None,
                    numeric_precision: None,
                    numeric_scale: None,
                    ordinal_position: 1,
                    comment: None,
                    default_constraint_name: None,
                },
                ColumnInfo {
                    name: "group_id".to_string(),
                    data_type: "int4".to_string(),
                    is_nullable: false,
                    default_value: None,
                    is_primary_key: pk.contains(&"group_id"),
                    is_identity: false,
                    identity_generation: None,
                    max_length: None,
                    numeric_precision: None,
                    numeric_scale: None,
                    ordinal_position: 2,
                    comment: None,
                    default_constraint_name: None,
                },
                ColumnInfo {
                    name: "name".to_string(),
                    data_type: "varchar".to_string(),
                    is_nullable: true,
                    default_value: None,
                    is_primary_key: false,
                    is_identity: false,
                    identity_generation: None,
                    max_length: Some(100),
                    numeric_precision: None,
                    numeric_scale: None,
                    ordinal_position: 3,
                    comment: None,
                    default_constraint_name: None,
                },
                ColumnInfo {
                    name: "meta".to_string(),
                    data_type: "jsonb".to_string(),
                    is_nullable: true,
                    default_value: None,
                    is_primary_key: false,
                    is_identity: false,
                    identity_generation: None,
                    max_length: None,
                    numeric_precision: None,
                    numeric_scale: None,
                    ordinal_position: 4,
                    comment: None,
                    default_constraint_name: None,
                },
            ],
            primary_key: pk.into_iter().map(String::from).collect(),
            foreign_keys: vec![],
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        }
    }

    #[test]
    fn builds_paginated_filtered_sorted_queries_for_pg_and_mssql() {
        let def = make_test_table(vec!["id"]);
        let req = TableDataRequest {
            database: None,
            schema: "public".to_string(),
            table: "students".to_string(),
            page: 3,
            page_size: 25,
            sort: vec![SortSpec {
                column: "name".to_string(),
                direction: SortDirection::Desc,
            }],
            filters: vec![
                FilterSpec {
                    column: "name".to_string(),
                    operator: FilterOperator::Contains,
                    value: Some("Ivan%".to_string()),
                },
                FilterSpec {
                    column: "id".to_string(),
                    operator: FilterOperator::Gte,
                    value: Some("10".to_string()),
                },
                FilterSpec {
                    column: "meta".to_string(),
                    operator: FilterOperator::IsNotNull,
                    value: None,
                },
            ],
        };

        let (pg_sql, pg_count, pg_params) =
            build_select_page_query(DbEngine::Postgres, &def, &req).unwrap();
        assert!(pg_sql.contains("FROM \"public\".\"students\""));
        assert!(pg_sql.contains("CAST(\"name\" AS TEXT) ILIKE $1::text ESCAPE '\\'"));
        assert!(pg_sql.contains("\"id\" >= CAST($2::text AS integer)"));
        assert!(pg_sql.contains("\"meta\" IS NOT NULL"));
        assert!(pg_sql.contains("ORDER BY \"name\" DESC LIMIT 25 OFFSET 50"));
        assert!(pg_count.starts_with("SELECT COUNT(*) FROM \"public\".\"students\" WHERE "));
        assert_eq!(pg_params.len(), 2);
        assert_eq!(pg_params[0].value, CellValue::Text("%Ivan\\%%".to_string()));
        assert_eq!(pg_params[1].value, CellValue::Int(10));

        let (ms_sql, _, ms_params) =
            build_select_page_query(DbEngine::Mssql, &def, &req).unwrap();
        assert!(ms_sql.contains("FROM [public].[students]"));
        assert!(ms_sql.contains("LIKE @P1 ESCAPE '\\'"));
        assert!(ms_sql.contains("[id] >= @P2"));
        assert!(ms_sql.contains("ORDER BY [name] DESC OFFSET 50 ROWS FETCH NEXT 25 ROWS ONLY"));
        assert_eq!(ms_params.len(), 2);
    }

    #[test]
    fn builds_transactional_crud_batch_for_postgres_and_mssql() {
        let def = make_test_table(vec!["id", "group_id"]);

        let mut ins_vals = BTreeMap::new();
        ins_vals.insert("group_id".to_string(), CellValue::Int(5));
        ins_vals.insert("name".to_string(), CellValue::Text("O'Connor".to_string()));
        ins_vals.insert("meta".to_string(), CellValue::Null);

        let mut upd_pk = BTreeMap::new();
        upd_pk.insert("id".to_string(), CellValue::Int(1));
        upd_pk.insert("group_id".to_string(), CellValue::Int(2));
        let mut upd_changes = BTreeMap::new();
        upd_changes.insert("name".to_string(), CellValue::Text("".to_string())); // empty string != NULL
        upd_changes.insert("meta".to_string(), CellValue::Null);

        let mut del_pk = BTreeMap::new();
        del_pk.insert("id".to_string(), CellValue::Int(9));
        del_pk.insert("group_id".to_string(), CellValue::Int(2));

        let req = TableMutationRequest {
            database: None,
            schema: "public".to_string(),
            table: "students".to_string(),
            inserts: vec![RowInsert { values: ins_vals }],
            updates: vec![RowUpdate {
                primary_key: upd_pk,
                changes: upd_changes,
            }],
            deletes: vec![RowDelete { primary_key: del_pk }],
        };

        let pg_batch = build_mutations(DbEngine::Postgres, &def, &req).unwrap();
        assert_eq!(pg_batch.delete_count, 1);
        assert_eq!(pg_batch.update_count, 1);
        assert_eq!(pg_batch.insert_count, 1);
        assert!(pg_batch.full_preview_sql.starts_with("BEGIN;\n"));
        assert!(pg_batch.full_preview_sql.ends_with("\nCOMMIT;"));
        // Verify DELETE uses composite PK
        assert_eq!(
            pg_batch.statements[0].parameterized_sql,
            "DELETE FROM \"public\".\"students\" WHERE \"id\" = CAST($1::text AS integer) AND \"group_id\" = CAST($2::text AS integer)"
        );
        // Verify UPDATE distinguishes NULL from empty string ''
        assert!(pg_batch.statements[1].preview_sql.contains("\"meta\" = NULL"));
        assert!(pg_batch.statements[1].preview_sql.contains("\"name\" = ''"));
        // Verify INSERT escapes single quotes in preview and uses params in parameterized_sql
        assert!(pg_batch.statements[2].preview_sql.contains("'O''Connor'"));
        assert_eq!(pg_batch.statements[2].params.len(), 2);

        let ms_batch = build_mutations(DbEngine::Mssql, &def, &req).unwrap();
        assert!(ms_batch.full_preview_sql.starts_with("BEGIN TRANSACTION;\n"));
        assert!(ms_batch.full_preview_sql.ends_with("\nCOMMIT TRANSACTION;"));
        assert_eq!(
            ms_batch.statements[0].parameterized_sql,
            "DELETE FROM [public].[students] WHERE [id] = @P1 AND [group_id] = @P2"
        );
        assert!(ms_batch.statements[2].preview_sql.contains("N'O''Connor'"));
    }

    #[test]
    fn rejects_mutations_without_pk_or_with_unknown_columns() {
        let no_pk_table = make_test_table(vec![]);
        let mut del_pk = BTreeMap::new();
        del_pk.insert("id".to_string(), CellValue::Int(1));

        let err = build_mutations(
            DbEngine::Postgres,
            &no_pk_table,
            &TableMutationRequest {
                database: None,
                schema: "public".to_string(),
                table: "students".to_string(),
                inserts: vec![],
                updates: vec![],
                deletes: vec![RowDelete { primary_key: del_pk }],
            },
        )
        .unwrap_err();
        assert!(matches!(err, DbError::InvalidConfig(_)));

        let pk_table = make_test_table(vec!["id"]);
        let mut bad_insert = BTreeMap::new();
        bad_insert.insert("nonexistent\"; DROP TABLE x;--".to_string(), CellValue::Int(1));
        let err = build_mutations(
            DbEngine::Postgres,
            &pk_table,
            &TableMutationRequest {
                database: None,
                schema: "public".to_string(),
                table: "students".to_string(),
                inserts: vec![RowInsert { values: bad_insert }],
                updates: vec![],
                deletes: vec![],
            },
        )
        .unwrap_err();
        assert!(matches!(err, DbError::InvalidIdentifier(_)));
    }

    #[allow(clippy::too_many_arguments)]
    fn col(
        name: &str,
        data_type: &str,
        is_nullable: bool,
        default_value: Option<&str>,
        is_primary_key: bool,
        is_identity: bool,
        identity_generation: Option<&str>,
        ordinal: i32,
    ) -> ColumnInfo {
        ColumnInfo {
            name: name.to_string(),
            data_type: data_type.to_string(),
            is_nullable,
            default_value: default_value.map(str::to_string),
            is_primary_key,
            is_identity,
            identity_generation: identity_generation.map(str::to_string),
            max_length: None,
            numeric_precision: None,
            numeric_scale: None,
            ordinal_position: ordinal,
            comment: None,
            default_constraint_name: None,
        }
    }

    fn make_all_types_pg_table() -> TableDefinition {
        TableDefinition {
            schema: "public".to_string(),
            name: "qa_all_types".to_string(),
            columns: vec![
                col("id", "uuid", false, None, true, false, None, 1),
                col("seq_id", "integer", false, Some("nextval('qa_seq'::regclass)"), false, true, Some("serial"), 2),
                col("price", "numeric(10,2)", false, None, false, false, None, 3),
                col("small_n", "smallint", true, None, false, false, None, 4),
                col("big_n", "bigint", true, None, false, false, None, 5),
                col("flt", "double precision", true, None, false, false, None, 6),
                col("boolean_test", "boolean", false, Some("true"), false, false, None, 7),
                col("created_at", "timestamp without time zone", false, Some("now()"), false, false, None, 8),
                col("timestamptz_test", "timestamp with time zone", true, None, false, false, None, 9),
                col("birth_date", "date", true, None, false, false, None, 10),
                col("alarm_time", "time without time zone", true, None, false, false, None, 11),
                col("payload_json", "json", true, None, false, false, None, 12),
                col("payload_jsonb", "jsonb", true, None, false, false, None, 13),
                col("raw_bytes", "bytea", true, None, false, false, None, 14),
                col("tags", "text[]", true, None, false, false, None, 15),
                col("status", "public.order_status", true, None, false, false, None, 16),
                col("title", "character varying(120)", false, None, false, false, None, 17),
            ],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![],
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        }
    }

    fn make_all_types_mssql_table() -> TableDefinition {
        TableDefinition {
            schema: "dbo".to_string(),
            name: "qa_all_types".to_string(),
            columns: vec![
                col("id", "uniqueidentifier", false, None, true, false, None, 1),
                col("price", "decimal(10,2)", false, None, false, false, None, 2),
                col("big_n", "bigint", true, None, false, false, None, 3),
                col("boolean_test", "bit", false, None, false, false, None, 4),
                col("created_at", "datetime2", false, Some("(getdate())"), false, false, None, 5),
                col("timestamptz_test", "datetimeoffset", true, None, false, false, None, 6),
                col("birth_date", "date", true, None, false, false, None, 7),
                col("alarm_time", "time", true, None, false, false, None, 8),
                col("raw_bytes", "varbinary(max)", true, None, false, false, None, 9),
                col("title", "nvarchar(120)", false, None, false, false, None, 10),
            ],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![],
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        }
    }

    #[test]
    fn pg_all_types_crud_and_param_serialization_accept_expected_oids() {
        use bytes::BytesMut;
        use tokio_postgres::types::Type;

        use crate::drivers::postgres::to_pg_param;

        let def = make_all_types_pg_table();

        // INSERT with every problematic type + empty default/serial columns skipped
        let mut ins_vals = BTreeMap::new();
        ins_vals.insert(
            "id".to_string(),
            CellValue::Uuid("550e8400-e29b-41d4-a716-446655440000".to_string()),
        );
        ins_vals.insert("seq_id".to_string(), CellValue::Null); // serial -> should be skipped
        ins_vals.insert("created_at".to_string(), CellValue::Text("".to_string())); // has default -> skipped
        ins_vals.insert("price".to_string(), CellValue::Decimal("499.95".to_string()));
        ins_vals.insert("small_n".to_string(), CellValue::Int(7));
        ins_vals.insert("big_n".to_string(), CellValue::BigInt("9007199254740993".to_string()));
        ins_vals.insert("flt".to_string(), CellValue::Float(12.75));
        ins_vals.insert("boolean_test".to_string(), CellValue::Bool(true));
        ins_vals.insert(
            "timestamptz_test".to_string(),
            CellValue::Timestamp("2026-12-26T06:33:20.530105+00:00".to_string()),
        );
        ins_vals.insert("birth_date".to_string(), CellValue::Date("2026-12-26".to_string()));
        ins_vals.insert("alarm_time".to_string(), CellValue::Time("06:33:20.530".to_string()));
        ins_vals.insert("payload_json".to_string(), CellValue::Json(serde_json::json!({"k": 1})));
        ins_vals.insert("payload_jsonb".to_string(), CellValue::Text(r#"{"b":true}"#.to_string()));
        ins_vals.insert("raw_bytes".to_string(), CellValue::Bytes("\\xdeadbeef".to_string()));
        ins_vals.insert("tags".to_string(), CellValue::Text("{a,b}".to_string()));
        ins_vals.insert("status".to_string(), CellValue::Text("open".to_string()));
        ins_vals.insert("title".to_string(), CellValue::Text("Widget".to_string()));

        // UPDATE with UUID PK and numeric/timestamp/bytea changes
        let mut upd_pk = BTreeMap::new();
        upd_pk.insert(
            "id".to_string(),
            CellValue::Uuid("550e8400-e29b-41d4-a716-446655440000".to_string()),
        );
        let mut upd_changes = BTreeMap::new();
        upd_changes.insert("price".to_string(), CellValue::Text("510.50".to_string()));
        upd_changes.insert(
            "created_at".to_string(),
            CellValue::Text("2026-12-26T08:00:00".to_string()),
        );
        upd_changes.insert("raw_bytes".to_string(), CellValue::Bytes("0x0102ff".to_string()));

        // DELETE with UUID PK
        let mut del_pk = BTreeMap::new();
        del_pk.insert(
            "id".to_string(),
            CellValue::Uuid("550e8400-e29b-41d4-a716-446655440000".to_string()),
        );

        let req = TableMutationRequest {
            database: None,
            schema: "public".to_string(),
            table: "qa_all_types".to_string(),
            inserts: vec![RowInsert { values: ins_vals }],
            updates: vec![RowUpdate {
                primary_key: upd_pk,
                changes: upd_changes,
            }],
            deletes: vec![RowDelete { primary_key: del_pk }],
        };

        let batch = build_mutations(DbEngine::Postgres, &def, &req).unwrap();
        assert_eq!(batch.statements.len(), 3);

        // DELETE uses CAST($1::text AS uuid)
        assert_eq!(
            batch.statements[0].parameterized_sql,
            "DELETE FROM \"public\".\"qa_all_types\" WHERE \"id\" = CAST($1::text AS uuid)"
        );

        // UPDATE uses CAST($n::text AS ...) and raw $n for bytea
        let upd_sql = &batch.statements[1].parameterized_sql;
        assert!(upd_sql.contains("CAST($1::text AS timestamp without time zone)"));
        assert!(upd_sql.contains("CAST($2::text AS numeric)"));
        assert!(upd_sql.contains("\"raw_bytes\" = $3"));
        assert!(upd_sql.contains("WHERE \"id\" = CAST($4::text AS uuid)"));

        // INSERT skipped seq_id and empty created_at
        let ins_sql = &batch.statements[2].parameterized_sql;
        assert!(!ins_sql.contains("\"seq_id\""));
        assert!(!ins_sql.contains("\"created_at\""));
        assert!(ins_sql.contains("CAST($"));
        assert!(ins_sql.contains("AS numeric)"));
        assert!(ins_sql.contains("AS timestamp with time zone)"));
        assert!(ins_sql.contains("AS uuid)"));
        assert!(ins_sql.contains("AS json)"));
        assert!(ins_sql.contains("AS jsonb)"));
        assert!(ins_sql.contains("AS text[])"));
        assert!(ins_sql.contains("AS public.order_status)"));

        // Every generated parameter MUST serialize cleanly to its expected PG wire type!
        for stmt in &batch.statements {
            for p in &stmt.params {
                let boxed = to_pg_param(p).unwrap_or_else(|e| {
                    panic!("to_pg_param failed for {} ({}): {e}", p.column_name, p.data_type)
                });
                let expected_oid = if p.data_type == "bytea" {
                    Type::BYTEA
                } else {
                    Type::TEXT
                };
                let mut buf = BytesMut::new();
                boxed
                    .to_sql_checked(&expected_oid, &mut buf)
                    .unwrap_or_else(|e| {
                        panic!(
                            "to_sql_checked failed for {} ({}) as {:?}: {e}",
                            p.column_name, p.data_type, expected_oid
                        )
                    });
            }
        }
    }

    #[test]
    fn pg_and_mssql_filters_handle_timestamptz_numeric_and_reject_boolean_gt_2() {
        use crate::drivers::mssql::to_mssql_param;
        use crate::drivers::postgres::to_pg_param;

        let pg_def = make_all_types_pg_table();

        // 1. TIMESTAMPTZ = ISO string AND Contains ISO string
        let req_ts = TableDataRequest {
            database: None,
            schema: "public".to_string(),
            table: "qa_all_types".to_string(),
            page: 1,
            page_size: 50,
            sort: vec![],
            filters: vec![
                FilterSpec {
                    column: "timestamptz_test".to_string(),
                    operator: FilterOperator::Eq,
                    value: Some("2026-12-26T06:33:20.530105+00:00".to_string()),
                },
                FilterSpec {
                    column: "timestamptz_test".to_string(),
                    operator: FilterOperator::Contains,
                    value: Some("2026-12-26T06:33:20.530105+00:00".to_string()),
                },
                FilterSpec {
                    column: "price".to_string(),
                    operator: FilterOperator::Gt,
                    value: Some("350".to_string()),
                },
            ],
        };

        let (pg_sql, _, pg_params) =
            build_select_page_query(DbEngine::Postgres, &pg_def, &req_ts).unwrap();
        assert!(
            pg_sql.contains("\"timestamptz_test\" = CAST($1::text AS timestamp with time zone)"),
            "unexpected PG SQL: {pg_sql}"
        );
        assert!(
            pg_sql.contains("replace(CAST(\"timestamptz_test\" AT TIME ZONE 'UTC' AS TEXT), ' ', 'T') || '+00:00'")
                && pg_sql.contains("ILIKE $2::text"),
            "unexpected PG LIKE SQL: {pg_sql}"
        );
        assert!(pg_sql.contains("\"price\" > CAST($3::text AS numeric)"));
        for p in &pg_params {
            assert!(to_pg_param(p).is_ok());
        }

        // 2. Incompatible filter: boolean_test > 2 MUST error with column name & type (PG)
        let req_bad_bool = TableDataRequest {
            database: None,
            schema: "public".to_string(),
            table: "qa_all_types".to_string(),
            page: 1,
            page_size: 50,
            sort: vec![],
            filters: vec![FilterSpec {
                column: "boolean_test".to_string(),
                operator: FilterOperator::Gt,
                value: Some("2".to_string()),
            }],
        };
        let (bad_pg_sql, _, bad_pg_params) =
            build_select_page_query(DbEngine::Postgres, &pg_def, &req_bad_bool).unwrap();
        assert!(bad_pg_sql.contains("\"boolean_test\" > CAST($1::text AS boolean)"));
        assert!(!bad_pg_sql.contains("CAST(\"boolean_test\" AS TEXT)"));
        let err = match to_pg_param(&bad_pg_params[0]) {
            Err(e) => e,
            Ok(_) => panic!("boolean > 2 must fail"),
        };
        let err_str = err.to_string();
        assert!(err_str.contains("boolean_test"), "error should mention column: {err_str}");
        assert!(err_str.contains("boolean"), "error should mention type: {err_str}");

        // 3. Invalid numeric & invalid bytea & invalid uuid produce column-scoped errors
        let bad_price = SqlParam {
            column_name: "price".to_string(),
            value: CellValue::Text("not_a_number".to_string()),
            data_type: "numeric(10,2)".to_string(),
        };
        let err_price = match to_pg_param(&bad_price) {
            Err(e) => e.to_string(),
            Ok(_) => panic!("bad numeric must fail"),
        };
        assert!(err_price.contains("price") && err_price.contains("numeric(10,2)"));

        let bad_bytea = SqlParam {
            column_name: "raw_bytes".to_string(),
            value: CellValue::Text("\\xzz".to_string()),
            data_type: "bytea".to_string(),
        };
        let err_bytea = match to_pg_param(&bad_bytea) {
            Err(e) => e.to_string(),
            Ok(_) => panic!("bad bytea must fail"),
        };
        assert!(err_bytea.contains("raw_bytes") && err_bytea.contains("bytea"));

        // 4. Symmetric SQL Server (MSSQL) check: all types serialize + boolean_test > 2 fails!
        let ms_def = make_all_types_mssql_table();
        let ms_req = TableDataRequest {
            database: None,
            schema: "dbo".to_string(),
            table: "qa_all_types".to_string(),
            page: 1,
            page_size: 50,
            sort: vec![],
            filters: vec![
                FilterSpec {
                    column: "price".to_string(),
                    operator: FilterOperator::Gt,
                    value: Some("350.50".to_string()),
                },
                FilterSpec {
                    column: "timestamptz_test".to_string(),
                    operator: FilterOperator::Eq,
                    value: Some("2026-12-26T06:33:20.530105+00:00".to_string()),
                },
                FilterSpec {
                    column: "timestamptz_test".to_string(),
                    operator: FilterOperator::Contains,
                    value: Some("2026-12-26T06:33:20".to_string()),
                },
                FilterSpec {
                    column: "created_at".to_string(),
                    operator: FilterOperator::Gte,
                    value: Some("2026-12-26T00:00:00".to_string()),
                },
                FilterSpec {
                    column: "birth_date".to_string(),
                    operator: FilterOperator::Eq,
                    value: Some("2026-12-26".to_string()),
                },
                FilterSpec {
                    column: "alarm_time".to_string(),
                    operator: FilterOperator::Lte,
                    value: Some("12:30:00".to_string()),
                },
                FilterSpec {
                    column: "id".to_string(),
                    operator: FilterOperator::Eq,
                    value: Some("550e8400-e29b-41d4-a716-446655440000".to_string()),
                },
                FilterSpec {
                    column: "raw_bytes".to_string(),
                    operator: FilterOperator::Eq,
                    value: Some("0xdeadbeef".to_string()),
                },
                FilterSpec {
                    column: "big_n".to_string(),
                    operator: FilterOperator::Neq,
                    value: Some("9007199254740993".to_string()),
                },
            ],
        };
        let (ms_sql, _, ms_params) =
            build_select_page_query(DbEngine::Mssql, &ms_def, &ms_req).unwrap();
        assert!(ms_sql.contains("[price] > @P1"));
        assert!(ms_sql.contains("[timestamptz_test] = @P2"));
        assert!(ms_sql.contains("CONVERT(NVARCHAR(64), [timestamptz_test], 126) LIKE @P3"));
        for p in &ms_params {
            assert!(
                to_mssql_param(p).is_ok(),
                "to_mssql_param failed for {} ({})",
                p.column_name,
                p.data_type
            );
        }

        let (_, _, ms_bad_bool_params) =
            build_select_page_query(DbEngine::Mssql, &ms_def, &req_bad_bool).unwrap();
        let ms_err = match to_mssql_param(&ms_bad_bool_params[0]) {
            Err(e) => e.to_string(),
            Ok(_) => panic!("MSSQL bit > 2 must fail"),
        };
        assert!(ms_err.contains("boolean_test") && ms_err.contains("bit"));
    }
}
