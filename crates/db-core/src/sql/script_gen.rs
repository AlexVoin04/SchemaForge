use crate::error::DbError;
use crate::models::{DbEngine, RoutineInfo, ScriptKind, TableDefinition, ViewInfo};
use crate::security::{quote_identifier, quote_qualified_name};

/// Generates a safely escaped template SQL script for a table.
pub fn generate_table_script(
    engine: DbEngine,
    def: &TableDefinition,
    kind: ScriptKind,
) -> Result<String, DbError> {
    let qualified = quote_qualified_name(engine, &[&def.schema, &def.name])?;

    match kind {
        ScriptKind::Select => {
            let cols = if def.columns.is_empty() {
                "*".to_string()
            } else {
                def.columns
                    .iter()
                    .map(|c| quote_identifier(engine, &c.name))
                    .collect::<Result<Vec<_>, _>>()?
                    .join(",\n    ")
            };
            Ok(match engine {
                DbEngine::Postgres => {
                    format!("SELECT\n    {cols}\nFROM {qualified}\nLIMIT 1000;")
                }
                DbEngine::Mssql => {
                    format!("SELECT TOP (1000)\n    {cols}\nFROM {qualified};")
                }
            })
        }
        ScriptKind::Insert => {
            let insert_cols: Vec<_> = def
                .columns
                .iter()
                .filter(|c| !c.is_identity)
                .collect();
            let target_cols = if insert_cols.is_empty() {
                def.columns.iter().collect::<Vec<_>>()
            } else {
                insert_cols
            };

            let col_names = target_cols
                .iter()
                .map(|c| quote_identifier(engine, &c.name))
                .collect::<Result<Vec<_>, _>>()?
                .join(",\n    ");

            let placeholders = target_cols
                .iter()
                .map(|c| {
                    if let Some(default_val) = &c.default_value {
                        format!("DEFAULT /* {}: {} (default: {}) */", c.name, c.data_type, default_val)
                    } else if c.is_nullable {
                        format!("NULL /* {}: {} */", c.name, c.data_type)
                    } else {
                        format!("{} /* {}: {} */", sample_value_for_type(&c.data_type), c.name, c.data_type)
                    }
                })
                .collect::<Vec<_>>()
                .join(",\n    ");

            Ok(format!(
                "INSERT INTO {qualified} (\n    {col_names}\n)\nVALUES (\n    {placeholders}\n);"
            ))
        }
        ScriptKind::Update => {
            let non_pk_cols: Vec<_> = def
                .columns
                .iter()
                .filter(|c| !c.is_primary_key && !c.is_identity)
                .collect();
            let set_cols = if non_pk_cols.is_empty() {
                def.columns.iter().collect::<Vec<_>>()
            } else {
                non_pk_cols
            };

            let set_clause = set_cols
                .iter()
                .map(|c| {
                    let q = quote_identifier(engine, &c.name)?;
                    Ok(format!(
                        "{q} = {} /* {} */",
                        sample_value_for_type(&c.data_type),
                        c.data_type
                    ))
                })
                .collect::<Result<Vec<_>, DbError>>()?
                .join(",\n    ");

            let where_clause = build_where_template(engine, def)?;
            Ok(format!(
                "UPDATE {qualified}\nSET\n    {set_clause}\nWHERE {where_clause};"
            ))
        }
        ScriptKind::Delete => {
            let where_clause = build_where_template(engine, def)?;
            Ok(format!("DELETE FROM {qualified}\nWHERE {where_clause};"))
        }
        ScriptKind::Truncate => Ok(format!("TRUNCATE TABLE {qualified};")),
        ScriptKind::Drop => Ok(format!("DROP TABLE {qualified};")),
        ScriptKind::Create => generate_create_table_ddl(engine, def),
    }
}

fn build_where_template(engine: DbEngine, def: &TableDefinition) -> Result<String, DbError> {
    let key_cols: Vec<&str> = if !def.primary_key.is_empty() {
        def.primary_key.iter().map(String::as_str).collect()
    } else if let Some(first) = def.columns.first() {
        vec![first.name.as_str()]
    } else {
        return Ok("1 = 0 /* specify condition */".to_string());
    };

    let parts = key_cols
        .iter()
        .map(|col_name| {
            let q = quote_identifier(engine, col_name)?;
            let dtype = def
                .columns
                .iter()
                .find(|c| c.name == *col_name)
                .map(|c| c.data_type.as_str())
                .unwrap_or("value");
            Ok(format!("{q} = {} /* {} */", sample_value_for_type(dtype), dtype))
        })
        .collect::<Result<Vec<_>, DbError>>()?;

    Ok(parts.join("\n  AND "))
}

