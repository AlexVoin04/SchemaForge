use std::collections::HashSet;
use std::path::Path;

use chrono::Local;
use rust_xlsxwriter::{Format, Workbook, Worksheet};
use serde::{Deserialize, Serialize};

use crate::ddl::{generate_full_create_ddl, TableSpec};
use crate::error::DbError;
use crate::models::{CellValue, ColumnMeta, DbEngine, TableDefinition};
use crate::security::{quote_identifier, quote_qualified_name};
use crate::sql::crud_gen::format_cell_literal;
use crate::transfer::topo::topological_sort_tables;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Sql,
    Csv,
    Json,
    Xlsx,
}

impl ExportFormat {
    pub fn extension(self) -> &'static str {
        match self {
            ExportFormat::Sql => "sql",
            ExportFormat::Csv => "csv",
            ExportFormat::Json => "json",
            ExportFormat::Xlsx => "xlsx",
        }
    }

    pub fn content_type(self, json_mode: JsonExportMode) -> &'static str {
        match self {
            ExportFormat::Sql => "application/sql; charset=utf-8",
            ExportFormat::Csv => "text/csv; charset=utf-8",
            ExportFormat::Json => match json_mode {
                JsonExportMode::Array => "application/json; charset=utf-8",
                JsonExportMode::Ndjson => "application/x-ndjson; charset=utf-8",
            },
            ExportFormat::Xlsx => {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum SqlExportMode {
    DdlOnly,
    DataOnly,
    #[default]
    DdlAndData,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum JsonExportMode {
    #[default]
    Array,
    Ndjson,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ExportSource {
    Table {
        schema: String,
        table: String,
    },
    Schema {
        schema: String,
        #[serde(default)]
        tables: Option<Vec<String>>,
    },
    Query {
        sql: String,
        #[serde(default)]
        name: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    #[serde(default)]
    pub database: Option<String>,
    pub source: ExportSource,
    pub format: ExportFormat,
    #[serde(default)]
    pub sql_mode: SqlExportMode,
    #[serde(default = "default_csv_delimiter")]
    pub csv_delimiter: String,
    #[serde(default = "default_true")]
    pub csv_include_headers: bool,
    #[serde(default = "default_true")]
    pub csv_utf8_bom: bool,
    #[serde(default)]
    pub json_mode: JsonExportMode,
}

fn default_csv_delimiter() -> String {
    ";".to_string()
}

fn default_true() -> bool {
    true
}

impl ExportRequest {
    pub fn csv_delimiter_byte(&self) -> u8 {
        match self.csv_delimiter.as_str() {
            "," => b',',
            "\t" | "tab" => b'\t',
            _ => b';',
        }
    }
}

/// Builds a sanitized download filename with timestamp:
/// e.g. `users_2026-12-19_16-30-00.xlsx` or `users_2026-12-19_16-30-00.ndjson`.
pub fn build_export_filename(
    base_name: &str,
    format: ExportFormat,
    json_mode: JsonExportMode,
) -> String {
    let clean: String = base_name
        .trim()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let stem = clean.trim_matches('_');
    let stem = if stem.is_empty() { "export" } else { stem };
    let stem: String = stem.chars().take(64).collect();

    let ts = Local::now().format("%Y-%m-%d_%H-%M-%S");
    let ext = match (format, json_mode) {
        (ExportFormat::Json, JsonExportMode::Ndjson) => "ndjson",
        _ => format.extension(),
    };
    format!("{stem}_{ts}.{ext}")
}

/// Converts a `CellValue` to a plain string suitable for CSV cells.
pub fn cell_to_csv_string(val: &CellValue) -> String {
    match val {
        CellValue::Null => String::new(),
        CellValue::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        CellValue::Int(i) => i.to_string(),
        CellValue::BigInt(s)
        | CellValue::Decimal(s)
        | CellValue::Text(s)
        | CellValue::Bytes(s)
        | CellValue::Uuid(s)
        | CellValue::Date(s)
        | CellValue::Time(s)
        | CellValue::Timestamp(s) => s.clone(),
        CellValue::Float(f) => f.to_string(),
        CellValue::Json(v) => serde_json::to_string(v).unwrap_or_default(),
    }
}

/// Converts a `CellValue` to a native `serde_json::Value` for JSON / NDJSON export.
pub fn cell_to_json_value(val: &CellValue) -> serde_json::Value {
    match val {
        CellValue::Null => serde_json::Value::Null,
        CellValue::Bool(b) => serde_json::Value::Bool(*b),
        CellValue::Int(i) => serde_json::Value::Number((*i).into()),
        CellValue::BigInt(s) => {
            if let Ok(i) = s.parse::<i64>() {
                serde_json::Value::Number(i.into())
            } else {
                serde_json::Value::String(s.clone())
            }
        }
        CellValue::Float(f) => serde_json::Number::from_f64(*f)
            .map(serde_json::Value::Number)
            .unwrap_or_else(|| serde_json::Value::String(f.to_string())),
        CellValue::Decimal(s) => {
            if let Ok(f) = s.parse::<f64>() {
                if f.is_finite() && s.len() <= 15 {
                    if let Some(n) = serde_json::Number::from_f64(f) {
                        return serde_json::Value::Number(n);
                    }
                }
            }
            serde_json::Value::String(s.clone())
        }
        CellValue::Text(s)
        | CellValue::Bytes(s)
        | CellValue::Uuid(s)
        | CellValue::Date(s)
        | CellValue::Time(s)
        | CellValue::Timestamp(s) => serde_json::Value::String(s.clone()),
        CellValue::Json(v) => v.clone(),
    }
}

/// Formats a chunk of CSV rows into bytes using the `csv` crate (RFC 4180 escaping).
pub fn format_csv_chunk(
    delimiter: u8,
    headers: Option<&[ColumnMeta]>,
    rows: &[Vec<CellValue>],
) -> Result<Vec<u8>, DbError> {
    let mut wtr = csv::WriterBuilder::new()
        .delimiter(delimiter)
        .from_writer(Vec::new());

    if let Some(cols) = headers {
        wtr.write_record(cols.iter().map(|c| c.name.as_str()))
            .map_err(|e| DbError::Internal(format!("CSV header write failed: {e}")))?;
    }

    for row in rows {
        let record: Vec<String> = row.iter().map(cell_to_csv_string).collect();
        wtr.write_record(&record)
            .map_err(|e| DbError::Internal(format!("CSV row write failed: {e}")))?;
    }

    wtr.into_inner()
        .map_err(|e| DbError::Internal(format!("CSV flush failed: {e}")))
}

/// Formats a single row as a JSON object string `{"col": val, ...}`.
pub fn format_row_json_object(
    columns: &[ColumnMeta],
    row: &[CellValue],
    extra_table_field: Option<&str>,
) -> Result<String, DbError> {
    let mut map = serde_json::Map::with_capacity(columns.len() + usize::from(extra_table_field.is_some()));
    if let Some(tbl) = extra_table_field {
        map.insert(
            "_table".to_string(),
            serde_json::Value::String(tbl.to_string()),
        );
    }
    for (idx, col) in columns.iter().enumerate() {
        let val = row.get(idx).unwrap_or(&CellValue::Null);
        map.insert(col.name.clone(), cell_to_json_value(val));
    }
    serde_json::to_string(&serde_json::Value::Object(map))
        .map_err(|e| DbError::Internal(format!("JSON serialization failed: {e}")))
}

/// Formats a batch of `INSERT INTO ... VALUES (...);` statements for streaming SQL export.
pub fn format_sql_insert_chunk(
    engine: DbEngine,
    schema: Option<&str>,
    table_name: &str,
    columns: &[ColumnMeta],
    rows: &[Vec<CellValue>],
    overriding_system_value: bool,
) -> Result<String, DbError> {
    if rows.is_empty() {
        return Ok(String::new());
    }

    let qualified = match schema {
        Some(sc) if !sc.trim().is_empty() => quote_qualified_name(engine, &[sc, table_name])?,
        _ => quote_identifier(engine, table_name)?,
    };

    let col_list = columns
        .iter()
        .map(|c| quote_identifier(engine, &c.name))
        .collect::<Result<Vec<_>, _>>()?
        .join(", ");

    let override_clause = if engine == DbEngine::Postgres && overriding_system_value {
        " OVERRIDING SYSTEM VALUE"
    } else {
        ""
    };

    let mut out = String::with_capacity(rows.len() * 96);
    for row in rows {
        out.push_str("INSERT INTO ");
        out.push_str(&qualified);
        out.push_str(" (");
        out.push_str(&col_list);
        out.push(')');
        out.push_str(override_clause);
        out.push_str(" VALUES (");
        for (idx, cell) in row.iter().enumerate() {
            if idx > 0 {
                out.push_str(", ");
            }
            out.push_str(&format_cell_literal(engine, cell));
        }
        out.push_str(");\n");
    }
    Ok(out)
}

pub struct SplitSchemaDdl {
    pub ordered_indices: Vec<usize>,
    pub pre_data_ddl: Vec<String>,
    pub post_data_ddl: Vec<String>,
}

/// Splits DDL generation for a set of tables (already sorted topologically) into:
/// - `pre_data_ddl`: `CREATE TABLE` statements (without FKs, indexes, or comments so data inserts cleanly)
/// - `post_data_ddl`: `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY`, `CREATE INDEX`, and `COMMENT` statements.
///
/// For `SqlExportMode::DdlOnly`, concatenating `pre_data_ddl` + `post_data_ddl` produces the complete DDL script.
/// For `SqlExportMode::DdlAndData`, emitting `pre_data_ddl`, then `INSERT`s in topological order,
/// then `post_data_ddl` ensures imports always succeed even when cyclic or self-referencing FKs exist.
pub fn build_split_schema_ddl(
    engine: DbEngine,
    tables: &[TableDefinition],
) -> Result<SplitSchemaDdl, DbError> {
    let topo = topological_sort_tables(tables);
    let ordered_specs: Vec<TableSpec> = topo
        .ordered_indices
        .iter()
        .map(|&i| TableSpec::from_table_definition(&tables[i]))
        .collect();

    let full = generate_full_create_ddl(engine, &ordered_specs)?;

    let mut pre_data = Vec::new();
    let mut post_data = Vec::new();
    for stmt in full.statements {
        let upper = stmt.trim_start().to_ascii_uppercase();
        if upper.starts_with("CREATE TABLE") {
            pre_data.push(stmt);
        } else {
            post_data.push(stmt);
        }
    }

    Ok(SplitSchemaDdl {
        ordered_indices: topo.ordered_indices,
        pre_data_ddl: pre_data,
        post_data_ddl: post_data,
    })
}

/// Sanitizes an Excel worksheet name (max 31 chars, no `: \ / ? * [ ]`, unique within workbook).
pub fn sanitize_xlsx_sheet_name(raw: &str, used: &mut HashSet<String>) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, ':' | '\\' | '/' | '?' | '*' | '[' | ']') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let base = cleaned.trim().trim_matches('\'');
    let base = if base.is_empty() { "Sheet" } else { base };

    let mut candidate: String = base.chars().take(31).collect();
    let mut suffix = 2usize;
    while !used.insert(candidate.to_lowercase()) {
        let tag = format!("_{suffix}");
        let max_len = 31usize.saturating_sub(tag.len());
        let prefix: String = base.chars().take(max_len).collect();
        candidate = format!("{prefix}{tag}");
        suffix += 1;
    }
    candidate
}

/// Incremental XLSX writer backed by `rust_xlsxwriter` with constant-memory worksheets,
/// typed cell values (numbers, booleans, strings), header styling, and auto-computed column widths.
pub struct XlsxExportWriter {
    workbook: Workbook,
    used_sheet_names: HashSet<String>,
    header_format: Format,
    col_widths: Vec<f64>,
    current_row: u32,
}

impl XlsxExportWriter {
    pub fn new() -> Self {
        let header_format = Format::new().set_bold();
        Self {
            workbook: Workbook::new(),
            used_sheet_names: HashSet::new(),
            header_format,
            col_widths: Vec::new(),
            current_row: 0,
        }
    }

    pub fn start_sheet(&mut self, raw_name: &str, columns: &[ColumnMeta]) -> Result<(), DbError> {
        // Finalize widths of previous sheet if any
        self.apply_current_widths()?;

        let sheet_name = sanitize_xlsx_sheet_name(raw_name, &mut self.used_sheet_names);
        let sheet = self.workbook.add_worksheet_with_constant_memory();
        sheet
            .set_name(&sheet_name)
            .map_err(|e| DbError::Internal(format!("XLSX set_name failed: {e}")))?;

        self.col_widths = columns
            .iter()
            .map(|c| (c.name.chars().count() as f64 + 3.0).clamp(10.0, 50.0))
            .collect();
        self.current_row = 0;

        for (col_idx, col) in columns.iter().enumerate() {
            let c_u16 = u16::try_from(col_idx)
                .map_err(|_| DbError::InvalidConfig("XLSX supports at most 16384 columns".into()))?;
            sheet
                .write_string_with_format(0, c_u16, &col.name, &self.header_format)
                .map_err(|e| DbError::Internal(format!("XLSX header write failed: {e}")))?;
        }
        self.current_row = 1;
        Ok(())
    }

    pub fn write_rows(&mut self, rows: &[Vec<CellValue>]) -> Result<(), DbError> {
        let count = self.workbook.worksheets().len();
        if count == 0 {
            return Err(DbError::Internal("No active XLSX worksheet".to_string()));
        }
        let sheet = self
            .workbook
            .worksheet_from_index(count - 1)
            .map_err(|e| DbError::Internal(format!("No active XLSX worksheet: {e}")))?;

        for row in rows {
            if self.current_row >= 1_048_576 {
                break;
            }
            for (col_idx, cell) in row.iter().enumerate() {
                let Ok(c_u16) = u16::try_from(col_idx) else {
                    break;
                };
                if col_idx >= self.col_widths.len() {
                    self.col_widths.resize(col_idx + 1, 10.0);
                }

                let approx_len = write_xlsx_cell(sheet, self.current_row, c_u16, cell)?;
                let target_w = (approx_len as f64 + 3.0).clamp(10.0, 55.0);
                if target_w > self.col_widths[col_idx] {
                    self.col_widths[col_idx] = target_w;
                }
            }
            self.current_row += 1;
        }
        Ok(())
    }

    fn current_sheet_mut(&mut self) -> Option<&mut Worksheet> {
        let count = self.workbook.worksheets().len();
        if count == 0 {
            return None;
        }
        self.workbook.worksheet_from_index(count - 1).ok()
    }

    fn apply_current_widths(&mut self) -> Result<(), DbError> {
        let widths = self.col_widths.clone();
        if widths.is_empty() {
            return Ok(());
        }
        if let Some(sheet) = self.current_sheet_mut() {
            for (idx, w) in widths.into_iter().enumerate() {
                if let Ok(c_u16) = u16::try_from(idx) {
                    sheet
                        .set_column_width(c_u16, w)
                        .map_err(|e| DbError::Internal(format!("XLSX set_column_width failed: {e}")))?;
                }
            }
        }
        Ok(())
    }

    pub fn save_to_path(&mut self, path: &Path) -> Result<(), DbError> {
        self.apply_current_widths()?;
        self.workbook
            .save(path)
            .map_err(|e| DbError::Internal(format!("XLSX save failed: {e}")))
    }

    pub fn save_to_buffer(&mut self) -> Result<Vec<u8>, DbError> {
        self.apply_current_widths()?;
        self.workbook
            .save_to_buffer()
            .map_err(|e| DbError::Internal(format!("XLSX save_to_buffer failed: {e}")))
    }
}

impl Default for XlsxExportWriter {
    fn default() -> Self {
        Self::new()
    }
}

fn write_xlsx_cell(
    sheet: &mut Worksheet,
    row: u32,
    col: u16,
    cell: &CellValue,
) -> Result<usize, DbError> {
    let map_err = |e| DbError::Internal(format!("XLSX cell write failed: {e}"));
    match cell {
        CellValue::Null => Ok(4),
        CellValue::Bool(b) => {
            sheet.write_boolean(row, col, *b).map_err(map_err)?;
            Ok(5)
        }
        CellValue::Int(i) => {
            sheet.write_number(row, col, *i as f64).map_err(map_err)?;
            Ok(i.to_string().len())
        }
        CellValue::BigInt(s) => {
            // Preserve precision for integers > 2^53 as strings
            if let Ok(i) = s.parse::<i64>() {
                if i.abs() <= 9_007_199_254_740_991 {
                    sheet.write_number(row, col, i as f64).map_err(map_err)?;
                    return Ok(s.len());
                }
            }
            sheet.write_string(row, col, s).map_err(map_err)?;
            Ok(s.len())
        }
        CellValue::Float(f) => {
            if f.is_finite() {
                sheet.write_number(row, col, *f).map_err(map_err)?;
            } else {
                sheet.write_string(row, col, f.to_string()).map_err(map_err)?;
            }
            Ok(f.to_string().len())
        }
        CellValue::Decimal(s) => {
            if let Ok(f) = s.parse::<f64>() {
                if f.is_finite() && s.len() <= 15 {
                    sheet.write_number(row, col, f).map_err(map_err)?;
                    return Ok(s.len());
                }
            }
            sheet.write_string(row, col, s).map_err(map_err)?;
            Ok(s.len())
        }
        CellValue::Text(s)
        | CellValue::Bytes(s)
        | CellValue::Uuid(s)
        | CellValue::Date(s)
        | CellValue::Time(s)
        | CellValue::Timestamp(s) => {
            // Excel single cell limit is 32,767 characters
            if s.chars().count() > 32_767 {
                let truncated: String = s.chars().take(32_767).collect();
                sheet.write_string(row, col, &truncated).map_err(map_err)?;
                Ok(50)
            } else {
                sheet.write_string(row, col, s).map_err(map_err)?;
                Ok(s.chars().count().min(55))
            }
        }
        CellValue::Json(v) => {
            let raw = serde_json::to_string(v).unwrap_or_default();
            let len = raw.chars().count();
            if len > 32_767 {
                let truncated: String = raw.chars().take(32_767).collect();
                sheet.write_string(row, col, &truncated).map_err(map_err)?;
            } else {
                sheet.write_string(row, col, &raw).map_err(map_err)?;
            }
            Ok(len.min(55))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_timestamped_sanitized_filename() {
        let name = build_export_filename("public.users/2026", ExportFormat::Xlsx, JsonExportMode::Array);
        assert!(name.starts_with("public_users_2026_"));
        assert!(name.ends_with(".xlsx"));

        let ndjson = build_export_filename("query_result", ExportFormat::Json, JsonExportMode::Ndjson);
        assert!(ndjson.starts_with("query_result_"));
        assert!(ndjson.ends_with(".ndjson"));
    }

    #[test]
    fn formats_csv_with_semicolon_and_cyrillic() {
        let cols = vec![
            ColumnMeta { name: "id".into(), data_type: "int".into() },
            ColumnMeta { name: "fio".into(), data_type: "text".into() },
        ];
        let rows = vec![vec![
            CellValue::Int(1),
            CellValue::Text("Иванов; Иван".into()),
        ]];
        let bytes = format_csv_chunk(b';', Some(&cols), &rows).unwrap();
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.contains("id;fio"));
        assert!(text.contains("1;\"Иванов; Иван\""));
    }

    #[test]
    fn writes_xlsx_with_types_and_valid_zip_signature() {
        let cols = vec![
            ColumnMeta { name: "id".into(), data_type: "int".into() },
            ColumnMeta { name: "name".into(), data_type: "text".into() },
            ColumnMeta { name: "active".into(), data_type: "bool".into() },
            ColumnMeta { name: "score".into(), data_type: "float".into() },
        ];
        let mut writer = XlsxExportWriter::new();
        writer.start_sheet("students:2026/01", &cols).unwrap();
        writer
            .write_rows(&[vec![
                CellValue::Int(42),
                CellValue::Text("Петров Пётр".into()),
                CellValue::Bool(true),
                CellValue::Float(95.5),
            ]])
            .unwrap();
        let buf = writer.save_to_buffer().unwrap();
        // XLSX is a ZIP archive starting with PK\x03\x04
        assert!(buf.len() > 100);
        assert_eq!(&buf[0..2], b"PK");
    }

    #[test]
    fn formats_sql_inserts_for_pg_and_mssql() {
        let cols = vec![
            ColumnMeta { name: "id".into(), data_type: "int".into() },
            ColumnMeta { name: "name".into(), data_type: "text".into() },
        ];
        let rows = vec![vec![CellValue::Int(1), CellValue::Text("O'Brien".into())]];
        let pg = format_sql_insert_chunk(DbEngine::Postgres, Some("public"), "users", &cols, &rows, false).unwrap();
        assert_eq!(pg, "INSERT INTO \"public\".\"users\" (\"id\", \"name\") VALUES (1, 'O''Brien');\n");

        let ms = format_sql_insert_chunk(DbEngine::Mssql, Some("dbo"), "users", &cols, &rows, false).unwrap();
        assert_eq!(ms, "INSERT INTO [dbo].[users] ([id], [name]) VALUES (1, N'O''Brien');\n");
    }
}
