use std::collections::{BTreeMap, BTreeSet};

use crate::error::DbError;
use crate::models::{DbEngine, TableDefinition};
use crate::sql::split_batches;

use super::models::{
    strip_leading_check_keyword, CheckConstraintSpec, ColumnAlterDiff, ColumnRename, ColumnSpec,
    DiagramDiff, DroppedColumn, ForeignKeySpec, IndexSpec, PrimaryKeySpec, TableAlterDiff,
    TableDiff, TableRef, TableSpec, UniqueConstraintSpec,
};

pub(crate) fn normalize_comment(comment: Option<&str>) -> Option<String> {
    comment
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(crate) fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_outer_parens(input: &str) -> &str {
    let mut s = input.trim();
    while s.starts_with('(') && s.ends_with(')') {
        let mut depth = 0i32;
        let mut encloses_all = true;
        let mut in_single_quote = false;
        let chars: Vec<char> = s.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let ch = chars[i];
            if in_single_quote {
                if ch == '\'' {
                    if i + 1 < chars.len() && chars[i + 1] == '\'' {
                        i += 1;
                    } else {
                        in_single_quote = false;
                    }
                }
            } else if ch == '\'' {
                in_single_quote = true;
            } else if ch == '(' {
                depth += 1;
            } else if ch == ')' {
                depth -= 1;
                if depth == 0 && i < chars.len() - 1 {
                    encloses_all = false;
                    break;
                }
            }
            i += 1;
        }
        if encloses_all && depth == 0 {
            s = s[1..s.len() - 1].trim();
        } else {
            break;
        }
    }
    s
}

pub(crate) fn normalize_default_expr(expr: &str) -> String {
    let stripped = strip_outer_parens(expr);
    collapse_whitespace(stripped)
}

pub(crate) fn normalize_check_expr(expr: &str) -> String {
    let without_kw = strip_leading_check_keyword(expr);
    let stripped = strip_outer_parens(&without_kw);
    collapse_whitespace(stripped)
}

pub(crate) fn normalize_data_type(engine: DbEngine, data_type: &str) -> String {
    let mut s = collapse_whitespace(&data_type.trim().to_lowercase());
    // Tighten spaces around punctuation inside parameterized types: "varchar ( 255 )" -> "varchar(255)"
    let mut compact = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    for i in 0..chars.len() {
        let ch = chars[i];
        let prev = if i > 0 { Some(chars[i - 1]) } else { None };
        let next = chars.get(i + 1).copied();
        if ch == ' '
            && (matches!(next, Some('(' | ')' | ',')) || matches!(prev, Some('(' | ',')))
        {
            continue;
        }
        compact.push(ch);
    }
    s = compact;

    if engine == DbEngine::Postgres {
        let (base, suffix) = match s.find('(') {
            Some(idx) => (&s[..idx], &s[idx..]),
            None => (s.as_str(), ""),
        };

        // Handle multi-word PG types with optional trailing precision/qualifier.
        if s == "timestamp without time zone" {
            return "timestamp".to_string();
        }
        if s == "timestamp with time zone" {
            return "timestamptz".to_string();
        }
        if s == "time without time zone" {
            return "time".to_string();
        }
        if s == "character varying" {
            return "varchar".to_string();
        }
        if let Some(rest) = s.strip_prefix("character varying(") {
            return format!("varchar({rest}");
        }
        if let Some(rest) = s.strip_prefix("timestamp(") {
            if let Some(prec) = rest.strip_suffix(") without time zone") {
                return format!("timestamp({prec})");
            }
            if let Some(prec) = rest.strip_suffix(") with time zone") {
                return format!("timestamptz({prec})");
            }
        }
        if let Some(rest) = s.strip_prefix("time(") {
            if let Some(prec) = rest.strip_suffix(") without time zone") {
                return format!("time({prec})");
            }
        }

        let mapped = match base.trim() {
            "int" | "int4" => "integer",
            "int2" => "smallint",
            "int8" => "bigint",
            "bool" => "boolean",
            "float4" => "real",
            "float8" => "double precision",
            "character" => "char",
            "decimal" => "numeric",
            other => other,
        };
        return format!("{mapped}{suffix}");
    }

    s
}

