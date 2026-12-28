use std::collections::HashMap;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Instant;

use axum::body::Body;
use axum::extract::{Multipart, Path, State};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue};
use axum::response::Response;
use axum::Json;
use bytes::Bytes;
use futures_util::Stream;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use schemaforge_db_core::{
    build_export_filename, build_split_schema_ddl, coerce_import_cell, decode_text_bytes,
    format_csv_chunk, format_row_json_object, format_sql_insert_chunk, generate_full_create_ddl,
    infer_columns, parse_import_bytes, quote_identifier, quote_qualified_name, split_batches,
    topological_sort_tables, BulkInsertProgress, CellValue, ColumnInfo, ColumnMeta, ColumnSpec,
    DatabaseDriver, DbEngine, DbError, ExportFormat, ExportRequest, ExportSource, ImportFormat,
    ImportParseOptions, ImportPreviewResult, JsonExportMode, QueryMessage, QueryOptions,
    RowStreamEvent, SqlExportMode, TableDefinition, TableSpec, TextEncoding, XlsxExportWriter,
};

use crate::auth::extract_session_token;
use crate::error::ApiError;
use crate::AppState;

/// Minimal `Stream` adapter over `tokio::sync::mpsc::Receiver<Result<Bytes, std::io::Error>>`.
struct MpscByteStream {
    rx: mpsc::Receiver<Result<Bytes, std::io::Error>>,
}

impl Stream for MpscByteStream {
    type Item = Result<Bytes, std::io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

/// Wrapper stream that deletes a temporary file automatically when dropped.
struct TempFileStream {
    inner: ReaderStream<tokio::fs::File>,
    temp_path: Option<PathBuf>,
}

impl Stream for TempFileStream {
    type Item = Result<Bytes, std::io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        Pin::new(&mut self.inner).poll_next(cx)
    }
}

