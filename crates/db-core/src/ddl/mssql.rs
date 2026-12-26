use crate::error::DbError;
use crate::models::DbEngine;
use crate::security::{quote_identifier, quote_qualified_name};

use super::diff::{effective_primary_key, effective_unique_constraints, normalize_comment};
use super::models::{
    ColumnSpec, DdlWarning, DdlWarningSeverity, ForeignKeyAction, ForeignKeySpec, IndexSpec,
    TableAlterDiff, TableSpec,
};

fn mssql_nliteral(value: &str) -> String {
    format!("N'{}'", value.replace('\'', "''"))
}

fn mssql_fk_action(
    action: ForeignKeyAction,
    fk_name: &str,
    clause: &str,
    warnings: &mut Vec<DdlWarning>,
) -> &'static str {
    if action == ForeignKeyAction::Restrict {
        warnings.push(DdlWarning {
            severity: DdlWarningSeverity::Warning,
            code: "RESTRICT_MAPPED_TO_NO_ACTION".to_string(),
            message: format!(
                "SQL Server does not support {clause} RESTRICT on foreign key '{fk_name}'; mapped to NO ACTION."
            ),
            object: Some(fk_name.to_string()),
        });
        "NO ACTION"
    } else {
        action.as_sql()
    }
}

fn format_mssql_default_expr(expr: &str) -> String {
    let trimmed = expr.trim();
    if trimmed.starts_with('(') && trimmed.ends_with(')') {
        trimmed.to_string()
    } else {
        format!("({trimmed})")
    }
}

fn format_mssql_column_def(table_name: &str, col: &ColumnSpec) -> Result<String, DbError> {
    let q_col = quote_identifier(DbEngine::Mssql, &col.name)?;
    let mut def = format!("{q_col} {}", col.data_type.trim());

    if col.is_identity {
        def.push_str(" IDENTITY(1,1)");
    }

    if !col.is_nullable || col.is_identity {
        def.push_str(" NOT NULL");
    } else {
        def.push_str(" NULL");
    }

    if !col.is_identity {
        if let Some(default_val) = normalize_comment(col.default_value.as_deref()) {
            let df_name = quote_identifier(DbEngine::Mssql, &format!("DF_{table_name}_{}", col.name))?;
            def.push_str(&format!(
                " CONSTRAINT {df_name} DEFAULT {}",
                format_mssql_default_expr(&default_val)
            ));
        }
    }

    Ok(def)
}

fn format_mssql_check_expr(expr: &str) -> String {
    let trimmed = expr.trim();
    if trimmed.starts_with('(') && trimmed.ends_with(')') {
        format!("CHECK {trimmed}")
    } else {
        format!("CHECK ({trimmed})")
    }
}

fn format_mssql_fk_clause(
    fk: &ForeignKeySpec,
    warnings: &mut Vec<DdlWarning>,
) -> Result<String, DbError> {
    let fk_name = quote_identifier(DbEngine::Mssql, &fk.name)?;
    let src_cols = fk
        .source_columns
        .iter()
        .map(|c| quote_identifier(DbEngine::Mssql, c))
        .collect::<Result<Vec<_>, _>>()?
        .join(", ");
    let tgt_table = quote_qualified_name(DbEngine::Mssql, &[&fk.target_schema, &fk.target_table])?;
    let tgt_cols = fk
        .target_columns
        .iter()
        .map(|c| quote_identifier(DbEngine::Mssql, c))
        .collect::<Result<Vec<_>, _>>()?
        .join(", ");

    let mut clause = format!(
        "CONSTRAINT {fk_name} FOREIGN KEY ({src_cols}) REFERENCES {tgt_table} ({tgt_cols})"
    );

    let on_del = mssql_fk_action(fk.on_delete, &fk.name, "ON DELETE", warnings);
    if on_del != "NO ACTION" {
        clause.push_str(&format!(" ON DELETE {on_del}"));
    }

    let on_upd = mssql_fk_action(fk.on_update, &fk.name, "ON UPDATE", warnings);
    if on_upd != "NO ACTION" {
        clause.push_str(&format!(" ON UPDATE {on_upd}"));
    }

    Ok(clause)
}

pub(crate) fn emit_mssql_add_fk(
    schema: &str,
    table: &str,
    fk: &ForeignKeySpec,
    warnings: &mut Vec<DdlWarning>,
) -> Result<String, DbError> {
    let qualified = quote_qualified_name(DbEngine::Mssql, &[schema, table])?;
    let clause = format_mssql_fk_clause(fk, warnings)?;
    Ok(format!("ALTER TABLE {qualified} ADD {clause};"))
}