pub(crate) fn validate_data_type(data_type: &str) -> Result<(), DbError> {
    let trimmed = data_type.trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidConfig(
            "Column data type must not be empty".to_string(),
        ));
    }
    if trimmed.contains('\0') {
        return Err(DbError::InvalidConfig(
            "Column data type must not contain NUL bytes".to_string(),
        ));
    }
    if trimmed.contains(';') || trimmed.contains("--") || trimmed.contains("/*") {
        return Err(DbError::InvalidConfig(format!(
            "Column data type '{trimmed}' contains disallowed SQL tokens"
        )));
    }
    Ok(())
}

pub(crate) fn validate_sql_expression(
    engine: DbEngine,
    expr: &str,
    label: &str,
) -> Result<(), DbError> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidConfig(format!("{label} must not be empty")));
    }
    if trimmed.contains('\0') {
        return Err(DbError::InvalidConfig(format!(
            "{label} must not contain NUL bytes"
        )));
    }
    let batches = split_batches(engine, trimmed);
    if batches.len() > 1 {
        return Err(DbError::InvalidConfig(format!(
            "{label} must be a single SQL expression"
        )));
    }
    Ok(())
}

pub(crate) fn effective_primary_key(spec: &TableSpec) -> Vec<String> {
    if !spec.primary_key.is_empty() {
        return spec.primary_key.clone();
    }
    spec.columns
        .iter()
        .filter(|c| c.is_primary_key)
        .map(|c| c.name.clone())
        .collect()
}

pub(crate) fn effective_unique_constraints(spec: &TableSpec) -> Vec<UniqueConstraintSpec> {
    let mut result = spec.unique_constraints.clone();
    let mut covered_single: BTreeSet<String> = result
        .iter()
        .filter(|u| u.columns.len() == 1)
        .map(|u| u.columns[0].clone())
        .collect();

    for col in &spec.columns {
        if col.is_unique && !covered_single.contains(&col.name) {
            covered_single.insert(col.name.clone());
            result.push(UniqueConstraintSpec {
                name: format!("uq_{}_{}", spec.name, col.name),
                columns: vec![col.name.clone()],
            });
        }
    }
    result
}

fn fk_equivalent(a: &ForeignKeySpec, b: &ForeignKeySpec) -> bool {
    a.name == b.name
        && a.source_columns == b.source_columns
        && a.target_schema == b.target_schema
        && a.target_table == b.target_table
        && a.target_columns == b.target_columns
        && a.on_delete == b.on_delete
        && a.on_update == b.on_update
}

fn index_equivalent(a: &IndexSpec, b: &IndexSpec) -> bool {
    a.name == b.name && a.columns == b.columns && a.is_unique == b.is_unique
}

fn check_equivalent(a: &CheckConstraintSpec, b: &CheckConstraintSpec) -> bool {
    a.name == b.name && normalize_check_expr(&a.expression) == normalize_check_expr(&b.expression)
}

fn unique_equivalent(a: &UniqueConstraintSpec, b: &UniqueConstraintSpec) -> bool {
    a.columns == b.columns
}

pub(crate) fn pg_serial_base_type(dt: &str) -> Option<&'static str> {
    match dt.trim().to_lowercase().as_str() {
        "smallserial" | "serial2" => Some("smallint"),
        "serial" | "serial4" => Some("integer"),
        "bigserial" | "serial8" => Some("bigint"),
        _ => None,
    }
}

pub(crate) fn pg_serial_canonical_type(dt: &str) -> &'static str {
    match dt.trim().to_lowercase().as_str() {
        "smallserial" | "serial2" | "smallint" | "int2" => "smallserial",
        "bigserial" | "serial8" | "bigint" | "int8" => "bigserial",
        _ => "serial",
    }
}

pub(crate) fn is_pg_serial_type(dt: &str) -> bool {
    pg_serial_base_type(dt).is_some()
}