impl Drop for TempFileStream {
    fn drop(&mut self) {
        if let Some(path) = self.temp_path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

async fn require_session_driver(
    state: &AppState,
    headers: &HeaderMap,
    conn_id: &str,
) -> Result<(String, Arc<dyn DatabaseDriver>), ApiError> {
    let token = extract_session_token(headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;
    let driver = state
        .sessions
        .get_driver(&token, conn_id)
        .await
        .ok_or_else(|| ApiError::not_found("Connection not found in current session"))?;
    Ok((token, driver))
}

fn make_select_all_sql(engine: DbEngine, def: &TableDefinition) -> Result<String, DbError> {
    let qualified = quote_qualified_name(engine, &[&def.schema, &def.name])?;
    let cols = if def.columns.is_empty() {
        "*".to_string()
    } else {
        def.columns
            .iter()
            .map(|c| quote_identifier(engine, &c.name))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ")
    };
    Ok(format!("SELECT {cols} FROM {qualified}"))
}

async fn send_bytes(
    tx: &mpsc::Sender<Result<Bytes, std::io::Error>>,
    data: impl Into<Bytes>,
) -> bool {
    tx.send(Ok(data.into())).await.is_ok()
}

fn send_stream_err(tx: &mpsc::Sender<Result<Bytes, std::io::Error>>, msg: String) {
    let _ = tx.try_send(Err(std::io::Error::other(msg)));
}

async fn resolve_export_tables(
    driver: &Arc<dyn DatabaseDriver>,
    db: Option<&str>,
    source: &ExportSource,
) -> Result<Vec<TableDefinition>, ApiError> {
    match source {
        ExportSource::Table { schema, table } => {
            let def = driver.get_table_details(db, schema, table).await?;
            Ok(vec![def])
        }
        ExportSource::Schema { schema, tables } => {
            let all = driver.list_tables(db, schema).await?;
            let filter_set: Option<HashMap<String, ()>> = tables.as_ref().map(|list| {
                list.iter()
                    .map(|n| (n.to_lowercase(), ()))
                    .collect()
            });
            let mut defs = Vec::new();
            for info in all {
                if let Some(f) = &filter_set {
                    if !f.contains_key(&info.name.to_lowercase()) {
                        continue;
                    }
                }
                let def = driver
                    .get_table_details(db, &info.schema, &info.name)
                    .await?;
                defs.push(def);
            }
            if defs.is_empty() {
                return Err(ApiError::bad_request(format!(
                    "No tables found to export in schema '{schema}'"
                )));
            }
            Ok(defs)
        }
        ExportSource::Query { .. } => Ok(Vec::new()),
    }
}

// ============================================================================
// 1. Streaming Export: POST /api/connections/{id}/export
// ============================================================================

pub async fn export_data(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ExportRequest>,
) -> Result<Response, ApiError> {
    let (_token, driver) = require_session_driver(&state, &headers, &id).await?;
    let db = req.database.clone();

    let base_name = match &req.source {
        ExportSource::Table { table, .. } => table.clone(),
        ExportSource::Schema { schema, .. } => {
            if let Some(db_name) = db.as_deref().filter(|s| !s.trim().is_empty()) {
                format!("{db_name}_{schema}")
            } else {
                schema.clone()
            }
        }
        ExportSource::Query { name, .. } => name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("query_result")
            .to_string(),
    };

    if let ExportSource::Query { sql, .. } = &req.source {
        if sql.trim().is_empty() {
            return Err(ApiError::bad_request("SQL query must not be empty for export"));
        }
    }

    let filename = build_export_filename(&base_name, req.format, req.json_mode);
    let content_type = req.format.content_type(req.json_mode);
    let disposition = format!("attachment; filename=\"{filename}\"");

    // Pre-fetch table definitions for Table / Schema exports so validation errors return HTTP 4xx before streaming begins.
    let tables = resolve_export_tables(&driver, db.as_deref(), &req.source).await?;

    // XLSX: stream rows into constant-memory workbook saved to temp file, then stream temp file in chunks.
    if req.format == ExportFormat::Xlsx {
        let temp_dir = std::env::temp_dir().join("schemaforge-exports");
        tokio::fs::create_dir_all(&temp_dir)
            .await
            .map_err(|e| ApiError::bad_request(format!("Failed to prepare export directory: {e}")))?;
        let temp_path = temp_dir.join(format!("{}.xlsx", Uuid::new_v4()));

        let write_res = build_xlsx_export_file(&driver, db.as_deref(), &req.source, &tables, &temp_path).await;
        if let Err(err) = write_res {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(err);
        }

        let file = tokio::fs::File::open(&temp_path)
            .await
            .map_err(|e| ApiError::bad_request(format!("Failed to open generated XLSX: {e}")))?;
        let stream = TempFileStream {
            inner: ReaderStream::with_capacity(file, 64 * 1024),
            temp_path: Some(temp_path),
        };

        let mut resp = Response::new(Body::from_stream(stream));
        resp.headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
        if let Ok(val) = HeaderValue::from_str(&disposition) {
            resp.headers_mut().insert(CONTENT_DISPOSITION, val);
        }
        return Ok(resp);
    }

    // Streaming SQL / CSV / JSON over bounded mpsc channel (constant RAM usage)
    let (out_tx, out_rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);

    let driver_clone = Arc::clone(&driver);
    let req_clone = req.clone();
    tokio::spawn(async move {
        let res = match req_clone.format {
            ExportFormat::Sql => {
                stream_sql_export(&driver_clone, &req_clone, &tables, &out_tx).await
            }
            ExportFormat::Csv => {
                stream_csv_export(&driver_clone, &req_clone, &tables, &out_tx).await
            }
            ExportFormat::Json => {
                stream_json_export(&driver_clone, &req_clone, &tables, &out_tx).await
            }
            ExportFormat::Xlsx => unreachable!(),
        };
        if let Err(err) = res {
            send_stream_err(&out_tx, err.to_string());
        }
    });

    let mut resp = Response::new(Body::from_stream(MpscByteStream { rx: out_rx }));
    resp.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    if let Ok(val) = HeaderValue::from_str(&disposition) {
        resp.headers_mut().insert(CONTENT_DISPOSITION, val);
    }
    Ok(resp)
}

async fn build_xlsx_export_file(
    driver: &Arc<dyn DatabaseDriver>,
    db: Option<&str>,
    source: &ExportSource,
    tables: &[TableDefinition],
    temp_path: &std::path::Path,
) -> Result<(), ApiError> {
    let mut writer = XlsxExportWriter::new();
    let engine = driver.engine();

    match source {
        ExportSource::Query { sql, name } => {
            let sheet_label = name
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("QueryResult");
            stream_into_xlsx_sheet(driver, db, sql, sheet_label, &mut writer).await?;
        }
        ExportSource::Table { .. } | ExportSource::Schema { .. } => {
            let topo = topological_sort_tables(tables);
            for idx in topo.ordered_indices {
                let def = &tables[idx];
                let select_sql = make_select_all_sql(engine, def)?;
                stream_into_xlsx_sheet(driver, db, &select_sql, &def.name, &mut writer).await?;
            }
        }
    }

    writer.save_to_path(temp_path)?;
    Ok(())
}

async fn stream_into_xlsx_sheet(
    driver: &Arc<dyn DatabaseDriver>,
    db: Option<&str>,
    sql: &str,
    sheet_name: &str,
    writer: &mut XlsxExportWriter,
) -> Result<(), ApiError> {
    let (row_tx, mut row_rx) = mpsc::channel::<Result<RowStreamEvent, DbError>>(8);
    let drv = Arc::clone(driver);
    let sql_owned = sql.to_string();
    let db_owned = db.map(str::to_string);

    let producer = tokio::spawn(async move {
        drv.stream_query_rows(&sql_owned, db_owned.as_deref(), row_tx)
            .await
    });

    let mut started = false;
    while let Some(evt) = row_rx.recv().await {
        match evt? {
            RowStreamEvent::Columns(cols) => {
                writer.start_sheet(sheet_name, &cols)?;
                started = true;
            }
            RowStreamEvent::Rows(rows) => {
                if !started {
                    let fallback_cols: Vec<ColumnMeta> = (0..rows.first().map_or(0, Vec::len))
                        .map(|i| ColumnMeta {
                            name: format!("col_{}", i + 1),
                            data_type: "text".to_string(),
                        })
                        .collect();
                    writer.start_sheet(sheet_name, &fallback_cols)?;
                    started = true;
                }
                writer.write_rows(&rows)?;
            }
        }
    }

    if !started {
        writer.start_sheet(sheet_name, &[])?;
    }

    match producer.await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(e)) => Err(e.into()),
        Err(e) => Err(ApiError::bad_request(format!("Export task failed: {e}"))),
    }
}

async fn stream_sql_export(
    driver: &Arc<dyn DatabaseDriver>,
    req: &ExportRequest,
    tables: &[TableDefinition],
    out_tx: &mpsc::Sender<Result<Bytes, std::io::Error>>,
) -> Result<(), DbError> {
    let engine = driver.engine();
    let db = req.database.as_deref();

    let header = format!(
        "-- SchemaForge SQL Export ({engine})\n-- Mode: {:?}\n\n",
        req.sql_mode
    );
    if !send_bytes(out_tx, header).await {
        return Ok(());
    }

    if let ExportSource::Query { sql, name } = &req.source {
        let target_name = name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("exported_query");

        let (row_tx, mut row_rx) = mpsc::channel::<Result<RowStreamEvent, DbError>>(8);
        let drv = Arc::clone(driver);
        let sql_owned = sql.clone();
        let db_owned = db.map(str::to_string);
        let handle = tokio::spawn(async move {
            drv.stream_query_rows(&sql_owned, db_owned.as_deref(), row_tx)
                .await
        });

        let mut cols: Vec<ColumnMeta> = Vec::new();
        while let Some(evt) = row_rx.recv().await {
            match evt? {
                RowStreamEvent::Columns(c) => cols = c,
                RowStreamEvent::Rows(rows) => {
                    let chunk = format_sql_insert_chunk(engine, None, target_name, &cols, &rows, false)?;
                    if !chunk.is_empty() && !send_bytes(out_tx, chunk).await {
                        return Ok(());
                    }
                }
            }
        }
        let _ = handle.await.map_err(|e| DbError::Internal(e.to_string()))?;
        return Ok(());
    }

    let split = build_split_schema_ddl(engine, tables)?;
    let ordered_indices = split.ordered_indices;
    let pre_data_ddl = split.pre_data_ddl;
    let post_data_ddl = split.post_data_ddl;

    // 1. Pre-data DDL (CREATE TABLE in topological FK order)
    if matches!(req.sql_mode, SqlExportMode::DdlOnly | SqlExportMode::DdlAndData) {
        for stmt in &pre_data_ddl {
            if !send_bytes(out_tx, format!("{stmt}\n\n")).await {
                return Ok(());
            }
        }
    }

    // 2. Data (INSERT statements streamed per table in topological parent -> child order)
    if matches!(req.sql_mode, SqlExportMode::DataOnly | SqlExportMode::DdlAndData) {
        for &idx in &ordered_indices {
            let def = &tables[idx];
            let has_identity = def.columns.iter().any(|c| c.is_identity);
            let qualified = quote_qualified_name(engine, &[&def.schema, &def.name])?;

            if !send_bytes(
                out_tx,
                format!("-- Data for {}.{}\n", def.schema, def.name),
            )
            .await
            {
                return Ok(());
            }

            if engine == DbEngine::Mssql
                && has_identity
                && !send_bytes(out_tx, format!("SET IDENTITY_INSERT {qualified} ON;\n")).await
            {
                return Ok(());
            }

            let select_sql = make_select_all_sql(engine, def)?;
            let (row_tx, mut row_rx) = mpsc::channel::<Result<RowStreamEvent, DbError>>(8);
            let drv = Arc::clone(driver);
            let db_owned = db.map(str::to_string);
            let handle = tokio::spawn(async move {
                drv.stream_query_rows(&select_sql, db_owned.as_deref(), row_tx)
                    .await
            });

            let mut cols: Vec<ColumnMeta> = def
                .columns
                .iter()
                .map(|c| ColumnMeta {
                    name: c.name.clone(),
                    data_type: c.data_type.clone(),
                })
                .collect();

            while let Some(evt) = row_rx.recv().await {
                match evt? {
                    RowStreamEvent::Columns(c) => {
                        if !c.is_empty() {
                            cols = c;
                        }
                    }
                    RowStreamEvent::Rows(rows) => {
                        let chunk = format_sql_insert_chunk(
                            engine,
                            Some(&def.schema),
                            &def.name,
                            &cols,
                            &rows,
                            has_identity,
                        )?;
                        if !chunk.is_empty() && !send_bytes(out_tx, chunk).await {
                            return Ok(());
                        }
                    }
                }
            }
            handle
                .await
                .map_err(|e| DbError::Internal(e.to_string()))??;

            if engine == DbEngine::Mssql
                && has_identity
                && !send_bytes(out_tx, format!("SET IDENTITY_INSERT {qualified} OFF;\n")).await
            {
                return Ok(());
            }
            if !send_bytes(out_tx, "\n").await {
                return Ok(());
            }
        }
    }

    // 3. Post-data DDL (FOREIGN KEY constraints, indexes, comments)
    if matches!(req.sql_mode, SqlExportMode::DdlOnly | SqlExportMode::DdlAndData) {
        for stmt in &post_data_ddl {
            if !send_bytes(out_tx, format!("{stmt}\n\n")).await {
                return Ok(());
            }
        }
    }

    Ok(())
}

async fn stream_csv_export(
    driver: &Arc<dyn DatabaseDriver>,
    req: &ExportRequest,
    tables: &[TableDefinition],
    out_tx: &mpsc::Sender<Result<Bytes, std::io::Error>>,
) -> Result<(), DbError> {
    let delim = req.csv_delimiter_byte();
    let db = req.database.as_deref();
    let engine = driver.engine();

    if req.csv_utf8_bom && !send_bytes(out_tx, Bytes::from_static(b"\xEF\xBB\xBF")).await {
        return Ok(());
    }

    match &req.source {
        ExportSource::Query { sql, .. } => {
            stream_single_csv(driver, db, sql, delim, req.csv_include_headers, out_tx).await
        }
        ExportSource::Table { .. } => {
            let def = &tables[0];
            let sql = make_select_all_sql(engine, def)?;
            stream_single_csv(driver, db, &sql, delim, req.csv_include_headers, out_tx).await
        }
        ExportSource::Schema { .. } => {
            let topo = topological_sort_tables(tables);
            for (pos, idx) in topo.ordered_indices.into_iter().enumerate() {
                let def = &tables[idx];
                if pos > 0 && !send_bytes(out_tx, "\n").await {
                    return Ok(());
                }
                if !send_bytes(out_tx, format!("# table: {}.{}\n", def.schema, def.name)).await {
                    return Ok(());
                }
                let sql = make_select_all_sql(engine, def)?;
                stream_single_csv(driver, db, &sql, delim, req.csv_include_headers, out_tx).await?;
            }
            Ok(())
        }
    }
}

async fn stream_single_csv(
    driver: &Arc<dyn DatabaseDriver>,
    db: Option<&str>,
    sql: &str,
    delim: u8,
    include_headers: bool,
    out_tx: &mpsc::Sender<Result<Bytes, std::io::Error>>,
) -> Result<(), DbError> {
    let (row_tx, mut row_rx) = mpsc::channel::<Result<RowStreamEvent, DbError>>(8);
    let drv = Arc::clone(driver);
    let sql_owned = sql.to_string();
    let db_owned = db.map(str::to_string);

    let handle = tokio::spawn(async move {
        drv.stream_query_rows(&sql_owned, db_owned.as_deref(), row_tx)
            .await
    });

    let mut header_written = false;
    while let Some(evt) = row_rx.recv().await {
        match evt? {
            RowStreamEvent::Columns(cols) => {
                if include_headers && !header_written && !cols.is_empty() {
                    let bytes = format_csv_chunk(delim, Some(&cols), &[])?;
                    header_written = true;
                    if !send_bytes(out_tx, bytes).await {
                        return Ok(());
                    }
                }
            }
            RowStreamEvent::Rows(rows) => {
                let bytes = format_csv_chunk(delim, None, &rows)?;
                if !bytes.is_empty() && !send_bytes(out_tx, bytes).await {
                    return Ok(());
                }
            }
        }
    }

    handle
        .await
        .map_err(|e| DbError::Internal(e.to_string()))??;
    Ok(())
}

async fn stream_json_export(
    driver: &Arc<dyn DatabaseDriver>,
    req: &ExportRequest,
    tables: &[TableDefinition],
    out_tx: &mpsc::Sender<Result<Bytes, std::io::Error>>,
) -> Result<(), DbError> {
    let db = req.database.as_deref();
    let engine = driver.engine();

    match (&req.source, req.json_mode) {
        (ExportSource::Query { sql, .. }, JsonExportMode::Array) => {
            stream_json_array(driver, db, sql, out_tx).await
        }
        (ExportSource::Query { sql, .. }, JsonExportMode::Ndjson) => {
            stream_json_ndjson(driver, db, sql, None, out_tx).await
        }
        (ExportSource::Table { .. }, JsonExportMode::Array) => {
            let sql = make_select_all_sql(engine, &tables[0])?;
            stream_json_array(driver, db, &sql, out_tx).await
        }
        (ExportSource::Table { .. }, JsonExportMode::Ndjson) => {
            let sql = make_select_all_sql(engine, &tables[0])?;
            stream_json_ndjson(driver, db, &sql, None, out_tx).await
        }
        (ExportSource::Schema { .. }, JsonExportMode::Array) => {
            let topo = topological_sort_tables(tables);
            if !send_bytes(out_tx, "{\n").await {
                return Ok(());
            }
            for (pos, idx) in topo.ordered_indices.into_iter().enumerate() {
                let def = &tables[idx];
                let key = serde_json::to_string(&def.name).unwrap_or_else(|_| "\"table\"".into());
                let prefix = if pos > 0 {
                    format!(",\n  {key}: ")
                } else {
                    format!("  {key}: ")
                };
                if !send_bytes(out_tx, prefix).await {
                    return Ok(());
                }
                let sql = make_select_all_sql(engine, def)?;
                stream_json_array(driver, db, &sql, out_tx).await?;
            }
            let _ = send_bytes(out_tx, "\n}\n").await;
            Ok(())
        }
        (ExportSource::Schema { .. }, JsonExportMode::Ndjson) => {
            let topo = topological_sort_tables(tables);
            for idx in topo.ordered_indices {
                let def = &tables[idx];
                let sql = make_select_all_sql(engine, def)?;
                let tag = format!("{}.{}", def.schema, def.name);
                stream_json_ndjson(driver, db, &sql, Some(&tag), out_tx).await?;
            }
            Ok(())
        }
    }
}

async fn stream_json_array(
    driver: &Arc<dyn DatabaseDriver>,
    db: Option<&str>,
    sql: &str,
    out_tx: &mpsc::Sender<Result<Bytes, std::io::Error>>,
) -> Result<(), DbError> {
    let (row_tx, mut row_rx) = mpsc::channel::<Result<RowStreamEvent, DbError>>(8);
    let drv = Arc::clone(driver);
    let sql_owned = sql.to_string();
    let db_owned = db.map(str::to_string);

    let handle = tokio::spawn(async move {
        drv.stream_query_rows(&sql_owned, db_owned.as_deref(), row_tx)
            .await
    });

    if !send_bytes(out_tx, "[").await {
        return Ok(());
    }

    let mut cols: Vec<ColumnMeta> = Vec::new();
    let mut first = true;
    while let Some(evt) = row_rx.recv().await {
        match evt? {
            RowStreamEvent::Columns(c) => cols = c,
            RowStreamEvent::Rows(rows) => {
                let mut buf = String::with_capacity(rows.len() * 64);
                for row in &rows {
                    if !first {
                        buf.push_str(",\n");
                    } else {
                        buf.push('\n');
                        first = false;
                    }
                    buf.push_str(&format_row_json_object(&cols, row, None)?);
                }
                if !buf.is_empty() && !send_bytes(out_tx, buf).await {
                    return Ok(());
                }
            }
        }
    }

    handle
        .await
        .map_err(|e| DbError::Internal(e.to_string()))??;
    if !first {
        let _ = send_bytes(out_tx, "\n]").await;
    } else {
        let _ = send_bytes(out_tx, "]").await;
    }
    Ok(())
}

async fn stream_json_ndjson(
    driver: &Arc<dyn DatabaseDriver>,
    db: Option<&str>,
    sql: &str,
    table_tag: Option<&str>,
    out_tx: &mpsc::Sender<Result<Bytes, std::io::Error>>,
) -> Result<(), DbError> {
    let (row_tx, mut row_rx) = mpsc::channel::<Result<RowStreamEvent, DbError>>(8);
    let drv = Arc::clone(driver);
    let sql_owned = sql.to_string();
    let db_owned = db.map(str::to_string);

    let handle = tokio::spawn(async move {
        drv.stream_query_rows(&sql_owned, db_owned.as_deref(), row_tx)
            .await
    });

    let mut cols: Vec<ColumnMeta> = Vec::new();
    while let Some(evt) = row_rx.recv().await {
        match evt? {
            RowStreamEvent::Columns(c) => cols = c,
            RowStreamEvent::Rows(rows) => {
                let mut buf = String::with_capacity(rows.len() * 64);
                for row in &rows {
                    buf.push_str(&format_row_json_object(&cols, row, table_tag)?);
                    buf.push('\n');
                }
                if !buf.is_empty() && !send_bytes(out_tx, buf).await {
                    return Ok(());
                }
            }
        }
    }

    handle
        .await
        .map_err(|e| DbError::Internal(e.to_string()))??;
    Ok(())
}

// ============================================================================
// 2. Import Wizard: preview, repreview, and streaming transactional execute
// ============================================================================

fn parse_encoding_field(raw: &str) -> TextEncoding {
    match raw.trim().to_ascii_lowercase().as_str() {
        "utf-8" | "utf8" => TextEncoding::Utf8,
        "windows-1251" | "cp1251" | "win1251" => TextEncoding::Windows1251,
        _ => TextEncoding::Auto,
    }
}

fn parse_format_field(raw: &str) -> Option<ImportFormat> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "csv" => Some(ImportFormat::Csv),
        "json" | "ndjson" => Some(ImportFormat::Json),
        "xlsx" | "xls" | "excel" => Some(ImportFormat::Xlsx),
        _ => None,
    }
}