pub(crate) fn emit_mssql_drop_fk(
    schema: &str,
    table: &str,
    fk_name: &str,
) -> Result<String, DbError> {
    let qualified = quote_qualified_name(DbEngine::Mssql, &[schema, table])?;
    let q_fk = quote_identifier(DbEngine::Mssql, fk_name)?;
    Ok(format!("ALTER TABLE {qualified} DROP CONSTRAINT {q_fk};"))
}

fn emit_mssql_create_index(
    schema: &str,
    table: &str,
    idx: &IndexSpec,
) -> Result<String, DbError> {
    let q_idx = quote_identifier(DbEngine::Mssql, &idx.name)?;
    let qualified = quote_qualified_name(DbEngine::Mssql, &[schema, table])?;
    let cols = idx
        .columns
        .iter()
        .map(|c| quote_identifier(DbEngine::Mssql, c))
        .collect::<Result<Vec<_>, _>>()?
        .join(", ");
    let unique_kw = if idx.is_unique { "UNIQUE " } else { "" };
    Ok(format!(
        "CREATE {unique_kw}INDEX {q_idx} ON {qualified} ({cols});"
    ))
}

fn emit_mssql_drop_default_stmt(
    schema: &str,
    table: &str,
    column: &str,
    known_constraint_name: Option<&str>,
    df_counter: &mut usize,
) -> Result<String, DbError> {
    let qualified = quote_qualified_name(DbEngine::Mssql, &[schema, table])?;
    if let Some(df_name) = known_constraint_name {
        let q_df = quote_identifier(DbEngine::Mssql, df_name)?;
        return Ok(format!("ALTER TABLE {qualified} DROP CONSTRAINT {q_df};"));
    }

    *df_counter += 1;
    let var = format!("@df_{}", *df_counter);
    let dyn_prefix = format!("ALTER TABLE {qualified} DROP CONSTRAINT ").replace('\'', "''");
    Ok(format!(
        "DECLARE {var} sysname;\n\
         SELECT {var} = dc.name\n\
         FROM sys.default_constraints dc\n\
         INNER JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id\n\
         INNER JOIN sys.tables t ON t.object_id = dc.parent_object_id\n\
         INNER JOIN sys.schemas s ON s.schema_id = t.schema_id\n\
         WHERE s.name = {} AND t.name = {} AND c.name = {};\n\
         IF {var} IS NOT NULL EXEC(N'{dyn_prefix}' + QUOTENAME({var}) + N';');",
        mssql_nliteral(schema),
        mssql_nliteral(table),
        mssql_nliteral(column),
    ))
}

fn emit_mssql_extended_property(
    proc_name: &str,
    schema: &str,
    table: &str,
    column: Option<&str>,
    value: Option<&str>,
) -> String {
    let mut args = vec!["@name = N'MS_Description'".to_string()];
    if let Some(val) = value {
        args.push(format!("@value = {}", mssql_nliteral(val)));
    }
    args.push("@level0type = N'SCHEMA'".to_string());
    args.push(format!("@level0name = {}", mssql_nliteral(schema)));
    args.push("@level1type = N'TABLE'".to_string());
    args.push(format!("@level1name = {}", mssql_nliteral(table)));
    if let Some(col) = column {
        args.push("@level2type = N'COLUMN'".to_string());
        args.push(format!("@level2name = {}", mssql_nliteral(col)));
    }
    format!("EXEC sys.{proc_name} {};", args.join(", "))
}

pub(crate) fn emit_mssql_create_table(
    spec: &TableSpec,
    defer_foreign_keys: bool,
    warnings: &mut Vec<DdlWarning>,
) -> Result<Vec<String>, DbError> {
    let qualified = quote_qualified_name(DbEngine::Mssql, &[&spec.schema, &spec.name])?;
    let mut lines: Vec<String> = Vec::new();

    for col in &spec.columns {
        lines.push(format!("    {}", format_mssql_column_def(&spec.name, col)?));
    }

    let pk_cols = effective_primary_key(spec);
    if !pk_cols.is_empty() {
        let pk_name = spec
            .primary_key_name
            .clone()
            .unwrap_or_else(|| format!("PK_{}", spec.name));
        let q_pk = quote_identifier(DbEngine::Mssql, &pk_name)?;
        let cols_sql = pk_cols
            .iter()
            .map(|c| quote_identifier(DbEngine::Mssql, c))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");
        lines.push(format!("    CONSTRAINT {q_pk} PRIMARY KEY ({cols_sql})"));
    }

    for uq in effective_unique_constraints(spec) {
        let q_uq = quote_identifier(DbEngine::Mssql, &uq.name)?;
        let cols_sql = uq
            .columns
            .iter()
            .map(|c| quote_identifier(DbEngine::Mssql, c))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");
        lines.push(format!("    CONSTRAINT {q_uq} UNIQUE ({cols_sql})"));
    }

    for chk in &spec.check_constraints {
        let q_chk = quote_identifier(DbEngine::Mssql, &chk.name)?;
        lines.push(format!(
            "    CONSTRAINT {q_chk} {}",
            format_mssql_check_expr(&chk.expression)
        ));
    }

    if !defer_foreign_keys {
        for fk in &spec.foreign_keys {
            lines.push(format!("    {}", format_mssql_fk_clause(fk, warnings)?));
        }
    }

    let mut stmts = vec![format!(
        "CREATE TABLE {qualified} (\n{}\n);",
        lines.join(",\n")
    )];

    if !defer_foreign_keys {
        stmts.extend(emit_mssql_create_table_post_items(spec)?);
    }

    Ok(stmts)
}