/// Validates a `TableSpec`'s column types, defaults, and CHECK expressions.
pub(crate) fn validate_table_spec(engine: DbEngine, spec: &TableSpec) -> Result<(), DbError> {
    if spec.schema.trim().is_empty() || spec.name.trim().is_empty() {
        return Err(DbError::InvalidIdentifier(
            "Table schema and name must not be empty".to_string(),
        ));
    }
    for col in &spec.columns {
        if col.name.trim().is_empty() {
            return Err(DbError::InvalidIdentifier(
                "Column name must not be empty".to_string(),
            ));
        }
        validate_data_type(&col.data_type)?;
        if let Some(def) = &col.default_value {
            if !def.trim().is_empty() {
                validate_sql_expression(
                    engine,
                    def,
                    &format!("Default value for column '{}'", col.name),
                )?;
            }
        }
    }
    for chk in &spec.check_constraints {
        validate_sql_expression(
            engine,
            &chk.expression,
            &format!("CHECK constraint '{}'", chk.name),
        )?;
    }
    Ok(())
}

/// Computes a structured diff between an optional current database table and a target `TableSpec`.
pub fn diff_table(
    engine: DbEngine,
    current: Option<&TableDefinition>,
    target: &TableSpec,
) -> Result<Option<TableDiff>, DbError> {
    validate_table_spec(engine, target)?;

    let Some(def) = current else {
        return Ok(Some(TableDiff::Create(target.clone())));
    };

    let cur_spec = TableSpec::from_table_definition(def);

    // Map original column name -> default constraint name (MSSQL)
    let default_constraint_by_col: BTreeMap<String, Option<String>> = def
        .columns
        .iter()
        .map(|c| (c.name.clone(), c.default_constraint_name.clone()))
        .collect();

    let cur_cols_by_name: BTreeMap<String, &ColumnSpec> = cur_spec
        .columns
        .iter()
        .map(|c| (c.name.clone(), c))
        .collect();

    let rename_to = if def.name != target.name {
        Some(target.name.clone())
    } else {
        None
    };

    // Match target columns back to current columns via `original_name`, falling back to exact `name`.
    let mut matched_old_names: BTreeSet<String> = BTreeSet::new();
    let mut rename_columns: Vec<ColumnRename> = Vec::new();
    let mut add_columns: Vec<ColumnSpec> = Vec::new();
    let mut alter_columns: Vec<ColumnAlterDiff> = Vec::new();
    let mut surviving_old_order: Vec<String> = Vec::new();

    for tcol in &target.columns {
        let candidate_old = tcol
            .original_name
            .as_deref()
            .filter(|n| !n.is_empty() && cur_cols_by_name.contains_key(*n))
            .or_else(|| {
                if cur_cols_by_name.contains_key(&tcol.name)
                    && !matched_old_names.contains(&tcol.name)
                {
                    Some(tcol.name.as_str())
                } else {
                    None
                }
            });

        let Some(old_name) = candidate_old else {
            add_columns.push(tcol.clone());
            continue;
        };

        if matched_old_names.contains(old_name) {
            add_columns.push(tcol.clone());
            continue;
        }

        matched_old_names.insert(old_name.to_string());
        surviving_old_order.push(old_name.to_string());
        let old_col = cur_cols_by_name[old_name];

        if old_name != tcol.name {
            rename_columns.push(ColumnRename {
                from: old_name.to_string(),
                to: tcol.name.clone(),
            });
        }

        // Ignore default diffs on identity/serial columns (their nextval() sequence default is managed by the engine).
        let old_default_clean = normalize_comment(old_col.default_value.as_deref());
        let new_default_clean = normalize_comment(tcol.default_value.as_deref());
        let old_is_serial = engine == DbEngine::Postgres
            && (is_pg_serial_type(&old_col.data_type)
                || old_col.identity_strategy == Some(super::models::IdentityStrategy::Serial)
                || old_default_clean
                    .as_deref()
                    .is_some_and(|d| d.to_lowercase().starts_with("nextval(")));
        let new_is_serial = engine == DbEngine::Postgres
            && (tcol.identity_strategy == Some(super::models::IdentityStrategy::Serial)
                || is_pg_serial_type(&tcol.data_type));

        let norm_old_raw = normalize_data_type(engine, &old_col.data_type);
        let norm_new_raw = normalize_data_type(engine, &tcol.data_type);
        let norm_old_type = if engine == DbEngine::Postgres {
            pg_serial_base_type(&norm_old_raw)
                .map(str::to_string)
                .unwrap_or(norm_old_raw)
        } else {
            norm_old_raw
        };
        let norm_new_type = if engine == DbEngine::Postgres {
            pg_serial_base_type(&norm_new_raw)
                .map(str::to_string)
                .unwrap_or(norm_new_raw)
        } else {
            norm_new_raw
        };
        let type_changed = norm_old_type != norm_new_type;

        let effective_old_identity = old_col.is_identity || old_is_serial;
        let effective_new_identity = tcol.is_identity || new_is_serial;
        let effective_new_nullable = if effective_new_identity {
            false
        } else {
            tcol.is_nullable
        };
        let nullable_changed = old_col.is_nullable != effective_new_nullable;

        let old_identity_strategy = if old_is_serial {
            Some(super::models::IdentityStrategy::Serial)
        } else if effective_old_identity {
            old_col.identity_strategy
        } else {
            None
        };
        let new_identity_strategy = if new_is_serial {
            Some(super::models::IdentityStrategy::Serial)
        } else if effective_new_identity {
            tcol.identity_strategy.or(old_identity_strategy)
        } else {
            None
        };

        let default_changed = if effective_old_identity || effective_new_identity {
            false
        } else {
            match (old_default_clean.as_deref(), new_default_clean.as_deref()) {
                (None, None) => false,
                (Some(a), Some(b)) => normalize_default_expr(a) != normalize_default_expr(b),
                _ => true,
            }
        };

        let identity_changed = effective_old_identity != effective_new_identity
            || (engine == DbEngine::Postgres
                && effective_old_identity
                && effective_new_identity
                && old_identity_strategy != new_identity_strategy);

        let old_comment = normalize_comment(old_col.comment.as_deref());
        let new_comment = normalize_comment(tcol.comment.as_deref());
        let comment_changed = old_comment != new_comment;

        if type_changed || nullable_changed || default_changed || identity_changed || comment_changed
        {
            alter_columns.push(ColumnAlterDiff {
                name: tcol.name.clone(),
                old_type: old_col.data_type.clone(),
                new_type: tcol.data_type.clone(),
                type_changed,
                old_nullable: old_col.is_nullable,
                new_nullable: effective_new_nullable,
                nullable_changed,
                old_default: old_default_clean,
                new_default: new_default_clean,
                default_changed,
                default_constraint_name: default_constraint_by_col
                    .get(old_name)
                    .cloned()
                    .flatten(),
                old_identity: effective_old_identity,
                new_identity: effective_new_identity,
                identity_changed,
                old_identity_strategy,
                identity_strategy: new_identity_strategy,
                old_comment,
                new_comment,
                comment_changed,
            });
        }
    }

    let drop_columns: Vec<DroppedColumn> = cur_spec
        .columns
        .iter()
        .filter(|c| !matched_old_names.contains(&c.name))
        .map(|c| DroppedColumn {
            name: c.name.clone(),
            default_constraint_name: default_constraint_by_col
                .get(&c.name)
                .cloned()
                .flatten(),
            had_default: c
                .default_value
                .as_deref()
                .is_some_and(|d| !d.trim().is_empty()),
        })
        .collect();

    let original_surviving_order: Vec<String> = cur_spec
        .columns
        .iter()
        .filter(|c| matched_old_names.contains(&c.name))
        .map(|c| c.name.clone())
        .collect();
    let column_order_changed = surviving_old_order != original_surviving_order;

    // Primary key diff
    let old_pk = effective_primary_key(&cur_spec);
    let new_pk = effective_primary_key(target);
    let mut drop_primary_key = None;
    let mut add_primary_key = None;
    if old_pk != new_pk {
        if !old_pk.is_empty() {
            let pk_name = cur_spec
                .primary_key_name
                .clone()
                .unwrap_or_else(|| format!("{}_pkey", cur_spec.name));
            drop_primary_key = Some(pk_name);
        }
        if !new_pk.is_empty() {
            let pk_name = target
                .primary_key_name
                .clone()
                .or_else(|| cur_spec.primary_key_name.clone())
                .or_else(|| Some(format!("pk_{}", target.name)));
            add_primary_key = Some(PrimaryKeySpec {
                name: pk_name,
                columns: new_pk,
            });
        }
    }

    // Foreign key diff
    let mut drop_foreign_keys: Vec<String> = Vec::new();
    let mut add_foreign_keys: Vec<ForeignKeySpec> = Vec::new();
    for old_fk in &cur_spec.foreign_keys {
        if !target.foreign_keys.iter().any(|nf| fk_equivalent(old_fk, nf)) {
            drop_foreign_keys.push(old_fk.name.clone());
        }
    }
    for new_fk in &target.foreign_keys {
        if !cur_spec.foreign_keys.iter().any(|of| fk_equivalent(of, new_fk)) {
            add_foreign_keys.push(new_fk.clone());
        }
    }

    // Index diff
    let mut drop_indexes: Vec<String> = Vec::new();
    let mut add_indexes: Vec<IndexSpec> = Vec::new();
    for old_idx in &cur_spec.indexes {
        if !target.indexes.iter().any(|ni| index_equivalent(old_idx, ni)) {
            drop_indexes.push(old_idx.name.clone());
        }
    }
    for new_idx in &target.indexes {
        if !cur_spec.indexes.iter().any(|oi| index_equivalent(oi, new_idx)) {
            add_indexes.push(new_idx.clone());
        }
    }

    // CHECK constraint diff
    let mut drop_check_constraints: Vec<String> = Vec::new();
    let mut add_check_constraints: Vec<CheckConstraintSpec> = Vec::new();
    for old_chk in &cur_spec.check_constraints {
        if !target
            .check_constraints
            .iter()
            .any(|nc| check_equivalent(old_chk, nc))
        {
            drop_check_constraints.push(old_chk.name.clone());
        }
    }
    for new_chk in &target.check_constraints {
        if !cur_spec
            .check_constraints
            .iter()
            .any(|oc| check_equivalent(oc, new_chk))
        {
            add_check_constraints.push(new_chk.clone());
        }
    }

    // UNIQUE constraint diff (compare by column set so auto-generated single-column names don't churn)
    let cur_uniques = effective_unique_constraints(&cur_spec);
    let tgt_uniques = effective_unique_constraints(target);
    let mut drop_unique_constraints: Vec<String> = Vec::new();
    let mut add_unique_constraints: Vec<UniqueConstraintSpec> = Vec::new();
    for old_uq in &cur_uniques {
        if !tgt_uniques.iter().any(|nu| unique_equivalent(old_uq, nu)) {
            drop_unique_constraints.push(old_uq.name.clone());
        }
    }
    for new_uq in &tgt_uniques {
        if !cur_uniques.iter().any(|ou| unique_equivalent(ou, new_uq)) {
            add_unique_constraints.push(new_uq.clone());
        }
    }

    // Table comment diff
    let old_tbl_comment = normalize_comment(cur_spec.comment.as_deref());
    let new_tbl_comment = normalize_comment(target.comment.as_deref());
    let comment_changed = if old_tbl_comment != new_tbl_comment {
        Some(new_tbl_comment)
    } else {
        None
    };

    let alter = TableAlterDiff {
        schema: def.schema.clone(),
        name: def.name.clone(),
        rename_to,
        drop_foreign_keys,
        drop_indexes,
        drop_check_constraints,
        drop_unique_constraints,
        drop_primary_key,
        rename_columns,
        drop_columns,
        add_columns,
        alter_columns,
        add_primary_key,
        add_unique_constraints,
        add_check_constraints,
        add_indexes,
        add_foreign_keys,
        comment_changed,
        column_order_changed,
    };

    if alter.is_empty() && !alter.column_order_changed {
        Ok(None)
    } else {
        Ok(Some(TableDiff::Alter(alter)))
    }
}