pub async fn import_preview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    mut multipart: Multipart,
) -> Result<Json<ImportPreviewResult>, ApiError> {
    let (session_id, _driver) = require_session_driver(&state, &headers, &id).await?;

    let mut file_bytes: Option<Vec<u8>> = None;
    let mut file_name = "upload.csv".to_string();
    let mut format_opt: Option<ImportFormat> = None;
    let mut encoding = TextEncoding::Auto;
    let mut delimiter: Option<String> = None;
    let mut has_header = true;
    let mut sheet_name: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(format!("Invalid multipart payload: {e}")))?
    {
        let name = field.name().unwrap_or_default().to_string();
        match name.as_str() {
            "file" => {
                if let Some(fname) = field.file_name() {
                    if !fname.trim().is_empty() {
                        file_name = fname.to_string();
                    }
                }
                let data = field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::bad_request(format!("Failed to read uploaded file: {e}")))?;
                file_bytes = Some(data.to_vec());
            }
            "format" => {
                let v = field.text().await.unwrap_or_default();
                format_opt = parse_format_field(&v);
            }
            "encoding" => {
                let v = field.text().await.unwrap_or_default();
                encoding = parse_encoding_field(&v);
            }
            "delimiter" => {
                let v = field.text().await.unwrap_or_default();
                if !v.is_empty() && v != "auto" {
                    delimiter = Some(v);
                }
            }
            "hasHeader" => {
                let v = field.text().await.unwrap_or_default();
                has_header = !matches!(v.trim().to_ascii_lowercase().as_str(), "false" | "0" | "no");
            }
            "sheetName" => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    sheet_name = Some(v);
                }
            }
            _ => {}
        }
    }

    let bytes = file_bytes.ok_or_else(|| ApiError::bad_request("No file uploaded in 'file' field"))?;
    if bytes.is_empty() {
        return Err(ApiError::bad_request("Uploaded file is empty"));
    }

    let format = format_opt
        .or_else(|| ImportFormat::from_filename(&file_name))
        .ok_or_else(|| {
            ApiError::bad_request(
                "Unsupported file format; please upload a .csv, .json, .ndjson, or .xlsx file",
            )
        })?;

    let parse_opts = ImportParseOptions {
        format,
        encoding,
        delimiter,
        has_header,
        sheet_name,
    };

    let parsed = parse_import_bytes(&bytes, &parse_opts)?;
    let columns = infer_columns(&parsed.headers, &parsed.rows);
    let total_rows = parsed.rows.len();
    let preview_rows: Vec<Vec<Option<String>>> = parsed.rows.into_iter().take(20).collect();

    let stored = state
        .uploads
        .save(&session_id, file_name.clone(), format, &bytes)
        .await
        .map_err(|e| ApiError::bad_request(format!("Failed to persist uploaded file: {e}")))?;

    Ok(Json(ImportPreviewResult {
        upload_id: stored.id,
        file_name,
        file_size: stored.file_size,
        format,
        detected_encoding: parsed.detected_encoding,
        detected_delimiter: parsed.detected_delimiter,
        has_header,
        sheet_names: parsed.sheet_names,
        selected_sheet: parsed.selected_sheet,
        columns,
        preview_rows,
        total_rows,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepreviewRequest {
    pub upload_id: String,
    #[serde(default)]
    pub format: Option<ImportFormat>,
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

pub async fn import_repreview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<RepreviewRequest>,
) -> Result<Json<ImportPreviewResult>, ApiError> {
    let (session_id, _driver) = require_session_driver(&state, &headers, &id).await?;
    let stored = state
        .uploads
        .get_for_session(&session_id, &req.upload_id)
        .await
        .ok_or_else(|| ApiError::not_found("Uploaded file session expired or not found"))?;

    let bytes = tokio::fs::read(&stored.path)
        .await
        .map_err(|e| ApiError::bad_request(format!("Failed to read uploaded file: {e}")))?;

    let format = req.format.unwrap_or(stored.format);
    let parse_opts = ImportParseOptions {
        format,
        encoding: req.encoding,
        delimiter: req.delimiter.filter(|d| !d.is_empty() && d != "auto"),
        has_header: req.has_header,
        sheet_name: req.sheet_name,
    };

    let parsed = parse_import_bytes(&bytes, &parse_opts)?;
    let columns = infer_columns(&parsed.headers, &parsed.rows);
    let total_rows = parsed.rows.len();
    let preview_rows: Vec<Vec<Option<String>>> = parsed.rows.into_iter().take(20).collect();

    Ok(Json(ImportPreviewResult {
        upload_id: stored.id,
        file_name: stored.file_name,
        file_size: stored.file_size,
        format,
        detected_encoding: parsed.detected_encoding,
        detected_delimiter: parsed.detected_delimiter,
        has_header: req.has_header,
        sheet_names: parsed.sheet_names,
        selected_sheet: parsed.selected_sheet,
        columns,
        preview_rows,
        total_rows,
    }))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportMode {
    Existing,
    New,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportColumnMapping {
    pub source_index: usize,
    pub target_column: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTableColumnDef {
    pub source_index: usize,
    pub name: String,
    pub data_type: String,
    #[serde(default = "default_true")]
    pub is_nullable: bool,
    #[serde(default)]
    pub is_primary_key: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteImportRequest {
    pub upload_id: String,
    #[serde(default)]
    pub database: Option<String>,
    pub mode: ImportMode,
    pub schema: String,
    pub table: String,
    pub parse_options: ImportParseOptions,
    #[serde(default)]
    pub mapping: Vec<ImportColumnMapping>,
    #[serde(default)]
    pub new_columns: Vec<NewTableColumnDef>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ImportStreamEvent {
    Started {
        #[serde(rename = "totalRows")]
        total_rows: usize,
        #[serde(rename = "tableCreated")]
        table_created: bool,
    },
    Progress {
        #[serde(rename = "processedRows")]
        processed_rows: usize,
        #[serde(rename = "insertedRows")]
        inserted_rows: usize,
        #[serde(rename = "totalRows")]
        total_rows: usize,
        percent: u8,
    },
    Completed {
        #[serde(rename = "insertedRows")]
        inserted_rows: usize,
        #[serde(rename = "executionTimeMs")]
        execution_time_ms: u64,
        #[serde(rename = "tableCreated")]
        table_created: bool,
    },
    Error {
        #[serde(rename = "rowNumber")]
        row_number: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        column: Option<String>,
        message: String,
        #[serde(rename = "rolledBack")]
        rolled_back: bool,
    },
}

fn ndjson_line<T: Serialize>(evt: &T) -> Bytes {
    let mut s = serde_json::to_string(evt).unwrap_or_else(|_| "{}".to_string());
    s.push('\n');
    Bytes::from(s)
}

pub async fn import_execute(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ExecuteImportRequest>,
) -> Result<Response, ApiError> {
    let (session_id, driver) = require_session_driver(&state, &headers, &id).await?;
    let stored = state
        .uploads
        .get_for_session(&session_id, &req.upload_id)
        .await
        .ok_or_else(|| ApiError::not_found("Uploaded file session expired or not found"))?;

    if req.schema.trim().is_empty() || req.table.trim().is_empty() {
        return Err(ApiError::bad_request("Schema and table name are required"));
    }

    let bytes = tokio::fs::read(&stored.path)
        .await
        .map_err(|e| ApiError::bad_request(format!("Failed to read uploaded file: {e}")))?;

    let parsed = parse_import_bytes(&bytes, &req.parse_options)?;
    let engine = driver.engine();
    let db = req.database.clone();

    // Prepare target columns & optional CREATE TABLE DDL before streaming starts
    let (target_cols, source_indices, pre_create_statements, table_created): (
        Vec<ColumnInfo>,
        Vec<usize>,
        Vec<String>,
        bool,
    ) = match req.mode {
        ImportMode::Existing => {
            if req.mapping.is_empty() {
                return Err(ApiError::bad_request(
                    "Map at least one source column to a target table column",
                ));
            }
            let def = driver
                .get_table_details(db.as_deref(), &req.schema, &req.table)
                .await?;
            let col_map: HashMap<String, ColumnInfo> = def
                .columns
                .into_iter()
                .map(|c| (c.name.clone(), c))
                .collect();

            let mut cols = Vec::with_capacity(req.mapping.len());
            let mut src_idxs = Vec::with_capacity(req.mapping.len());
            for m in &req.mapping {
                let info = col_map.get(&m.target_column).ok_or_else(|| {
                    ApiError::bad_request(format!(
                        "Target column '{}' does not exist in {}.{}",
                        m.target_column, req.schema, req.table
                    ))
                })?;
                cols.push(info.clone());
                src_idxs.push(m.source_index);
            }
            (cols, src_idxs, Vec::new(), false)
        }
        ImportMode::New => {
            if req.new_columns.is_empty() {
                return Err(ApiError::bad_request(
                    "Define at least one column for the new table",
                ));
            }
            let mut pk = Vec::new();
            let mut col_specs = Vec::with_capacity(req.new_columns.len());
            let mut cols = Vec::with_capacity(req.new_columns.len());
            let mut src_idxs = Vec::with_capacity(req.new_columns.len());

            for (pos, nc) in req.new_columns.iter().enumerate() {
                let col_name = nc.name.trim();
                let data_type = nc.data_type.trim();
                if col_name.is_empty() || data_type.is_empty() {
                    return Err(ApiError::bad_request(
                        "All new table columns must have a name and data type",
                    ));
                }
                if nc.is_primary_key {
                    pk.push(col_name.to_string());
                }
                let nullable = if nc.is_primary_key {
                    false
                } else {
                    nc.is_nullable
                };
                col_specs.push(ColumnSpec {
                    name: col_name.to_string(),
                    original_name: None,
                    data_type: data_type.to_string(),
                    is_nullable: nullable,
                    default_value: None,
                    is_primary_key: nc.is_primary_key,
                    is_identity: false,
                    identity_strategy: None,
                    is_unique: false,
                    comment: None,
                    ordinal_position: (pos + 1) as i32,
                });
                cols.push(ColumnInfo {
                    name: col_name.to_string(),
                    data_type: data_type.to_string(),
                    is_nullable: nullable,
                    default_value: None,
                    is_primary_key: nc.is_primary_key,
                    is_identity: false,
                    identity_generation: None,
                    max_length: None,
                    numeric_precision: None,
                    numeric_scale: None,
                    ordinal_position: (pos + 1) as i32,
                    comment: None,
                    default_constraint_name: None,
                });
                src_idxs.push(nc.source_index);
            }

            let spec = TableSpec {
                schema: req.schema.trim().to_string(),
                name: req.table.trim().to_string(),
                original_schema: None,
                original_name: None,
                columns: col_specs,
                primary_key: pk,
                primary_key_name: None,
                foreign_keys: vec![],
                indexes: vec![],
                check_constraints: vec![],
                unique_constraints: vec![],
                comment: None,
            };
            let ddl = generate_full_create_ddl(engine, &[spec])?;
            (cols, src_idxs, ddl.statements, true)
        }
    };

    let (out_tx, out_rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(16);
    let uploads = state.uploads.clone();
    let upload_id = req.upload_id.clone();
    let schema = req.schema.trim().to_string();
    let table = req.table.trim().to_string();

    tokio::spawn(async move {
        let total_rows = parsed.rows.len();
        let _ = send_bytes(
            &out_tx,
            ndjson_line(&ImportStreamEvent::Started {
                total_rows,
                table_created,
            }),
        )
        .await;

        // Validate & coerce all rows before opening transaction so type mismatches report exact row & column cleanly.
        let mut coerced_rows: Vec<Vec<CellValue>> = Vec::with_capacity(total_rows);
        for (row_idx, raw_row) in parsed.rows.iter().enumerate() {
            let mut typed_row = Vec::with_capacity(target_cols.len());
            for (col_pos, col_info) in target_cols.iter().enumerate() {
                let src_idx = source_indices[col_pos];
                let raw_val = raw_row.get(src_idx).and_then(|v| v.as_deref());
                match coerce_import_cell(raw_val, &col_info.data_type, engine) {
                    Ok(cell) => {
                        if matches!(cell, CellValue::Null) && !col_info.is_nullable {
                            let _ = send_bytes(
                                &out_tx,
                                ndjson_line(&ImportStreamEvent::Error {
                                    row_number: row_idx + 1,
                                    column: Some(col_info.name.clone()),
                                    message: format!(
                                        "NULL/empty value is not allowed in NOT NULL column '{}'",
                                        col_info.name
                                    ),
                                    rolled_back: true,
                                }),
                            )
                            .await;
                            return;
                        }
                        typed_row.push(cell);
                    }
                    Err(reason) => {
                        let _ = send_bytes(
                            &out_tx,
                            ndjson_line(&ImportStreamEvent::Error {
                                row_number: row_idx + 1,
                                column: Some(col_info.name.clone()),
                                message: reason,
                                rolled_back: true,
                            }),
                        )
                        .await;
                        return;
                    }
                }
            }
            coerced_rows.push(typed_row);
        }

        let (prog_tx, mut prog_rx) = mpsc::channel::<BulkInsertProgress>(16);
        let out_tx_prog = out_tx.clone();
        let prog_forward = tokio::spawn(async move {
            while let Some(p) = prog_rx.recv().await {
                let percent = if p.total_rows == 0 {
                    100
                } else {
                    ((p.processed_rows.saturating_mul(100)) / p.total_rows).min(100) as u8
                };
                if !send_bytes(
                    &out_tx_prog,
                    ndjson_line(&ImportStreamEvent::Progress {
                        processed_rows: p.processed_rows,
                        inserted_rows: p.inserted_rows,
                        total_rows: p.total_rows,
                        percent,
                    }),
                )
                .await
                {
                    break;
                }
            }
        });

        let result = driver
            .bulk_insert_rows(
                db.as_deref(),
                &schema,
                &table,
                &target_cols,
                &coerced_rows,
                &pre_create_statements,
                Some(prog_tx),
            )
            .await;

        let _ = prog_forward.await;

        match result {
            Ok(Ok(outcome)) => {
                uploads.remove(&upload_id).await;
                let _ = send_bytes(
                    &out_tx,
                    ndjson_line(&ImportStreamEvent::Completed {
                        inserted_rows: outcome.inserted_rows,
                        execution_time_ms: outcome.execution_time_ms,
                        table_created,
                    }),
                )
                .await;
            }
            Ok(Err(row_err)) => {
                let _ = send_bytes(
                    &out_tx,
                    ndjson_line(&ImportStreamEvent::Error {
                        row_number: row_err.row_number,
                        column: row_err.column,
                        message: row_err.message,
                        rolled_back: row_err.rolled_back,
                    }),
                )
                .await;
            }
            Err(db_err) => {
                let _ = send_bytes(
                    &out_tx,
                    ndjson_line(&ImportStreamEvent::Error {
                        row_number: 0,
                        column: None,
                        message: db_err.to_string(),
                        rolled_back: true,
                    }),
                )
                .await;
            }
        }
    });

    let mut resp = Response::new(Body::from_stream(MpscByteStream { rx: out_rx }));
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/x-ndjson; charset=utf-8"),
    );
    Ok(resp)
}

// ============================================================================
// 3. Execute .sql Script File (with GO / $$ batch parser & step-by-step log)
// ============================================================================

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ScriptStreamEvent {
    Started {
        #[serde(rename = "fileName")]
        file_name: String,
        #[serde(rename = "detectedEncoding")]
        detected_encoding: String,
        #[serde(rename = "totalBatches")]
        total_batches: usize,
    },
    BatchStart {
        #[serde(rename = "batchIndex")]
        batch_index: usize,
        #[serde(rename = "totalBatches")]
        total_batches: usize,
        #[serde(rename = "startLine")]
        start_line: u32,
        preview: String,
    },
    BatchDone {
        #[serde(rename = "batchIndex")]
        batch_index: usize,
        #[serde(rename = "startLine")]
        start_line: u32,
        #[serde(rename = "rowsAffected")]
        rows_affected: u64,
        #[serde(rename = "resultRows")]
        result_rows: usize,
        #[serde(rename = "executionTimeMs")]
        execution_time_ms: u64,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        messages: Vec<QueryMessage>,
    },
    BatchError {
        #[serde(rename = "batchIndex")]
        batch_index: usize,
        #[serde(rename = "startLine")]
        start_line: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        line: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        column: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        message: String,
    },
    Completed {
        #[serde(rename = "totalBatches")]
        total_batches: usize,
        #[serde(rename = "succeededBatches")]
        succeeded_batches: usize,
        #[serde(rename = "failedBatches")]
        failed_batches: usize,
        #[serde(rename = "totalRowsAffected")]
        total_rows_affected: u64,
        #[serde(rename = "executionTimeMs")]
        execution_time_ms: u64,
    },
}

pub async fn execute_sql_script(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    mut multipart: Multipart,
) -> Result<Response, ApiError> {
    let (_session_id, driver) = require_session_driver(&state, &headers, &id).await?;

    let mut raw_bytes: Option<Vec<u8>> = None;
    let mut file_name = "script.sql".to_string();
    let mut database: Option<String> = None;
    let mut encoding = TextEncoding::Auto;
    let mut stop_on_error = true;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(format!("Invalid multipart payload: {e}")))?
    {
        let name = field.name().unwrap_or_default().to_string();
        match name.as_str() {
            "file" => {
                if let Some(fname) = field.file_name() {
                    if !fname.trim().is_empty() {
                        file_name = fname.to_string();
                    }
                }
                let data = field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::bad_request(format!("Failed to read SQL file: {e}")))?;
                raw_bytes = Some(data.to_vec());
            }
            "sql" => {
                let text = field.text().await.unwrap_or_default();
                if raw_bytes.is_none() && !text.trim().is_empty() {
                    raw_bytes = Some(text.into_bytes());
                }
            }
            "database" => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    database = Some(v.trim().to_string());
                }
            }
            "encoding" => {
                let v = field.text().await.unwrap_or_default();
                encoding = parse_encoding_field(&v);
            }
            "stopOnError" => {
                let v = field.text().await.unwrap_or_default();
                stop_on_error =
                    !matches!(v.trim().to_ascii_lowercase().as_str(), "false" | "0" | "no");
            }
            _ => {}
        }
    }

    let bytes = raw_bytes.ok_or_else(|| ApiError::bad_request("No SQL script file provided"))?;
    let (sql_text, detected_encoding) = decode_text_bytes(&bytes, encoding);
    let batches = split_batches(driver.engine(), &sql_text);

    if batches.is_empty() {
        return Err(ApiError::bad_request("SQL script contains no executable statements"));
    }

    let (out_tx, out_rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(16);

    tokio::spawn(async move {
        let total_start = Instant::now();
        let total_batches = batches.len();
        let _ = send_bytes(
            &out_tx,
            ndjson_line(&ScriptStreamEvent::Started {
                file_name,
                detected_encoding: detected_encoding.to_string(),
                total_batches,
            }),
        )
        .await;

        let mut succeeded = 0usize;
        let mut failed = 0usize;
        let mut total_rows_affected = 0u64;

        for (idx, batch) in batches.into_iter().enumerate() {
            let batch_num = idx + 1;
            let preview: String = batch
                .sql
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with("--"))
                .take(2)
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(140)
                .collect();

            if !send_bytes(
                &out_tx,
                ndjson_line(&ScriptStreamEvent::BatchStart {
                    batch_index: batch_num,
                    total_batches,
                    start_line: batch.start_line,
                    preview,
                }),
            )
            .await
            {
                return;
            }

            let step_start = Instant::now();
            let mut batch_failed = false;
            let mut batch_affected = 0u64;
            let mut batch_result_rows = 0usize;
            let mut batch_messages: Vec<QueryMessage> = Vec::new();

            let opts = QueryOptions {
                query_id: None,
                database: database.clone(),
                max_rows: 1000,
                timeout_ms: Some(120_000),
            };
            match driver.execute_query(&batch.sql, opts).await {
                Ok(res) => {
                    batch_affected = batch_affected.saturating_add(res.total_rows_affected);
                    batch_result_rows += res.result_sets.iter().map(|r| r.row_count).sum::<usize>();
                    batch_messages = res.messages;
                }
                Err(err) => {
                    batch_failed = true;
                    failed += 1;
                    let (line, column, code, message) = match err {
                        DbError::QueryFailed {
                            message,
                            code,
                            line,
                            column,
                            ..
                        } => {
                            let abs_line =
                                line.map(|l| batch.start_line.saturating_add(l.saturating_sub(1)));
                            (abs_line.or(Some(batch.start_line)), column, code, message)
                        }
                        other => (
                            Some(batch.start_line),
                            None,
                            Some(other.code().to_string()),
                            other.to_string(),
                        ),
                    };
                    let _ = send_bytes(
                        &out_tx,
                        ndjson_line(&ScriptStreamEvent::BatchError {
                            batch_index: batch_num,
                            start_line: batch.start_line,
                            line,
                            column,
                            code,
                            message,
                        }),
                    )
                    .await;
                }
            }

            if batch_failed {
                if stop_on_error {
                    break;
                }
            } else {
                succeeded += 1;
                total_rows_affected = total_rows_affected.saturating_add(batch_affected);
                let _ = send_bytes(
                    &out_tx,
                    ndjson_line(&ScriptStreamEvent::BatchDone {
                        batch_index: batch_num,
                        start_line: batch.start_line,
                        rows_affected: batch_affected,
                        result_rows: batch_result_rows,
                        execution_time_ms: step_start.elapsed().as_millis() as u64,
                        messages: batch_messages,
                    }),
                )
                .await;
            }
        }

        let _ = send_bytes(
            &out_tx,
            ndjson_line(&ScriptStreamEvent::Completed {
                total_batches,
                succeeded_batches: succeeded,
                failed_batches: failed,
                total_rows_affected,
                execution_time_ms: total_start.elapsed().as_millis() as u64,
            }),
        )
        .await;
    });

    let mut resp = Response::new(Body::from_stream(MpscByteStream { rx: out_rx }));
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/x-ndjson; charset=utf-8"),
    );
    Ok(resp)
}