fn generate_create_table_ddl(engine: DbEngine, def: &TableDefinition) -> Result<String, DbError> {
    let qualified = quote_qualified_name(engine, &[&def.schema, &def.name])?;
    let mut lines: Vec<String> = Vec::new();

    for col in &def.columns {
        let q = quote_identifier(engine, &col.name)?;
        let mut line = format!("    {q} {}", col.data_type);
        if col.is_identity {
            match engine {
                DbEngine::Postgres => {
                    if !col.data_type.to_lowercase().contains("serial") {
                        line.push_str(" GENERATED BY DEFAULT AS IDENTITY");
                    }
                }
                DbEngine::Mssql => line.push_str(" IDENTITY(1,1)"),
            }
        }
        if !col.is_nullable {
            line.push_str(" NOT NULL");
        } else {
            line.push_str(" NULL");
        }
        if let Some(default_val) = &col.default_value {
            if !col.is_identity {
                line.push_str(&format!(" DEFAULT {default_val}"));
            }
        }
        lines.push(line);
    }

    if !def.primary_key.is_empty() {
        let pk_cols = def
            .primary_key
            .iter()
            .map(|c| quote_identifier(engine, c))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");
        lines.push(format!("    PRIMARY KEY ({pk_cols})"));
    }

    for fk in &def.foreign_keys {
        let fk_name = quote_identifier(engine, &fk.name)?;
        let src_col = quote_identifier(engine, &fk.source_column)?;
        let tgt_table = quote_qualified_name(engine, &[&fk.target_schema, &fk.target_table])?;
        let tgt_col = quote_identifier(engine, &fk.target_column)?;
        let mut fk_line = format!(
            "    CONSTRAINT {fk_name} FOREIGN KEY ({src_col}) REFERENCES {tgt_table} ({tgt_col})"
        );
        if let Some(on_del) = &fk.on_delete {
            if !on_del.eq_ignore_ascii_case("NO ACTION") {
                fk_line.push_str(&format!(" ON DELETE {on_del}"));
            }
        }
        if let Some(on_upd) = &fk.on_update {
            if !on_upd.eq_ignore_ascii_case("NO ACTION") {
                fk_line.push_str(&format!(" ON UPDATE {on_upd}"));
            }
        }
        lines.push(fk_line);
    }

    for con in &def.constraints {
        if con.constraint_type.eq_ignore_ascii_case("CHECK") {
            if let Some(def_sql) = &con.definition {
                let cname = quote_identifier(engine, &con.name)?;
                lines.push(format!("    CONSTRAINT {cname} CHECK {def_sql}"));
            }
        } else if con.constraint_type.eq_ignore_ascii_case("UNIQUE") && !con.columns.is_empty() {
            let cname = quote_identifier(engine, &con.name)?;
            let cols = con
                .columns
                .iter()
                .map(|c| quote_identifier(engine, c))
                .collect::<Result<Vec<_>, _>>()?
                .join(", ");
            lines.push(format!("    CONSTRAINT {cname} UNIQUE ({cols})"));
        }
    }

    let mut ddl = format!("CREATE TABLE {qualified} (\n{}\n);", lines.join(",\n"));

    for idx in &def.indexes {
        if idx.is_primary {
            continue;
        }
        let idx_name = quote_identifier(engine, &idx.name)?;
        let idx_cols = idx
            .columns
            .iter()
            .map(|c| quote_identifier(engine, c))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");
        let unique_kw = if idx.is_unique { "UNIQUE " } else { "" };
        ddl.push_str(&format!(
            "\n\nCREATE {unique_kw}INDEX {idx_name} ON {qualified} ({idx_cols});"
        ));
    }

    Ok(ddl)
}

/// Generates a SQL script for a database view.
pub fn generate_view_script(
    engine: DbEngine,
    view: &ViewInfo,
    kind: ScriptKind,
) -> Result<String, DbError> {
    let qualified = quote_qualified_name(engine, &[&view.schema, &view.name])?;
    match kind {
        ScriptKind::Select => Ok(match engine {
            DbEngine::Postgres => format!("SELECT *\nFROM {qualified}\nLIMIT 1000;"),
            DbEngine::Mssql => format!("SELECT TOP (1000) *\nFROM {qualified};"),
        }),
        ScriptKind::Drop => Ok(format!("DROP VIEW {qualified};")),
        ScriptKind::Create => {
            if let Some(def) = &view.definition {
                let trimmed = def.trim();
                if trimmed.to_uppercase().starts_with("CREATE ") {
                    Ok(trimmed.to_string())
                } else {
                    match engine {
                        DbEngine::Postgres => {
                            Ok(format!("CREATE OR REPLACE VIEW {qualified} AS\n{trimmed}"))
                        }
                        DbEngine::Mssql => Ok(format!("CREATE VIEW {qualified} AS\n{trimmed}")),
                    }
                }
            } else {
                Ok(format!("-- View definition is unavailable for {qualified}"))
            }
        }
        _ => Err(DbError::Unsupported(format!(
            "Script kind {:?} is not supported for views",
            kind
        ))),
    }
}

