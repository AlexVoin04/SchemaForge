use std::collections::BTreeSet;
use std::io::Cursor;

use calamine::{open_workbook_auto_from_rs, Data, Reader};
use encoding_rs::{UTF_8, WINDOWS_1251};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::DbError;
use crate::models::{CellValue, DbEngine};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportFormat {
    Csv,
    Json,
    Xlsx,
}

impl ImportFormat {
    pub fn from_filename(name: &str) -> Option<Self> {
        let lower = name.to_lowercase();
        if lower.ends_with(".csv") || lower.ends_with(".tsv") || lower.ends_with(".txt") {
            Some(Self::Csv)
        } else if lower.ends_with(".json") || lower.ends_with(".ndjson") || lower.ends_with(".jsonl") {
            Some(Self::Json)
        } else if lower.ends_with(".xlsx") || lower.ends_with(".xls") || lower.ends_with(".ods") {
            Some(Self::Xlsx)
        } else {
            None
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum TextEncoding {
    #[default]
    Auto,
    Utf8,
    Windows1251,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportParseOptions {
    pub format: ImportFormat,
    #[serde(default)]
    pub encoding: TextEncoding,
    #[serde(default)]
    pub delimiter: Option<String>,
    #[serde(default = "default_true")]
    pub has_header: bool,
    #[serde(default)]
    pub sheet_name: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InferredColumn {
    pub index: usize,
    pub name: String,
    pub inferred_type_pg: String,
    pub inferred_type_mssql: String,
    pub is_nullable: bool,
    pub sample_values: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewResult {
    pub upload_id: String,
    pub file_name: String,
    pub file_size: usize,
    pub format: ImportFormat,
    pub detected_encoding: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detected_delimiter: Option<String>,
    pub has_header: bool,
    pub sheet_names: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_sheet: Option<String>,
    pub columns: Vec<InferredColumn>,
    pub preview_rows: Vec<Vec<Option<String>>>,
    pub total_rows: usize,
}

/// Decodes raw file bytes into UTF-8 text supporting UTF-8 (with or without BOM)
/// and Windows-1251. Returns `(decoded_text, detected_encoding_label)`.
pub fn decode_text_bytes(bytes: &[u8], encoding: TextEncoding) -> (String, &'static str) {
    // Strip UTF-8 BOM if present
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let (cow, _, _) = UTF_8.decode(&bytes[3..]);
        return (cow.into_owned(), "utf-8");
    }

    match encoding {
        TextEncoding::Utf8 => {
            let (cow, _, _) = UTF_8.decode(bytes);
            (cow.into_owned(), "utf-8")
        }
        TextEncoding::Windows1251 => {
            let (cow, _, _) = WINDOWS_1251.decode(bytes);
            (cow.into_owned(), "windows-1251")
        }
        TextEncoding::Auto => {
            if let Ok(s) = std::str::from_utf8(bytes) {
                (s.to_string(), "utf-8")
            } else {
                let (cow, _, _) = WINDOWS_1251.decode(bytes);
                (cow.into_owned(), "windows-1251")
            }
        }
    }
}

/// Heuristic CSV delimiter detection inspecting the first non-empty lines.
pub fn detect_csv_delimiter(text: &str) -> u8 {
    let sample: Vec<&str> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .take(5)
        .collect();
    if sample.is_empty() {
        return b';';
    }

    let candidates = [b';', b',', b'\t'];
    let mut best = b';';
    let mut best_score = 0usize;

    for delim in candidates {
        let ch = delim as char;
        let counts: Vec<usize> = sample
            .iter()
            .map(|line| {
                let mut in_quotes = false;
                let mut count = 0usize;
                for c in line.chars() {
                    if c == '"' {
                        in_quotes = !in_quotes;
                    } else if c == ch && !in_quotes {
                        count += 1;
                    }
                }
                count
            })
            .collect();

        let first = counts[0];
        if first == 0 {
            continue;
        }
        let consistent = counts.iter().all(|&c| c == first);
        let score = if consistent { first * 10 } else { first };
        if score > best_score {
            best_score = score;
            best = delim;
        }
    }

    best
}

#[derive(Debug, Clone)]
pub struct ParsedImportData {
    pub detected_encoding: String,
    pub detected_delimiter: Option<String>,
    pub sheet_names: Vec<String>,
    pub selected_sheet: Option<String>,
    pub headers: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
}

/// Parses CSV, JSON (array or NDJSON), or XLSX bytes into normalized headers and string rows.
pub fn parse_import_bytes(
    bytes: &[u8],
    options: &ImportParseOptions,
) -> Result<ParsedImportData, DbError> {
    match options.format {
        ImportFormat::Csv => parse_csv_bytes(bytes, options),
        ImportFormat::Json => parse_json_bytes(bytes, options),
        ImportFormat::Xlsx => parse_xlsx_bytes(bytes, options),
    }
}

fn parse_csv_bytes(bytes: &[u8], options: &ImportParseOptions) -> Result<ParsedImportData, DbError> {
    let (text, enc_label) = decode_text_bytes(bytes, options.encoding);
    let delim_byte = match options.delimiter.as_deref() {
        Some(",") => b',',
        Some(";") => b';',
        Some("\t") | Some("tab") => b'\t',
        _ => detect_csv_delimiter(&text),
    };
    let delim_label = match delim_byte {
        b',' => ",".to_string(),
        b'\t' => "\t".to_string(),
        _ => ";".to_string(),
    };

    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(delim_byte)
        .has_headers(options.has_header)
        .flexible(true)
        .from_reader(text.as_bytes());

    let mut headers: Vec<String> = Vec::new();
    if options.has_header {
        let hdr = rdr
            .headers()
            .map_err(|e| DbError::InvalidConfig(format!("Failed to parse CSV header: {e}")))?;
        headers = hdr
            .iter()
            .enumerate()
            .map(|(i, h)| {
                let t = h.trim();
                if t.is_empty() {
                    format!("column_{}", i + 1)
                } else {
                    t.to_string()
                }
            })
            .collect();
    }

    let mut rows: Vec<Vec<Option<String>>> = Vec::new();
    let mut max_cols = headers.len();

    for (idx, rec_res) in rdr.records().enumerate() {
        let rec = rec_res.map_err(|e| {
            DbError::InvalidConfig(format!("CSV parse error at row {}: {e}", idx + 1))
        })?;
        if rec.len() > max_cols {
            max_cols = rec.len();
        }
        let row: Vec<Option<String>> = rec
            .iter()
            .map(|field| {
                if field.is_empty() {
                    None
                } else {
                    Some(field.to_string())
                }
            })
            .collect();
        rows.push(row);
    }

    while headers.len() < max_cols {
        headers.push(format!("column_{}", headers.len() + 1));
    }
    for row in &mut rows {
        if row.len() < max_cols {
            row.resize(max_cols, None);
        }
    }

    Ok(ParsedImportData {
        detected_encoding: enc_label.to_string(),
        detected_delimiter: Some(delim_label),
        sheet_names: Vec::new(),
        selected_sheet: None,
        headers,
        rows,
    })
}

fn parse_json_bytes(
    bytes: &[u8],
    options: &ImportParseOptions,
) -> Result<ParsedImportData, DbError> {
    let (text, enc_label) = decode_text_bytes(bytes, options.encoding);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidConfig("JSON file is empty".to_string()));
    }

    let objects: Vec<serde_json::Map<String, serde_json::Value>> = if trimmed.starts_with('[') {
        let arr: Vec<serde_json::Value> = serde_json::from_str(trimmed)
            .map_err(|e| DbError::InvalidConfig(format!("Invalid JSON array: {e}")))?;
        let mut out = Vec::with_capacity(arr.len());
        for (i, item) in arr.into_iter().enumerate() {
            match item {
                serde_json::Value::Object(map) => out.push(map),
                _ => {
                    return Err(DbError::InvalidConfig(format!(
                        "JSON item #{}, expected object",
                        i + 1
                    )));
                }
            }
        }
        out
    } else {
        // Try NDJSON (one JSON object per non-empty line) or single object
        let mut out = Vec::new();
        for (idx, line) in trimmed.lines().enumerate() {
            let l = line.trim();
            if l.is_empty() {
                continue;
            }
            let val: serde_json::Value = serde_json::from_str(l).map_err(|e| {
                DbError::InvalidConfig(format!("Invalid NDJSON at line {}: {e}", idx + 1))
            })?;
            match val {
                serde_json::Value::Object(map) => out.push(map),
                _ => {
                    return Err(DbError::InvalidConfig(format!(
                        "NDJSON line {}: expected JSON object",
                        idx + 1
                    )));
                }
            }
        }
        out
    };

    // Preserve first-seen key order across all objects
    let mut headers: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for obj in &objects {
        for key in obj.keys() {
            if seen.insert(key.clone()) {
                headers.push(key.clone());
            }
        }
    }

    let mut rows = Vec::with_capacity(objects.len());
    for obj in objects {
        let mut row = Vec::with_capacity(headers.len());
        for col in &headers {
            let cell = match obj.get(col) {
                None | Some(serde_json::Value::Null) => None,
                Some(serde_json::Value::String(s)) => Some(s.clone()),
                Some(serde_json::Value::Bool(b)) => Some(b.to_string()),
                Some(serde_json::Value::Number(n)) => Some(n.to_string()),
                Some(other) => Some(serde_json::to_string(other).unwrap_or_default()),
            };
            row.push(cell);
        }
        rows.push(row);
    }

    Ok(ParsedImportData {
        detected_encoding: enc_label.to_string(),
        detected_delimiter: None,
        sheet_names: Vec::new(),
        selected_sheet: None,
        headers,
        rows,
    })
}

fn parse_xlsx_bytes(
    bytes: &[u8],
    options: &ImportParseOptions,
) -> Result<ParsedImportData, DbError> {
    let cursor = Cursor::new(bytes);
    let mut workbook = open_workbook_auto_from_rs(cursor)
        .map_err(|e| DbError::InvalidConfig(format!("Failed to open Excel workbook: {e}")))?;

    let sheet_names = workbook.sheet_names().to_vec();
    if sheet_names.is_empty() {
        return Err(DbError::InvalidConfig(
            "Excel workbook contains no worksheets".to_string(),
        ));
    }

    let selected_sheet = options
        .sheet_name
        .as_deref()
        .filter(|name| sheet_names.iter().any(|s| s == name))
        .unwrap_or(&sheet_names[0])
        .to_string();

    let range = workbook
        .worksheet_range(&selected_sheet)
        .map_err(|e| DbError::InvalidConfig(format!("Failed to read sheet '{selected_sheet}': {e}")))?;

    let mut raw_rows: Vec<Vec<Option<String>>> = Vec::new();
    let mut max_cols = 0usize;
    for row in range.rows() {
        let converted: Vec<Option<String>> = row.iter().map(calamine_cell_to_string).collect();
        // Skip completely empty trailing/blank rows
        if converted.iter().all(|c| c.is_none()) {
            continue;
        }
        if converted.len() > max_cols {
            max_cols = converted.len();
        }
        raw_rows.push(converted);
    }

    let mut headers: Vec<String> = Vec::new();
    let data_rows: Vec<Vec<Option<String>>> = if options.has_header && !raw_rows.is_empty() {
        let first = raw_rows.remove(0);
        headers = first
            .into_iter()
            .enumerate()
            .map(|(i, v)| {
                v.map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("column_{}", i + 1))
            })
            .collect();
        raw_rows
    } else {
        raw_rows
    };

    while headers.len() < max_cols {
        headers.push(format!("column_{}", headers.len() + 1));
    }

    let mut rows = data_rows;
    for r in &mut rows {
        if r.len() < max_cols {
            r.resize(max_cols, None);
        }
    }

    Ok(ParsedImportData {
        detected_encoding: "xlsx".to_string(),
        detected_delimiter: None,
        sheet_names,
        selected_sheet: Some(selected_sheet),
        headers,
        rows,
    })
}

fn calamine_cell_to_string(cell: &Data) -> Option<String> {
    match cell {
        Data::Empty => None,
        Data::String(s) => {
            if s.is_empty() {
                None
            } else {
                Some(s.clone())
            }
        }
        Data::Int(i) => Some(i.to_string()),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_991.0 {
                Some(format!("{}", *f as i64))
            } else {
                Some(f.to_string())
            }
        }
        Data::Bool(b) => Some(b.to_string()),
        Data::DateTime(dt) => {
            if let Some(ndt) = dt.as_datetime() {
                Some(ndt.format("%Y-%m-%dT%H:%M:%S").to_string())
            } else {
                Some(dt.as_f64().to_string())
            }
        }
        Data::DateTimeIso(s) | Data::DurationIso(s) => Some(s.clone()),
        Data::Error(e) => Some(format!("#ERR:{e:?}")),
    }
}

/// Infers PostgreSQL and SQL Server column types by inspecting up to 500 sample rows.
pub fn infer_columns(headers: &[String], rows: &[Vec<Option<String>>]) -> Vec<InferredColumn> {
    let sample_limit = rows.len().min(500);
    headers
        .iter()
        .enumerate()
        .map(|(col_idx, name)| {
            let mut is_nullable = false;
            let mut non_null_count = 0usize;
            let mut all_bool = true;
            let mut all_i32 = true;
            let mut all_i64 = true;
            let mut all_float = true;
            let mut all_uuid = true;
            let mut all_date = true;
            let mut all_timestamp = true;
            let mut all_json = true;
            let mut max_len = 0usize;
            let mut samples = Vec::new();

            for row in rows.iter().take(sample_limit) {
                match row.get(col_idx).and_then(|v| v.as_deref()) {
                    None => {
                        is_nullable = true;
                    }
                    Some(raw) => {
                        let trimmed = raw.trim();
                        if trimmed.is_empty() {
                            is_nullable = true;
                            continue;
                        }
                        non_null_count += 1;
                        let char_len = raw.chars().count();
                        if char_len > max_len {
                            max_len = char_len;
                        }
                        if samples.len() < 3 {
                            samples.push(raw.chars().take(60).collect());
                        }

                        if all_bool && !is_bool_str(trimmed) {
                            all_bool = false;
                        }
                        if all_i32 && trimmed.parse::<i32>().is_err() {
                            all_i32 = false;
                        }
                        if all_i64 && trimmed.parse::<i64>().is_err() {
                            all_i64 = false;
                        }
                        if all_float && parse_float_str(trimmed).is_none() {
                            all_float = false;
                        }
                        if all_uuid && Uuid::parse_str(trimmed).is_err() {
                            all_uuid = false;
                        }
                        if all_date && !is_iso_date(trimmed) {
                            all_date = false;
                        }
                        if all_timestamp && !is_iso_timestamp(trimmed) {
                            all_timestamp = false;
                        }
                        if all_json
                            && !((trimmed.starts_with('{') && trimmed.ends_with('}'))
                                || (trimmed.starts_with('[') && trimmed.ends_with(']')))
                            || (all_json && serde_json::from_str::<serde_json::Value>(trimmed).is_err())
                        {
                            all_json = false;
                        }
                    }
                }
            }

            let (pg_type, mssql_type) = if non_null_count == 0 {
                ("text".to_string(), "nvarchar(255)".to_string())
            } else if all_bool {
                ("boolean".to_string(), "bit".to_string())
            } else if all_i32 {
                ("integer".to_string(), "int".to_string())
            } else if all_i64 {
                ("bigint".to_string(), "bigint".to_string())
            } else if all_float {
                ("double precision".to_string(), "float".to_string())
            } else if all_uuid {
                ("uuid".to_string(), "uniqueidentifier".to_string())
            } else if all_date {
                ("date".to_string(), "date".to_string())
            } else if all_timestamp {
                ("timestamp".to_string(), "datetime2".to_string())
            } else if all_json {
                ("jsonb".to_string(), "nvarchar(max)".to_string())
            } else if max_len <= 255 {
                let sz = (max_len.max(16).div_ceil(32) * 32).min(255);
                (format!("varchar({sz})"), format!("nvarchar({sz})"))
            } else {
                ("text".to_string(), "nvarchar(max)".to_string())
            };

            InferredColumn {
                index: col_idx,
                name: name.clone(),
                inferred_type_pg: pg_type,
                inferred_type_mssql: mssql_type,
                is_nullable,
                sample_values: samples,
            }
        })
        .collect()
}

fn is_bool_str(s: &str) -> bool {
    matches!(
        s.to_ascii_lowercase().as_str(),
        "true" | "false" | "t" | "f" | "yes" | "no" | "да" | "нет"
    )
}

fn parse_float_str(s: &str) -> Option<f64> {
    let normalized = if s.contains(',') && !s.contains('.') && s.matches(',').count() == 1 {
        s.replace(',', ".")
    } else {
        s.to_string()
    };
    normalized.parse::<f64>().ok().filter(|f| f.is_finite())
}

fn is_iso_date(s: &str) -> bool {
    chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
}

fn is_iso_timestamp(s: &str) -> bool {
    chrono::DateTime::parse_from_rfc3339(s).is_ok()
        || chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").is_ok()
        || chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f").is_ok()
        || chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S").is_ok()
        || chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f").is_ok()
}

/// Coerces a raw imported string into a typed `CellValue` matching the target SQL column type.
pub fn coerce_import_cell(
    raw: Option<&str>,
    target_type: &str,
    _engine: DbEngine,
) -> Result<CellValue, String> {
    let Some(val) = raw else {
        return Ok(CellValue::Null);
    };

    let lower = target_type.to_lowercase();
    let trimmed = val.trim();

    if trimmed.is_empty() {
        // Keep empty strings as empty text for text columns; treat as NULL for typed non-text columns
        if lower.contains("char") || lower.contains("text") || lower.contains("xml") {
            return Ok(CellValue::Text(String::new()));
        }
        return Ok(CellValue::Null);
    }

    if lower.contains("bool") || lower == "bit" {
        return match trimmed.to_ascii_lowercase().as_str() {
            "true" | "1" | "t" | "yes" | "y" | "да" => Ok(CellValue::Bool(true)),
            "false" | "0" | "f" | "no" | "n" | "нет" => Ok(CellValue::Bool(false)),
            _ => Err(format!("Cannot parse '{trimmed}' as boolean")),
        };
    }

    if lower == "int2"
        || lower == "int4"
        || lower == "smallint"
        || lower == "tinyint"
        || lower == "integer"
        || lower == "int"
        || lower == "serial"
    {
        let parsed = trimmed
            .parse::<i64>()
            .map_err(|_| format!("Cannot parse '{trimmed}' as integer"))?;
        return Ok(CellValue::Int(parsed));
    }

    if lower == "int8" || lower == "bigint" || lower == "bigserial" {
        trimmed
            .parse::<i64>()
            .map_err(|_| format!("Cannot parse '{trimmed}' as bigint"))?;
        return Ok(CellValue::BigInt(trimmed.to_string()));
    }

    if lower.contains("float") || lower.contains("double") || lower == "real" {
        let parsed = parse_float_str(trimmed)
            .ok_or_else(|| format!("Cannot parse '{trimmed}' as floating-point number"))?;
        return Ok(CellValue::Float(parsed));
    }

    if lower.contains("numeric") || lower.contains("decimal") || lower.contains("money") {
        let normalized = if trimmed.contains(',') && !trimmed.contains('.') {
            trimmed.replace(',', ".")
        } else {
            trimmed.to_string()
        };
        if normalized.parse::<rust_decimal::Decimal>().is_err() {
            return Err(format!("Cannot parse '{trimmed}' as decimal"));
        }
        return Ok(CellValue::Decimal(normalized));
    }

    if lower == "uuid" || lower == "uniqueidentifier" {
        let u = Uuid::parse_str(trimmed)
            .map_err(|_| format!("Cannot parse '{trimmed}' as UUID"))?;
        return Ok(CellValue::Uuid(u.to_string()));
    }

    if lower == "json" || lower == "jsonb" {
        let j: serde_json::Value = serde_json::from_str(trimmed)
            .map_err(|e| format!("Invalid JSON value: {e}"))?;
        return Ok(CellValue::Json(j));
    }

    if lower == "date" {
        return Ok(CellValue::Date(trimmed.to_string()));
    }

    if lower.starts_with("timestamp") || lower.starts_with("datetime") {
        return Ok(CellValue::Timestamp(trimmed.to_string()));
    }

    if lower == "time" || lower.starts_with("time ") {
        return Ok(CellValue::Time(trimmed.to_string()));
    }

    Ok(CellValue::Text(val.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ColumnMeta;
    use crate::transfer::export::XlsxExportWriter;

    #[test]
    fn decodes_windows_1251_csv_and_infers_types() {
        let sample_utf8 = "id;fio;score;active;created\n1;Иванов Иван;98.5;true;2026-09-01\n2;Петрова Анна;87.2;false;2026-09-02\n";
        let (encoded, _, _) = WINDOWS_1251.encode(sample_utf8);

        let parsed = parse_import_bytes(
            &encoded,
            &ImportParseOptions {
                format: ImportFormat::Csv,
                encoding: TextEncoding::Auto,
                delimiter: None,
                has_header: true,
                sheet_name: None,
            },
        )
        .unwrap();

        assert_eq!(parsed.detected_encoding, "windows-1251");
        assert_eq!(parsed.detected_delimiter.as_deref(), Some(";"));
        assert_eq!(parsed.headers, vec!["id", "fio", "score", "active", "created"]);
        assert_eq!(parsed.rows.len(), 2);
        assert_eq!(parsed.rows[0][1].as_deref(), Some("Иванов Иван"));

        let inferred = infer_columns(&parsed.headers, &parsed.rows);
        assert_eq!(inferred[0].inferred_type_pg, "integer");
        assert_eq!(inferred[0].inferred_type_mssql, "int");
        assert!(inferred[1].inferred_type_pg.starts_with("varchar"));
        assert_eq!(inferred[2].inferred_type_pg, "double precision");
        assert_eq!(inferred[3].inferred_type_pg, "boolean");
        assert_eq!(inferred[4].inferred_type_pg, "date");
    }

    #[test]
    fn parses_json_array_and_ndjson() {
        let arr = br#"[{"id":1,"name":"Alice"},{"id":2,"name":"Bob","extra":true}]"#;
        let parsed = parse_import_bytes(
            arr,
            &ImportParseOptions {
                format: ImportFormat::Json,
                encoding: TextEncoding::Utf8,
                delimiter: None,
                has_header: true,
                sheet_name: None,
            },
        )
        .unwrap();
        assert_eq!(parsed.headers, vec!["id", "name", "extra"]);
        assert_eq!(parsed.rows.len(), 2);
        assert_eq!(parsed.rows[0][2], None);
        assert_eq!(parsed.rows[1][2].as_deref(), Some("true"));

        let ndjson = "{\"a\":10}\n{\"a\":20}\n";
        let parsed2 = parse_import_bytes(
            ndjson.as_bytes(),
            &ImportParseOptions {
                format: ImportFormat::Json,
                encoding: TextEncoding::Utf8,
                delimiter: None,
                has_header: true,
                sheet_name: None,
            },
        )
        .unwrap();
        assert_eq!(parsed2.rows.len(), 2);
        assert_eq!(parsed2.rows[1][0].as_deref(), Some("20"));
    }

    #[test]
    fn roundtrips_xlsx_export_and_import() {
        let cols = vec![
            ColumnMeta { name: "id".into(), data_type: "int".into() },
            ColumnMeta { name: "title".into(), data_type: "text".into() },
            ColumnMeta { name: "ok".into(), data_type: "bool".into() },
        ];
        let mut writer = XlsxExportWriter::new();
        writer.start_sheet("Курсы", &cols).unwrap();
        writer
            .write_rows(&[
                vec![CellValue::Int(1), CellValue::Text("Базы данных".into()), CellValue::Bool(true)],
                vec![CellValue::Int(2), CellValue::Text("Алгоритмы".into()), CellValue::Bool(false)],
            ])
            .unwrap();
        let buf = writer.save_to_buffer().unwrap();

        let parsed = parse_import_bytes(
            &buf,
            &ImportParseOptions {
                format: ImportFormat::Xlsx,
                encoding: TextEncoding::Auto,
                delimiter: None,
                has_header: true,
                sheet_name: None,
            },
        )
        .unwrap();

        assert_eq!(parsed.sheet_names, vec!["Курсы"]);
        assert_eq!(parsed.headers, vec!["id", "title", "ok"]);
        assert_eq!(parsed.rows.len(), 2);
        assert_eq!(parsed.rows[0][1].as_deref(), Some("Базы данных"));
        assert_eq!(parsed.rows[1][2].as_deref(), Some("false"));
    }
}