pub(crate) fn emit_mssql_create_table_post_items(spec: &TableSpec) -> Result<Vec<String>, DbError> {
    let mut stmts = Vec::new();

    for idx in &spec.indexes {
        if !idx.columns.is_empty() {
            stmts.push(emit_mssql_create_index(&spec.schema, &spec.name, idx)?);
        }
    }

    if let Some(comment) = normalize_comment(spec.comment.as_deref()) {
        stmts.push(emit_mssql_extended_property(
            "sp_addextendedproperty",
            &spec.schema,
            &spec.name,
            None,
            Some(&comment),
        ));
    }

    for col in &spec.columns {
        if let Some(comment) = normalize_comment(col.comment.as_deref()) {
            stmts.push(emit_mssql_extended_property(
                "sp_addextendedproperty",
                &spec.schema,
                &spec.name,
                Some(&col.name),
                Some(&comment),
            ));
        }
    }

    Ok(stmts)
}

pub(crate) fn emit_mssql_drop_table(
    schema: &str,
    name: &str,
    warnings: &mut Vec<DdlWarning>,
) -> Result<String, DbError> {
    let qualified = quote_qualified_name(DbEngine::Mssql, &[schema, name])?;
    warnings.push(DdlWarning {
        severity: DdlWarningSeverity::Destructive,
        code: "DROP_TABLE".to_string(),
        message: format!(
            "Table {schema}.{name} and all its rows will be permanently dropped."
        ),
        object: Some(format!("{schema}.{name}")),
    });
    Ok(format!("DROP TABLE {qualified};"))
}