/// Generates a SQL script for a stored procedure or function.
pub fn generate_routine_script(
    engine: DbEngine,
    routine: &RoutineInfo,
    kind: ScriptKind,
) -> Result<String, DbError> {
    let qualified = quote_qualified_name(engine, &[&routine.schema, &routine.name])?;
    let is_proc = routine.routine_type.eq_ignore_ascii_case("PROCEDURE");

    match kind {
        ScriptKind::Create => {
            if let Some(def) = &routine.definition {
                Ok(def.trim().to_string())
            } else {
                Ok(format!(
                    "-- Routine definition is unavailable for {qualified}"
                ))
            }
        }
        ScriptKind::Select => {
            let args = routine.arguments.as_deref().unwrap_or("");
            if is_proc {
                Ok(match engine {
                    DbEngine::Postgres => format!("CALL {qualified}({args});"),
                    DbEngine::Mssql => format!("EXEC {qualified} /* {args} */;"),
                })
            } else {
                Ok(format!("SELECT {qualified}({args});"))
            }
        }
        ScriptKind::Drop => {
            let kw = if is_proc { "PROCEDURE" } else { "FUNCTION" };
            Ok(format!("DROP {kw} {qualified};"))
        }
        _ => Err(DbError::Unsupported(format!(
            "Script kind {:?} is not supported for routines",
            kind
        ))),
    }
}

fn sample_value_for_type(data_type: &str) -> &'static str {
    let lower = data_type.to_lowercase();
    if lower.contains("int")
        || lower.contains("serial")
        || lower.contains("numeric")
        || lower.contains("decimal")
        || lower.contains("float")
        || lower.contains("double")
        || lower.contains("real")
        || lower.contains("money")
    {
        "0"
    } else if lower.contains("bool") || lower == "bit" {
        "false"
    } else if lower.contains("json") {
        "'{}'"
    } else if lower.contains("date") && !lower.contains("time") {
        "'2026-01-01'"
    } else if lower.contains("time") {
        "'2026-01-01 00:00:00'"
    } else {
        "''"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ColumnInfo, IndexInfo};

    fn sample_table() -> TableDefinition {
        TableDefinition {
            schema: "public".to_string(),
            name: "students".to_string(),
            columns: vec![
                ColumnInfo {
                    name: "id".to_string(),
                    data_type: "integer".to_string(),
                    is_nullable: false,
                    default_value: None,
                    is_primary_key: true,
                    is_identity: true,
                    identity_generation: Some("always".to_string()),
                    max_length: None,
                    numeric_precision: Some(32),
                    numeric_scale: Some(0),
                    ordinal_position: 1,
                    comment: None,
                    default_constraint_name: None,
                },
                ColumnInfo {
                    name: "full_name".to_string(),
                    data_type: "varchar(120)".to_string(),
                    is_nullable: false,
                    default_value: None,
                    is_primary_key: false,
                    is_identity: false,
                    identity_generation: None,
                    max_length: Some(120),
                    numeric_precision: None,
                    numeric_scale: None,
                    ordinal_position: 2,
                    comment: None,
                    default_constraint_name: None,
                },
            ],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![],
            indexes: vec![IndexInfo {
                name: "idx_students_name".to_string(),
                is_unique: false,
                is_primary: false,
                index_type: Some("btree".to_string()),
                columns: vec!["full_name".to_string()],
            }],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        }
    }

    #[test]
    fn generates_pg_and_mssql_table_scripts() {
        let def = sample_table();

        let pg_sel = generate_table_script(DbEngine::Postgres, &def, ScriptKind::Select).unwrap();
        assert!(pg_sel.contains("FROM \"public\".\"students\""));
        assert!(pg_sel.contains("LIMIT 1000"));

        let ms_sel = generate_table_script(DbEngine::Mssql, &def, ScriptKind::Select).unwrap();
        assert!(ms_sel.contains("SELECT TOP (1000)"));
        assert!(ms_sel.contains("FROM [public].[students]"));

        let pg_ins = generate_table_script(DbEngine::Postgres, &def, ScriptKind::Insert).unwrap();
        assert!(pg_ins.contains("INSERT INTO \"public\".\"students\""));
        assert!(!pg_ins.contains("\"id\"")); // identity skipped

        let pg_ddl = generate_table_script(DbEngine::Postgres, &def, ScriptKind::Create).unwrap();
        assert!(pg_ddl.contains("CREATE TABLE \"public\".\"students\""));
        assert!(pg_ddl.contains("PRIMARY KEY (\"id\")"));
        assert!(pg_ddl.contains("CREATE INDEX \"idx_students_name\""));
    }
}