/// Computes a `DiagramDiff` across multiple target tables and explicitly dropped tables.
/// Also queues dropping foreign keys on existing tables that reference any dropped table.
pub fn diff_diagram(
    engine: DbEngine,
    current_tables: &[TableDefinition],
    target_tables: &[TableSpec],
    dropped_tables: &[TableRef],
) -> Result<DiagramDiff, DbError> {
    let dropped_set: BTreeSet<(String, String)> = dropped_tables
        .iter()
        .map(|t| (t.schema.clone(), t.name.clone()))
        .collect();

    let mut cur_map: BTreeMap<(String, String), &TableDefinition> = BTreeMap::new();
    for def in current_tables {
        cur_map.insert((def.schema.clone(), def.name.clone()), def);
    }

    let mut table_diffs: Vec<TableDiff> = Vec::new();
    let mut handled_current: BTreeSet<(String, String)> = BTreeSet::new();

    for target in target_tables {
        let orig_schema = target
            .original_schema
            .as_deref()
            .unwrap_or(&target.schema);
        let orig_name = target.original_name.as_deref().unwrap_or(&target.name);
        let key = (orig_schema.to_string(), orig_name.to_string());

        if dropped_set.contains(&key) || dropped_set.contains(&(target.schema.clone(), target.name.clone())) {
            continue;
        }

        let current_opt = cur_map.get(&key).copied();
        if current_opt.is_some() {
            handled_current.insert(key);
        }

        if let Some(diff) = diff_table(engine, current_opt, target)? {
            table_diffs.push(diff);
        }
    }

    // Ensure foreign keys on untouched or altered current tables referencing dropped tables are dropped first.
    if !dropped_set.is_empty() {
        for def in current_tables {
            let key = (def.schema.clone(), def.name.clone());
            if dropped_set.contains(&key) {
                continue;
            }
            let refs_to_drop: Vec<String> = def
                .foreign_keys
                .iter()
                .filter(|fk| {
                    dropped_set.contains(&(fk.target_schema.clone(), fk.target_table.clone()))
                })
                .map(|fk| fk.name.clone())
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();

            if refs_to_drop.is_empty() {
                continue;
            }

            if let Some(TableDiff::Alter(existing_alter)) = table_diffs.iter_mut().find(|d| {
                matches!(d, TableDiff::Alter(a) if a.schema == def.schema && a.name == def.name)
            }) {
                for fk_name in refs_to_drop {
                    if !existing_alter.drop_foreign_keys.contains(&fk_name) {
                        existing_alter.drop_foreign_keys.push(fk_name);
                    }
                }
            } else if !handled_current.contains(&key) {
                table_diffs.push(TableDiff::Alter(TableAlterDiff {
                    schema: def.schema.clone(),
                    name: def.name.clone(),
                    rename_to: None,
                    drop_foreign_keys: refs_to_drop,
                    drop_indexes: Vec::new(),
                    drop_check_constraints: Vec::new(),
                    drop_unique_constraints: Vec::new(),
                    drop_primary_key: None,
                    rename_columns: Vec::new(),
                    drop_columns: Vec::new(),
                    add_columns: Vec::new(),
                    alter_columns: Vec::new(),
                    add_primary_key: None,
                    add_unique_constraints: Vec::new(),
                    add_check_constraints: Vec::new(),
                    add_indexes: Vec::new(),
                    add_foreign_keys: Vec::new(),
                    comment_changed: None,
                    column_order_changed: false,
                }));
            }
        }
    }

    for dropped in dropped_tables {
        table_diffs.push(TableDiff::Drop {
            schema: dropped.schema.clone(),
            name: dropped.name.clone(),
        });
    }

    Ok(DiagramDiff {
        tables: table_diffs,
    })
}
