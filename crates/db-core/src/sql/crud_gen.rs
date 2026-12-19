use std::collections::HashMap;

use crate::error::DbError;
use crate::models::{
    CellValue, ColumnInfo, DbEngine, FilterOperator, SortDirection, TableDataRequest,
    TableDefinition, TableMutationRequest,
};
use crate::security::{quote_identifier, quote_qualified_name};

#[derive(Debug, Clone, PartialEq)]
pub struct SqlParam {
    pub value: CellValue,
    pub data_type: String,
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
            if hex.starts_with("0x") || hex.starts_with("0X") {
                match engine {
                    DbEngine::Postgres => format!("'\\x{}'::bytea", &hex[2..]),
                    DbEngine::Mssql => hex.clone(),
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
                    FilterOperator::Contains => {
                        let pattern = format!("%{}%", escape_like(&raw_val));
                        match engine {
                            DbEngine::Postgres => (
                                format!("CAST({q_col} AS TEXT) ILIKE {ph} ESCAPE '\\'"),
                                CellValue::Text(pattern),
                                "text".to_string(),
                            ),
                            DbEngine::Mssql => (
                                format!("CAST({q_col} AS NVARCHAR(MAX)) LIKE {ph} ESCAPE '\\'"),
                                CellValue::Text(pattern),
                                "nvarchar".to_string(),
                            ),
                        }
                    }
                    FilterOperator::StartsWith => {
                        let pattern = format!("{}%", escape_like(&raw_val));
                        match engine {
                            DbEngine::Postgres => (
                                format!("CAST({q_col} AS TEXT) ILIKE {ph} ESCAPE '\\'"),
                                CellValue::Text(pattern),
                                "text".to_string(),
                            ),
                            DbEngine::Mssql => (
                                format!("CAST({q_col} AS NVARCHAR(MAX)) LIKE {ph} ESCAPE '\\'"),
                                CellValue::Text(pattern),
                                "nvarchar".to_string(),
                            ),
                        }
                    }
                    FilterOperator::EndsWith => {
                        let pattern = format!("%{}", escape_like(&raw_val));
                        match engine {
                            DbEngine::Postgres => (
                                format!("CAST({q_col} AS TEXT) ILIKE {ph} ESCAPE '\\'"),
                                CellValue::Text(pattern),
                                "text".to_string(),
                            ),
                            DbEngine::Mssql => (
                                format!("CAST({q_col} AS NVARCHAR(MAX)) LIKE {ph} ESCAPE '\\'"),
                                CellValue::Text(pattern),
                                "nvarchar".to_string(),
                            ),
                        }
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
                        // For text comparisons on non-string columns when coercion stays text,
                        // cast column to text in PG or keep native when typed.
                        let expr = if matches!(typed_val, CellValue::Text(_))
                            && !is_text_like_type(&col_info.data_type)
                        {
                            match engine {
                                DbEngine::Postgres => {
                                    format!("CAST({q_col} AS TEXT) {sql_op} {ph}")
                                }
                                DbEngine::Mssql => {
                                    format!("CAST({q_col} AS NVARCHAR(MAX)) {sql_op} {ph}")
                                }
                            }
                        } else {
                            format!("{q_col} {sql_op} {ph}")
                        };
                        (expr, typed_val, col_info.data_type.clone())
                    }
                };

                where_parts.push(expr);
                params.push(SqlParam {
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

fn is_text_like_type(data_type: &str) -> bool {
    let lower = data_type.to_lowercase();
    lower.contains("char") || lower.contains("text") || lower.contains("name") || lower.contains("xml")
}

fn coerce_filter_value(raw: &str, data_type: &str) -> CellValue {
    let lower = data_type.to_lowercase();
    let trimmed = raw.trim();
    if lower.contains("bool") || lower == "bit" {
        if let Ok(b) = trimmed.parse::<bool>() {
            return CellValue::Bool(b);
        }
        if trimmed == "1" {
            return CellValue::Bool(true);
        }
        if trimmed == "0" {
            return CellValue::Bool(false);
        }
    }
    if lower == "int2"
        || lower == "int4"
        || lower == "smallint"
        || lower == "tinyint"
        || lower == "integer"
        || lower == "int"
        || lower == "serial"
    {
        if let Ok(v) = trimmed.parse::<i64>() {
            return CellValue::Int(v);
        }
    }
    if (lower == "int8" || lower == "bigint" || lower == "bigserial")
        && trimmed.parse::<i64>().is_ok()
    {
        return CellValue::BigInt(trimmed.to_string());
    }
    if lower.contains("float") || lower.contains("double") || lower == "real" {
        if let Ok(v) = trimmed.parse::<f64>() {
            if v.is_finite() {
                return CellValue::Float(v);
            }
        }
    }
    if (lower.contains("numeric") || lower.contains("decimal") || lower.contains("money"))
        && is_safe_numeric_literal(trimmed)
    {
        return CellValue::Decimal(trimmed.to_string());
    }
    CellValue::Text(raw.to_string())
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

    // 1. Deletes first (or updates then deletes — order: deletes, updates, inserts avoids PK collisions when re-inserting)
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
                let ph = param_placeholder_with_cast(engine, idx, &col_info.data_type);
                set_param_parts.push(format!("{q_col} = {ph}"));
                set_preview_parts.push(format!("{q_col} = {}", format_cell_literal(engine, val)));
                params.push(SqlParam {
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
        if ins.values.is_empty() {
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

        let mut col_names = Vec::with_capacity(ins.values.len());
        let mut val_param_parts = Vec::with_capacity(ins.values.len());
        let mut val_preview_parts = Vec::with_capacity(ins.values.len());
        let mut params: Vec<SqlParam> = Vec::new();

        for (col_name, val) in &ins.values {
            let col_info = col_map.get(col_name.as_str()).ok_or_else(|| {
                DbError::InvalidIdentifier(format!("Unknown column '{col_name}' in INSERT"))
            })?;
            col_names.push(quote_identifier(engine, &col_info.name)?);
            if matches!(val, CellValue::Null) {
                val_param_parts.push("NULL".to_string());
                val_preview_parts.push("NULL".to_string());
            } else {
                let idx = params.len() + 1;
                let ph = param_placeholder_with_cast(engine, idx, &col_info.data_type);
                val_param_parts.push(ph);
                val_preview_parts.push(format_cell_literal(engine, val));
                params.push(SqlParam {
                    value: val.clone(),
                    data_type: col_info.data_type.clone(),
                });
            }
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

pub(crate) fn param_placeholder_with_cast(engine: DbEngine, idx: usize, data_type: &str) -> String {
    let base = param_placeholder(engine, idx);
    if engine == DbEngine::Postgres {
        let lower = data_type.to_lowercase();
        if lower == "json" {
            return format!("{base}::json");
        }
        if lower == "jsonb" {
            return format!("{base}::jsonb");
        }
        if lower == "uuid" {
            return format!("{base}::uuid");
        }
        if lower == "date" {
            return format!("{base}::date");
        }
        if lower.starts_with("timestamp") {
            return format!("{base}::timestamptz");
        }
        if lower.starts_with("time") {
            return format!("{base}::time");
        }
        if lower.starts_with("numeric") || lower.starts_with("decimal") {
            return format!("{base}::numeric");
        }
    }
    base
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
        let ph = param_placeholder_with_cast(engine, next_idx, &col_info.data_type);
        next_idx += 1;

        param_parts.push(format!("{q_col} = {ph}"));
        preview_parts.push(format!("{q_col} = {}", format_cell_literal(engine, val)));
        params.push(SqlParam {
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
        assert!(pg_sql.contains("CAST(\"name\" AS TEXT) ILIKE $1 ESCAPE '\\'"));
        assert!(pg_sql.contains("\"id\" >= $2"));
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
            "DELETE FROM \"public\".\"students\" WHERE \"id\" = $1 AND \"group_id\" = $2"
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
}