pub(crate) fn emit_mssql_alter_table_body(
    diff: &TableAlterDiff,
    warnings: &mut Vec<DdlWarning>,
    df_counter: &mut usize,
) -> Result<Vec<String>, DbError> {
    let mut stmts: Vec<String> = Vec::new();
    let old_qualified = quote_qualified_name(DbEngine::Mssql, &[&diff.schema, &diff.name])?;
    let target_name = diff.effective_table_name();
    let qualified = quote_qualified_name(DbEngine::Mssql, &[&diff.schema, target_name])?;

    // 1. Table rename first (`EXEC sp_rename N'[schema].[old]', N'new', N'OBJECT';`)
    if let Some(new_name) = &diff.rename_to {
        stmts.push(format!(
            "EXEC sp_rename {}, {}, N'OBJECT';",
            mssql_nliteral(&old_qualified),
            mssql_nliteral(new_name)
        ));
    }

    // 2. Drop indexes, checks, uniques, PK (FK drops are emitted in Phase 1)
    for idx_name in &diff.drop_indexes {
        let q_idx = quote_identifier(DbEngine::Mssql, idx_name)?;
        stmts.push(format!("DROP INDEX {q_idx} ON {qualified};"));
    }
    for chk_name in &diff.drop_check_constraints {
        let q_chk = quote_identifier(DbEngine::Mssql, chk_name)?;
        stmts.push(format!("ALTER TABLE {qualified} DROP CONSTRAINT {q_chk};"));
    }
    for uq_name in &diff.drop_unique_constraints {
        let q_uq = quote_identifier(DbEngine::Mssql, uq_name)?;
        stmts.push(format!("ALTER TABLE {qualified} DROP CONSTRAINT {q_uq};"));
    }
    if let Some(pk_name) = &diff.drop_primary_key {
        let q_pk = quote_identifier(DbEngine::Mssql, pk_name)?;
        stmts.push(format!("ALTER TABLE {qualified} DROP CONSTRAINT {q_pk};"));
    }

    // 3. Rename columns
    for ren in &diff.rename_columns {
        let old_col_path = quote_qualified_name(
            DbEngine::Mssql,
            &[&diff.schema, target_name, &ren.from],
        )?;
        stmts.push(format!(
            "EXEC sp_rename {}, {}, N'COLUMN';",
            mssql_nliteral(&old_col_path),
            mssql_nliteral(&ren.to)
        ));
    }

    // 4. Drop columns (always drop default constraint first in SQL Server!)
    for col in &diff.drop_columns {
        if col.default_constraint_name.is_some() || col.had_default {
            stmts.push(emit_mssql_drop_default_stmt(
                &diff.schema,
                target_name,
                &col.name,
                col.default_constraint_name.as_deref(),
                df_counter,
            )?);
        }
        let q_col = quote_identifier(DbEngine::Mssql, &col.name)?;
        stmts.push(format!("ALTER TABLE {qualified} DROP COLUMN {q_col};"));
        warnings.push(DdlWarning {
            severity: DdlWarningSeverity::Destructive,
            code: "DROP_COLUMN".to_string(),
            message: format!(
                "Dropping column '{target_name}.{}' will permanently delete all data in that column.",
                col.name
            ),
            object: Some(format!("{}.{}.{}", diff.schema, target_name, col.name)),
        });
    }

    // 5. Add columns
    for col in &diff.add_columns {
        let col_def = format_mssql_column_def(target_name, col)?;
        stmts.push(format!("ALTER TABLE {qualified} ADD {col_def};"));
        if !col.is_nullable
            && !col.is_identity
            && normalize_comment(col.default_value.as_deref()).is_none()
        {
            warnings.push(DdlWarning {
                severity: DdlWarningSeverity::Warning,
                code: "NOT_NULL_NO_DEFAULT".to_string(),
                message: format!(
                    "Adding NOT NULL column '{target_name}.{}' without a DEFAULT value will fail if the table already contains rows.",
                    col.name
                ),
                object: Some(format!("{}.{}.{}", diff.schema, target_name, col.name)),
            });
        }
        if let Some(comment) = normalize_comment(col.comment.as_deref()) {
            stmts.push(emit_mssql_extended_property(
                "sp_addextendedproperty",
                &diff.schema,
                target_name,
                Some(&col.name),
                Some(&comment),
            ));
        }
    }

    // 6. Alter columns
    for col in &diff.alter_columns {
        let q_col = quote_identifier(DbEngine::Mssql, &col.name)?;
        let need_drop_default = (col.default_changed && col.old_default.is_some())
            || (col.type_changed && (col.default_constraint_name.is_some() || col.old_default.is_some()));

        if need_drop_default {
            stmts.push(emit_mssql_drop_default_stmt(
                &diff.schema,
                target_name,
                &col.name,
                col.default_constraint_name.as_deref(),
                df_counter,
            )?);
        }

        if col.type_changed || col.nullable_changed {
            let null_kw = if col.new_nullable && !col.new_identity {
                "NULL"
            } else {
                "NOT NULL"
            };
            stmts.push(format!(
                "ALTER TABLE {qualified} ALTER COLUMN {q_col} {} {null_kw};",
                col.new_type.trim()
            ));
            if col.type_changed {
                warnings.push(DdlWarning {
                    severity: DdlWarningSeverity::Warning,
                    code: "TYPE_CHANGE".to_string(),
                    message: format!(
                        "Changing column '{target_name}.{}' type from '{}' to '{}' may fail or truncate existing data.",
                        col.name, col.old_type, col.new_type
                    ),
                    object: Some(format!("{}.{}.{}", diff.schema, target_name, col.name)),
                });
            }
            if col.nullable_changed && !col.new_nullable {
                warnings.push(DdlWarning {
                    severity: DdlWarningSeverity::Warning,
                    code: "SET_NOT_NULL".to_string(),
                    message: format!(
                        "Setting NOT NULL on '{target_name}.{}' will fail if any existing row contains NULL.",
                        col.name
                    ),
                    object: Some(format!("{}.{}.{}", diff.schema, target_name, col.name)),
                });
            }
        }

        if !col.new_identity {
            let default_to_set = if col.default_changed {
                col.new_default.as_deref()
            } else if col.type_changed {
                col.old_default.as_deref()
            } else {
                None
            };
            if let Some(def_expr) = default_to_set {
                let df_name = quote_identifier(
                    DbEngine::Mssql,
                    &format!("DF_{target_name}_{}", col.name),
                )?;
                stmts.push(format!(
                    "ALTER TABLE {qualified} ADD CONSTRAINT {df_name} DEFAULT {} FOR {q_col};",
                    format_mssql_default_expr(def_expr)
                ));
            }
        }

        if col.identity_changed {
            warnings.push(DdlWarning {
                severity: DdlWarningSeverity::Warning,
                code: "IDENTITY_CHANGE_MSSQL".to_string(),
                message: format!(
                    "SQL Server cannot toggle IDENTITY on existing column '{target_name}.{}' via ALTER COLUMN. Recreate the column or table to change IDENTITY.",
                    col.name
                ),
                object: Some(format!("{}.{}.{}", diff.schema, target_name, col.name)),
            });
        }

        if col.comment_changed {
            match (col.old_comment.as_deref(), col.new_comment.as_deref()) {
                (None, Some(new_c)) => stmts.push(emit_mssql_extended_property(
                    "sp_addextendedproperty",
                    &diff.schema,
                    target_name,
                    Some(&col.name),
                    Some(new_c),
                )),
                (Some(_), Some(new_c)) => stmts.push(emit_mssql_extended_property(
                    "sp_updateextendedproperty",
                    &diff.schema,
                    target_name,
                    Some(&col.name),
                    Some(new_c),
                )),
                (Some(_), None) => stmts.push(emit_mssql_extended_property(
                    "sp_dropextendedproperty",
                    &diff.schema,
                    target_name,
                    Some(&col.name),
                    None,
                )),
                (None, None) => {}
            }
        }
    }

    // 7. Add PK, UNIQUE, CHECK, Indexes (FK adds are emitted in Phase 5)
    if let Some(pk) = &diff.add_primary_key {
        let pk_name = pk
            .name
            .clone()
            .unwrap_or_else(|| format!("PK_{target_name}"));
        let q_pk = quote_identifier(DbEngine::Mssql, &pk_name)?;
        let cols_sql = pk
            .columns
            .iter()
            .map(|c| quote_identifier(DbEngine::Mssql, c))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");
        stmts.push(format!(
            "ALTER TABLE {qualified} ADD CONSTRAINT {q_pk} PRIMARY KEY ({cols_sql});"
        ));
    }

    for uq in &diff.add_unique_constraints {
        let q_uq = quote_identifier(DbEngine::Mssql, &uq.name)?;
        let cols_sql = uq
            .columns
            .iter()
            .map(|c| quote_identifier(DbEngine::Mssql, c))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");
        stmts.push(format!(
            "ALTER TABLE {qualified} ADD CONSTRAINT {q_uq} UNIQUE ({cols_sql});"
        ));
    }

    for chk in &diff.add_check_constraints {
        let q_chk = quote_identifier(DbEngine::Mssql, &chk.name)?;
        stmts.push(format!(
            "ALTER TABLE {qualified} ADD CONSTRAINT {q_chk} {};",
            format_mssql_check_expr(&chk.expression)
        ));
    }

    for idx in &diff.add_indexes {
        if !idx.columns.is_empty() {
            stmts.push(emit_mssql_create_index(&diff.schema, target_name, idx)?);
        }
    }

    // 8. Table comment
    if let Some(comment_opt) = &diff.comment_changed {
        match comment_opt.as_deref() {
            Some(new_c) => {
                // Note: using sp_updateextendedproperty if an old comment exists isn't tracked on diff;
                // emit safe upsert check so it succeeds whether or not MS_Description already existed.
                stmts.push(format!(
                    "IF EXISTS (SELECT 1 FROM sys.extended_properties ep JOIN sys.objects o ON o.object_id = ep.major_id JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE s.name = {} AND o.name = {} AND ep.minor_id = 0 AND ep.class = 1 AND ep.name = N'MS_Description')\n    {}\nELSE\n    {}",
                    mssql_nliteral(&diff.schema),
                    mssql_nliteral(target_name),
                    emit_mssql_extended_property("sp_updateextendedproperty", &diff.schema, target_name, None, Some(new_c)),
                    emit_mssql_extended_property("sp_addextendedproperty", &diff.schema, target_name, None, Some(new_c)),
                ));
            }
            None => stmts.push(emit_mssql_extended_property(
                "sp_dropextendedproperty",
                &diff.schema,
                target_name,
                None,
                None,
            )),
        }
    }

    if diff.column_order_changed {
        warnings.push(DdlWarning {
            severity: DdlWarningSeverity::Info,
            code: "COLUMN_REORDER_IGNORED".to_string(),
            message: format!(
                "SQL Server does not support reordering existing columns on table '{}.{}' without recreating it.",
                diff.schema, target_name
            ),
            object: Some(format!("{}.{target_name}", diff.schema)),
        });
    }

    Ok(stmts)
}
