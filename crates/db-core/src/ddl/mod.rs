pub mod diff;
pub mod models;
pub mod mssql;
pub mod postgres;

use crate::error::DbError;
use crate::models::{DbEngine, TableDefinition};

pub use diff::{diff_diagram, diff_table};
pub use models::{
    CheckConstraintSpec, ColumnAlterDiff, ColumnRename, ColumnSpec, DdlApplyResult,
    DdlDiffSummary, DdlPreviewResult, DdlWarning, DdlWarningSeverity, DiagramDiff, DroppedColumn,
    ForeignKeyAction, ForeignKeySpec, IdentityStrategy, IndexSpec, PrimaryKeySpec, TableAlterDiff,
    TableDiff, TableRef, TableSpec, UniqueConstraintSpec,
};

fn compute_summary(diff: &DiagramDiff) -> DdlDiffSummary {
    let mut summary = DdlDiffSummary::default();
    for table in &diff.tables {
        match table {
            TableDiff::Create(spec) => {
                summary.tables_created += 1;
                summary.columns_added += spec.columns.len();
                summary.foreign_keys_added += spec.foreign_keys.len();
                summary.indexes_added += spec.indexes.len();
                summary.constraints_added +=
                    spec.check_constraints.len() + spec.unique_constraints.len();
            }
            TableDiff::Drop { .. } => {
                summary.tables_dropped += 1;
            }
            TableDiff::Alter(alter) => {
                if !alter.is_empty() {
                    summary.tables_altered += 1;
                }
                summary.columns_added += alter.add_columns.len();
                summary.columns_altered += alter.alter_columns.len() + alter.rename_columns.len();
                summary.columns_dropped += alter.drop_columns.len();
                summary.foreign_keys_added += alter.add_foreign_keys.len();
                summary.foreign_keys_dropped += alter.drop_foreign_keys.len();
                summary.indexes_added += alter.add_indexes.len();
                summary.indexes_dropped += alter.drop_indexes.len();
                summary.constraints_added +=
                    alter.add_check_constraints.len() + alter.add_unique_constraints.len();
                summary.constraints_dropped +=
                    alter.drop_check_constraints.len() + alter.drop_unique_constraints.len();
                if alter.add_primary_key.is_some() {
                    summary.constraints_added += 1;
                }
                if alter.drop_primary_key.is_some() {
                    summary.constraints_dropped += 1;
                }
            }
        }
    }
    summary
}

/// Generates ordered, dialect-specific DDL statements and warnings from a `DiagramDiff`.
///
/// Ordering prevents circular/forward reference failures across multi-table migrations:
/// 1. Drop foreign keys on altered tables (and tables referencing dropped tables).
/// 2. Drop tables.
/// 3. Create new tables (without foreign keys, indexes, or comments yet).
/// 4. Alter existing tables (without adding new foreign keys yet).
/// 5. Add foreign keys for newly created and altered tables + indexes & comments for new tables.
pub fn generate_diagram_ddl(
    engine: DbEngine,
    diff: &DiagramDiff,
) -> Result<DdlPreviewResult, DbError> {
    let mut statements: Vec<String> = Vec::new();
    let mut warnings: Vec<DdlWarning> = Vec::new();
    let mut df_counter = 0usize;

    // Phase 1: Drop foreign keys
    for item in &diff.tables {
        if let TableDiff::Alter(alter) = item {
            for fk_name in &alter.drop_foreign_keys {
                let stmt = match engine {
                    DbEngine::Postgres => postgres::emit_pg_drop_fk(&alter.schema, &alter.name, fk_name)?,
                    DbEngine::Mssql => mssql::emit_mssql_drop_fk(&alter.schema, &alter.name, fk_name)?,
                };
                statements.push(stmt);
            }
        }
    }

    // Phase 2: Drop tables
    for item in &diff.tables {
        if let TableDiff::Drop { schema, name } = item {
            let stmt = match engine {
                DbEngine::Postgres => postgres::emit_pg_drop_table(schema, name, &mut warnings)?,
                DbEngine::Mssql => mssql::emit_mssql_drop_table(schema, name, &mut warnings)?,
            };
            statements.push(stmt);
        }
    }

    // Phase 3: Create new tables (defer FKs, indexes, comments until Phase 5)
    for item in &diff.tables {
        if let TableDiff::Create(spec) = item {
            diff::validate_table_spec(engine, spec)?;
            let create_stmts = match engine {
                DbEngine::Postgres => postgres::emit_pg_create_table(spec, true)?,
                DbEngine::Mssql => mssql::emit_mssql_create_table(spec, true, &mut warnings)?,
            };
            statements.extend(create_stmts);
        }
    }

    // Phase 4: Alter existing tables (without adding FKs yet)
    for item in &diff.tables {
        if let TableDiff::Alter(alter) = item {
            let alter_stmts = match engine {
                DbEngine::Postgres => postgres::emit_pg_alter_table_body(alter, &mut warnings)?,
                DbEngine::Mssql => {
                    mssql::emit_mssql_alter_table_body(alter, &mut warnings, &mut df_counter)?
                }
            };
            statements.extend(alter_stmts);
        }
    }

    // Phase 5: Add foreign keys (new & altered tables) + post-create indexes/comments for new tables
    for item in &diff.tables {
        match item {
            TableDiff::Create(spec) => {
                for fk in &spec.foreign_keys {
                    let stmt = match engine {
                        DbEngine::Postgres => {
                            postgres::emit_pg_add_fk(&spec.schema, &spec.name, fk)?
                        }
                        DbEngine::Mssql => {
                            mssql::emit_mssql_add_fk(&spec.schema, &spec.name, fk, &mut warnings)?
                        }
                    };
                    statements.push(stmt);
                }
                let post = match engine {
                    DbEngine::Postgres => postgres::emit_pg_create_table_post_items(spec)?,
                    DbEngine::Mssql => mssql::emit_mssql_create_table_post_items(spec)?,
                };
                statements.extend(post);
            }
            TableDiff::Alter(alter) => {
                let target_name = alter.effective_table_name();
                for fk in &alter.add_foreign_keys {
                    let stmt = match engine {
                        DbEngine::Postgres => {
                            postgres::emit_pg_add_fk(&alter.schema, target_name, fk)?
                        }
                        DbEngine::Mssql => {
                            mssql::emit_mssql_add_fk(&alter.schema, target_name, fk, &mut warnings)?
                        }
                    };
                    statements.push(stmt);
                }
            }
            TableDiff::Drop { .. } => {}
        }
    }

    let summary = compute_summary(diff);
    let has_changes = !statements.is_empty();
    let has_destructive_changes = warnings
        .iter()
        .any(|w| w.severity == DdlWarningSeverity::Destructive);
    let sql = statements.join("\n\n");

    Ok(DdlPreviewResult {
        engine,
        statements,
        sql,
        warnings,
        has_changes,
        has_destructive_changes,
        summary,
    })
}

/// Generates a complete creation script (`CREATE TABLE`, `ALTER TABLE ... FOREIGN KEY`,
/// `CREATE INDEX`, and comments) for exporting an entire diagram to SQL.
pub fn generate_full_create_ddl(
    engine: DbEngine,
    tables: &[TableSpec],
) -> Result<DdlPreviewResult, DbError> {
    let diff = DiagramDiff {
        tables: tables.iter().cloned().map(TableDiff::Create).collect(),
    };
    generate_diagram_ddl(engine, &diff)
}

/// Convenience helper for previewing a single table create/alter diff.
pub fn preview_table_diff(
    engine: DbEngine,
    current: Option<&TableDefinition>,
    target: &TableSpec,
) -> Result<DdlPreviewResult, DbError> {
    let tables = match diff_table(engine, current, target)? {
        Some(d) => vec![d],
        None => Vec::new(),
    };
    generate_diagram_ddl(engine, &DiagramDiff { tables })
}

/// Convenience helper for previewing a multi-table diagram diff.
pub fn preview_diagram_diff(
    engine: DbEngine,
    current_tables: &[TableDefinition],
    target_tables: &[TableSpec],
    dropped_tables: &[TableRef],
) -> Result<DdlPreviewResult, DbError> {
    let diff = diff_diagram(engine, current_tables, target_tables, dropped_tables)?;
    generate_diagram_ddl(engine, &diff)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ColumnInfo, ConstraintInfo, ForeignKeyInfo, IndexInfo};

    fn col_info(
        name: &str,
        data_type: &str,
        is_nullable: bool,
        default_value: Option<&str>,
        is_primary_key: bool,
        is_identity: bool,
        ordinal: i32,
    ) -> ColumnInfo {
        ColumnInfo {
            name: name.to_string(),
            data_type: data_type.to_string(),
            is_nullable,
            default_value: default_value.map(str::to_string),
            is_primary_key,
            is_identity,
            identity_generation: None,
            max_length: None,
            numeric_precision: None,
            numeric_scale: None,
            ordinal_position: ordinal,
            comment: None,
            default_constraint_name: None,
        }
    }

    fn base_users_def(schema: &str) -> TableDefinition {
        TableDefinition {
            schema: schema.to_string(),
            name: "users".to_string(),
            columns: vec![
                col_info("id", "integer", false, None, true, true, 1),
                col_info("email", "varchar(120)", false, None, false, false, 2),
                col_info("age", "integer", true, Some("18"), false, false, 3),
                col_info("legacy_code", "varchar(20)", true, Some("'N/A'"), false, false, 4),
            ],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![],
            indexes: vec![
                IndexInfo {
                    name: "users_pkey".to_string(),
                    is_unique: true,
                    is_primary: true,
                    index_type: Some("btree".to_string()),
                    columns: vec!["id".to_string()],
                },
                IndexInfo {
                    name: "uq_users_email".to_string(),
                    is_unique: true,
                    is_primary: false,
                    index_type: Some("btree".to_string()),
                    columns: vec!["email".to_string()],
                },
                IndexInfo {
                    name: "idx_users_age".to_string(),
                    is_unique: false,
                    is_primary: false,
                    index_type: Some("btree".to_string()),
                    columns: vec!["age".to_string()],
                },
            ],
            constraints: vec![
                ConstraintInfo {
                    name: "users_pkey".to_string(),
                    constraint_type: "PRIMARY KEY".to_string(),
                    definition: Some("PRIMARY KEY (id)".to_string()),
                    columns: vec!["id".to_string()],
                },
                ConstraintInfo {
                    name: "uq_users_email".to_string(),
                    constraint_type: "UNIQUE".to_string(),
                    definition: Some("UNIQUE (email)".to_string()),
                    columns: vec!["email".to_string()],
                },
                ConstraintInfo {
                    name: "chk_users_age".to_string(),
                    constraint_type: "CHECK".to_string(),
                    definition: Some("CHECK ((age >= 0))".to_string()),
                    columns: vec!["age".to_string()],
                },
            ],
            triggers: vec![],
            comment: Some("Registered students".to_string()),
        }
    }

    fn simple_col(name: &str, data_type: &str) -> ColumnSpec {
        ColumnSpec {
            name: name.to_string(),
            original_name: None,
            data_type: data_type.to_string(),
            is_nullable: true,
            default_value: None,
            is_primary_key: false,
            is_identity: false,
            identity_strategy: None,
            is_unique: false,
            comment: None,
            ordinal_position: 1,
        }
    }

    #[test]
    fn pg_create_table_with_identity_serial_fk_index_check_and_comments() {
        let mut id_col = simple_col("id", "integer");
        id_col.is_nullable = false;
        id_col.is_primary_key = true;
        id_col.is_identity = true;
        id_col.identity_strategy = Some(IdentityStrategy::Always);
        id_col.comment = Some("Student's ID".to_string());

        let mut serial_col = simple_col("seq_no", "integer");
        serial_col.is_nullable = false;
        serial_col.is_identity = true;
        serial_col.identity_strategy = Some(IdentityStrategy::Serial);

        let mut group_id = simple_col("group_id", "integer");
        group_id.is_nullable = false;

        let mut email = simple_col("email", "varchar(255)");
        email.is_nullable = false;
        email.is_unique = true;
        email.default_value = Some("''".to_string());

        let spec = TableSpec {
            schema: "public".to_string(),
            name: "students".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![id_col, serial_col, group_id, email],
            primary_key: vec!["id".to_string()],
            primary_key_name: None,
            foreign_keys: vec![ForeignKeySpec {
                name: "fk_students_group".to_string(),
                source_columns: vec!["group_id".to_string()],
                target_schema: "public".to_string(),
                target_table: "groups".to_string(),
                target_columns: vec!["id".to_string()],
                on_delete: ForeignKeyAction::Cascade,
                on_update: ForeignKeyAction::Restrict,
            }],
            indexes: vec![IndexSpec {
                name: "idx_students_group".to_string(),
                columns: vec!["group_id".to_string()],
                is_unique: false,
                index_type: Some("btree".to_string()),
            }],
            check_constraints: vec![CheckConstraintSpec {
                name: "chk_email_nonempty".to_string(),
                expression: "length(email) > 0".to_string(),
            }],
            unique_constraints: vec![],
            comment: Some("University students".to_string()),
        };

        let preview = preview_table_diff(DbEngine::Postgres, None, &spec).unwrap();
        assert!(preview.has_changes);
        assert!(!preview.has_destructive_changes);
        assert_eq!(preview.summary.tables_created, 1);
        assert!(preview.sql.contains("CREATE TABLE \"public\".\"students\""));
        assert!(preview.sql.contains("\"id\" integer GENERATED ALWAYS AS IDENTITY NOT NULL"));
        assert!(preview.sql.contains("\"seq_no\" serial NOT NULL"));
        assert!(preview.sql.contains("CONSTRAINT \"uq_students_email\" UNIQUE (\"email\")"));
        assert!(preview.sql.contains("CONSTRAINT \"chk_email_nonempty\" CHECK (length(email) > 0)"));
        assert!(preview.sql.contains("ON DELETE CASCADE ON UPDATE RESTRICT"));
        assert!(preview.sql.contains("CREATE INDEX \"idx_students_group\" ON \"public\".\"students\" (\"group_id\");"));
        assert!(preview.sql.contains("COMMENT ON TABLE \"public\".\"students\" IS 'University students';"));
        assert!(preview.sql.contains("COMMENT ON COLUMN \"public\".\"students\".\"id\" IS 'Student''s ID';"));
    }

    #[test]
    fn pg_noop_when_types_and_checks_match_aliases() {
        let mut def = base_users_def("public");
        def.columns[0].data_type = "int4".to_string();
        def.columns[1].data_type = "character varying(120)".to_string();
        def.columns[2].data_type = "int".to_string();
        def.columns[2].default_value = Some("((18))".to_string());

        let mut target = TableSpec::from_table_definition(&def);
        target.columns[0].data_type = "integer".to_string();
        target.columns[1].data_type = "varchar(120)".to_string();
        target.columns[2].data_type = "integer".to_string();
        target.columns[2].default_value = Some("18".to_string());
        target.check_constraints[0].expression = "age >= 0".to_string();

        let preview = preview_table_diff(DbEngine::Postgres, Some(&def), &target).unwrap();
        assert!(!preview.has_changes, "unexpected SQL: {}", preview.sql);
        assert!(preview.statements.is_empty());
    }

    #[test]
    fn pg_alter_table_covers_rename_type_using_nullability_default_comment_identity_and_drops() {
        let def = base_users_def("public");
        let mut target = TableSpec::from_table_definition(&def);
        target.name = "members".to_string();
        // Rename email -> mail_address & widen varchar
        target.columns[1].name = "mail_address".to_string();
        target.columns[1].data_type = "varchar(255)".to_string();
        target.columns[1].comment = Some("Primary email".to_string());
        // Change age nullability, default, drop identity on id
        target.columns[0].is_identity = false;
        target.columns[2].is_nullable = false;
        target.columns[2].default_value = Some("21".to_string());
        // Drop legacy_code
        target.columns.retain(|c| c.name != "legacy_code");
        // Add bio column
        let mut bio = simple_col("bio", "text");
        bio.is_nullable = false;
        target.columns.push(bio);
        // Drop old index & add new unique index
        target.indexes.clear();
        target.indexes.push(IndexSpec {
            name: "idx_members_mail".to_string(),
            columns: vec!["mail_address".to_string()],
            is_unique: true,
            index_type: Some("btree".to_string()),
        });
        // Update table comment
        target.comment = Some("Updated comment".to_string());

        let preview = preview_table_diff(DbEngine::Postgres, Some(&def), &target).unwrap();
        assert!(preview.has_changes);
        assert!(preview.has_destructive_changes);
        assert!(preview.sql.contains("ALTER TABLE \"public\".\"users\" RENAME TO \"members\";"));
        assert!(preview.sql.contains("DROP INDEX \"public\".\"idx_users_age\";"));
        assert!(preview.sql.contains("ALTER TABLE \"public\".\"members\" RENAME COLUMN \"email\" TO \"mail_address\";"));
        assert!(preview.sql.contains("ALTER TABLE \"public\".\"members\" DROP COLUMN \"legacy_code\";"));
        assert!(preview.sql.contains("ALTER TABLE \"public\".\"members\" ADD COLUMN \"bio\" text NOT NULL;"));
        assert!(preview.sql.contains("ALTER TABLE \"public\".\"members\" ALTER COLUMN \"mail_address\" TYPE varchar(255) USING \"mail_address\"::varchar(255);"));
        assert!(preview.sql.contains("ALTER TABLE \"public\".\"members\" ALTER COLUMN \"age\" SET NOT NULL;"));
        assert!(preview.sql.contains("ALTER TABLE \"public\".\"members\" ALTER COLUMN \"age\" SET DEFAULT 21;"));
        assert!(preview.sql.contains("ALTER TABLE \"public\".\"members\" ALTER COLUMN \"id\" DROP IDENTITY IF EXISTS;"));
        assert!(preview.sql.contains("COMMENT ON COLUMN \"public\".\"members\".\"mail_address\" IS 'Primary email';"));
        assert!(preview.sql.contains("CREATE UNIQUE INDEX \"idx_members_mail\" ON \"public\".\"members\" (\"mail_address\");"));
        assert!(preview.sql.contains("COMMENT ON TABLE \"public\".\"members\" IS 'Updated comment';"));
        assert!(preview.warnings.iter().any(|w| w.code == "DROP_COLUMN"));
        assert!(preview.warnings.iter().any(|w| w.code == "NOT_NULL_NO_DEFAULT"));
        assert!(preview.warnings.iter().any(|w| w.code == "SET_NOT_NULL"));
        assert!(preview.warnings.iter().any(|w| w.code == "TYPE_CHANGE"));
    }

    #[test]
    fn pg_excludes_unique_constraint_backing_index_from_drop() {
        let def = base_users_def("public");
        let target = TableSpec::from_table_definition(&def);
        assert_eq!(target.indexes.len(), 1);
        assert_eq!(target.indexes[0].name, "idx_users_age");

        let preview = preview_table_diff(DbEngine::Postgres, Some(&def), &target).unwrap();
        assert!(!preview.has_changes);
    }

    #[test]
    fn pg_column_reorder_emits_info_warning_only() {
        let def = base_users_def("public");
        let mut target = TableSpec::from_table_definition(&def);
        target.columns.swap(1, 2);

        let preview = preview_table_diff(DbEngine::Postgres, Some(&def), &target).unwrap();
        assert!(!preview.has_changes);
        assert!(preview
            .warnings
            .iter()
            .any(|w| w.code == "COLUMN_REORDER_IGNORED" && w.severity == DdlWarningSeverity::Info));
    }

    #[test]
    fn pg_primary_key_change_drops_and_recreates() {
        let def = base_users_def("public");
        let mut target = TableSpec::from_table_definition(&def);
        target.primary_key = vec!["id".to_string(), "email".to_string()];
        target.columns[1].is_primary_key = true;

        let preview = preview_table_diff(DbEngine::Postgres, Some(&def), &target).unwrap();
        assert!(preview.sql.contains("DROP CONSTRAINT \"users_pkey\";"));
        assert!(preview.sql.contains("ADD CONSTRAINT \"users_pkey\" PRIMARY KEY (\"id\", \"email\");"));
    }

    #[test]
    fn mssql_create_table_escapes_brackets_and_maps_restrict() {
        let mut id_col = simple_col("id", "int");
        id_col.is_nullable = false;
        id_col.is_primary_key = true;
        id_col.is_identity = true;

        let mut price = simple_col("price", "decimal(10,2)");
        price.is_nullable = false;
        price.default_value = Some("0".to_string());

        let spec = TableSpec {
            schema: "dbo".to_string(),
            name: "order]items".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![id_col, price],
            primary_key: vec!["id".to_string()],
            primary_key_name: None,
            foreign_keys: vec![ForeignKeySpec {
                name: "fk_oi_orders".to_string(),
                source_columns: vec!["id".to_string()],
                target_schema: "dbo".to_string(),
                target_table: "orders".to_string(),
                target_columns: vec!["id".to_string()],
                on_delete: ForeignKeyAction::Restrict,
                on_update: ForeignKeyAction::Cascade,
            }],
            indexes: vec![IndexSpec {
                name: "idx_price".to_string(),
                columns: vec!["price".to_string()],
                is_unique: false,
                index_type: None,
            }],
            check_constraints: vec![CheckConstraintSpec {
                name: "chk_price".to_string(),
                expression: "price >= 0".to_string(),
            }],
            unique_constraints: vec![],
            comment: Some("Line items".to_string()),
        };

        let preview = preview_table_diff(DbEngine::Mssql, None, &spec).unwrap();
        assert!(preview.sql.contains("CREATE TABLE [dbo].[order]]items]"));
        assert!(preview.sql.contains("[id] int IDENTITY(1,1) NOT NULL"));
        assert!(preview.sql.contains("CONSTRAINT [DF_order]]items_price] DEFAULT (0)"));
        assert!(preview.sql.contains("ON UPDATE CASCADE"));
        assert!(!preview.sql.contains("RESTRICT"));
        assert!(preview
            .warnings
            .iter()
            .any(|w| w.code == "RESTRICT_MAPPED_TO_NO_ACTION"));
        assert!(preview
            .sql
            .contains("CREATE INDEX [idx_price] ON [dbo].[order]]items] ([price]);"));
        assert!(preview.sql.contains("EXEC sys.sp_addextendedproperty"));
    }

    #[test]
    fn mssql_alter_table_sp_rename_and_known_default_constraint_drops() {
        let mut def = base_users_def("dbo");
        def.columns[2].default_constraint_name = Some("DF_users_age".to_string());
        def.columns[3].default_constraint_name = Some("DF_users_legacy".to_string());

        let mut target = TableSpec::from_table_definition(&def);
        target.name = "accounts".to_string();
        target.columns[1].name = "login_email".to_string();
        target.columns[2].data_type = "bigint".to_string();
        target.columns[2].is_nullable = false;
        target.columns[2].default_value = Some("20".to_string());
        target.columns[0].is_identity = false; // should warn, not emit invalid ALTER COLUMN IDENTITY
        target.columns.retain(|c| c.name != "legacy_code");
        target.indexes.clear();

        let preview = preview_table_diff(DbEngine::Mssql, Some(&def), &target).unwrap();
        let sql = &preview.sql;

        assert!(sql.contains("EXEC sp_rename N'[dbo].[users]', N'accounts', N'OBJECT';"));
        assert!(sql.contains("DROP INDEX [idx_users_age] ON [dbo].[accounts];"));
        assert!(sql.contains("EXEC sp_rename N'[dbo].[accounts].[email]', N'login_email', N'COLUMN';"));

        // Known default constraint dropped BEFORE dropping column
        let df_drop_pos = sql
            .find("ALTER TABLE [dbo].[accounts] DROP CONSTRAINT [DF_users_legacy];")
            .expect("legacy default drop missing");
        let col_drop_pos = sql
            .find("ALTER TABLE [dbo].[accounts] DROP COLUMN [legacy_code];")
            .expect("column drop missing");
        assert!(df_drop_pos < col_drop_pos);

        // Known default constraint dropped BEFORE altering column type/nullability, then re-added
        let age_df_drop = sql
            .find("ALTER TABLE [dbo].[accounts] DROP CONSTRAINT [DF_users_age];")
            .expect("age default drop missing");
        let age_alter = sql
            .find("ALTER TABLE [dbo].[accounts] ALTER COLUMN [age] bigint NOT NULL;")
            .expect("age alter missing");
        let age_df_add = sql
            .find("ALTER TABLE [dbo].[accounts] ADD CONSTRAINT [DF_accounts_age] DEFAULT (20) FOR [age];")
            .expect("age default re-add missing");
        assert!(age_df_drop < age_alter && age_alter < age_df_add);

        assert!(preview
            .warnings
            .iter()
            .any(|w| w.code == "IDENTITY_CHANGE_MSSQL"));
    }

    #[test]
    fn mssql_alter_table_dynamic_default_drop_uses_unique_variables() {
        let def = base_users_def("dbo"); // default_constraint_name is None, but default_value is Some
        let mut target = TableSpec::from_table_definition(&def);
        target.columns[2].default_value = None;
        target.columns.retain(|c| c.name != "legacy_code");

        let preview = preview_table_diff(DbEngine::Mssql, Some(&def), &target).unwrap();
        assert!(preview.sql.contains("DECLARE @df_1 sysname;"));
        assert!(preview.sql.contains("DECLARE @df_2 sysname;"));
        assert!(preview.sql.contains("FROM sys.default_constraints dc"));
        assert!(preview.sql.contains("QUOTENAME(@df_1)"));
        assert!(preview.sql.contains("QUOTENAME(@df_2)"));
    }

    #[test]
    fn mssql_noop_when_parenthesized_defaults_match() {
        let mut def = base_users_def("dbo");
        def.columns[2].default_value = Some("((18))".to_string());
        def.columns[3].default_value = Some("('N/A')".to_string());

        let mut target = TableSpec::from_table_definition(&def);
        target.columns[2].default_value = Some("18".to_string());
        target.columns[3].default_value = Some("'N/A'".to_string());

        let preview = preview_table_diff(DbEngine::Mssql, Some(&def), &target).unwrap();
        assert!(!preview.has_changes, "unexpected SQL: {}", preview.sql);
    }

    #[test]
    fn mssql_extended_property_comment_lifecycle() {
        let mut def = base_users_def("dbo");
        def.columns[1].comment = Some("Old email note".to_string());
        def.columns[2].comment = Some("To remove".to_string());

        let mut target = TableSpec::from_table_definition(&def);
        target.columns[0].comment = Some("Added comment".to_string());
        target.columns[1].comment = Some("Updated note".to_string());
        target.columns[2].comment = None;

        let preview = preview_table_diff(DbEngine::Mssql, Some(&def), &target).unwrap();
        assert!(preview.sql.contains("EXEC sys.sp_addextendedproperty"));
        assert!(preview.sql.contains("EXEC sys.sp_updateextendedproperty"));
        assert!(preview.sql.contains("EXEC sys.sp_dropextendedproperty"));
    }

    #[test]
    fn diagram_diff_orders_circular_fks_and_drops_safely() {
        // Two brand new tables referencing each other (circular FK) + dropping old table referenced by orders
        let old_parent = TableDefinition {
            schema: "public".to_string(),
            name: "old_parent".to_string(),
            columns: vec![col_info("id", "integer", false, None, true, false, 1)],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![],
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        };
        let existing_child = TableDefinition {
            schema: "public".to_string(),
            name: "existing_child".to_string(),
            columns: vec![
                col_info("id", "integer", false, None, true, false, 1),
                col_info("old_parent_id", "integer", true, None, false, false, 2),
            ],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![ForeignKeyInfo {
                name: "fk_child_old_parent".to_string(),
                source_schema: "public".to_string(),
                source_table: "existing_child".to_string(),
                source_column: "old_parent_id".to_string(),
                target_schema: "public".to_string(),
                target_table: "old_parent".to_string(),
                target_column: "id".to_string(),
                on_delete: Some("NO ACTION".to_string()),
                on_update: Some("NO ACTION".to_string()),
            }],
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        };

        let mut a_id = simple_col("id", "integer");
        a_id.is_primary_key = true;
        a_id.is_nullable = false;
        let tbl_a = TableSpec {
            schema: "public".to_string(),
            name: "dept".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![a_id, simple_col("head_id", "integer")],
            primary_key: vec!["id".to_string()],
            primary_key_name: None,
            foreign_keys: vec![ForeignKeySpec {
                name: "fk_dept_head".to_string(),
                source_columns: vec!["head_id".to_string()],
                target_schema: "public".to_string(),
                target_table: "emp".to_string(),
                target_columns: vec!["id".to_string()],
                on_delete: ForeignKeyAction::SetNull,
                on_update: ForeignKeyAction::NoAction,
            }],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };

        let mut b_id = simple_col("id", "integer");
        b_id.is_primary_key = true;
        b_id.is_nullable = false;
        let tbl_b = TableSpec {
            schema: "public".to_string(),
            name: "emp".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![b_id, simple_col("dept_id", "integer")],
            primary_key: vec!["id".to_string()],
            primary_key_name: None,
            foreign_keys: vec![ForeignKeySpec {
                name: "fk_emp_dept".to_string(),
                source_columns: vec!["dept_id".to_string()],
                target_schema: "public".to_string(),
                target_table: "dept".to_string(),
                target_columns: vec!["id".to_string()],
                on_delete: ForeignKeyAction::Cascade,
                on_update: ForeignKeyAction::NoAction,
            }],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };

        let preview = preview_diagram_diff(
            DbEngine::Postgres,
            &[old_parent, existing_child],
            &[tbl_a, tbl_b],
            &[TableRef {
                schema: "public".to_string(),
                name: "old_parent".to_string(),
            }],
        )
        .unwrap();

        let sql = &preview.sql;
        let drop_fk = sql.find("DROP CONSTRAINT \"fk_child_old_parent\"").unwrap();
        let drop_tbl = sql.find("DROP TABLE \"public\".\"old_parent\"").unwrap();
        let create_dept = sql.find("CREATE TABLE \"public\".\"dept\"").unwrap();
        let create_emp = sql.find("CREATE TABLE \"public\".\"emp\"").unwrap();
        let add_fk_1 = sql.find("ADD CONSTRAINT \"fk_dept_head\"").unwrap();
        let add_fk_2 = sql.find("ADD CONSTRAINT \"fk_emp_dept\"").unwrap();

        assert!(drop_fk < drop_tbl);
        assert!(drop_tbl < create_dept);
        assert!(create_dept < add_fk_1 && create_emp < add_fk_1);
        assert!(create_dept < add_fk_2 && create_emp < add_fk_2);
        assert!(preview.has_destructive_changes);
    }

    #[test]
    fn full_create_ddl_defers_foreign_keys_for_export() {
        let mut id = simple_col("id", "integer");
        id.is_primary_key = true;
        id.is_nullable = false;
        let orders = TableSpec {
            schema: "public".to_string(),
            name: "orders".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![id.clone(), simple_col("customer_id", "integer")],
            primary_key: vec!["id".to_string()],
            primary_key_name: None,
            foreign_keys: vec![ForeignKeySpec {
                name: "fk_orders_cust".to_string(),
                source_columns: vec!["customer_id".to_string()],
                target_schema: "public".to_string(),
                target_table: "customers".to_string(),
                target_columns: vec!["id".to_string()],
                on_delete: ForeignKeyAction::Cascade,
                on_update: ForeignKeyAction::NoAction,
            }],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };
        let customers = TableSpec {
            schema: "public".to_string(),
            name: "customers".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![id],
            primary_key: vec!["id".to_string()],
            primary_key_name: None,
            foreign_keys: vec![],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };

        let res = generate_full_create_ddl(DbEngine::Postgres, &[orders, customers]).unwrap();
        let create_cust = res.sql.find("CREATE TABLE \"public\".\"customers\"").unwrap();
        let add_fk = res.sql.find("ADD CONSTRAINT \"fk_orders_cust\"").unwrap();
        assert!(create_cust < add_fk);
    }

    #[test]
    fn rejects_invalid_identifier_type_and_multistatement_default() {
        let mut bad_type = simple_col("x", "int; DROP TABLE users;--");
        let spec_bad_type = TableSpec {
            schema: "public".to_string(),
            name: "t".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![bad_type.clone()],
            primary_key: vec![],
            primary_key_name: None,
            foreign_keys: vec![],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };
        assert!(preview_table_diff(DbEngine::Postgres, None, &spec_bad_type).is_err());

        bad_type.data_type = "integer".to_string();
        bad_type.default_value = Some("1; DROP TABLE users".to_string());
        let spec_bad_default = TableSpec {
            schema: "public".to_string(),
            name: "t".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![bad_type],
            primary_key: vec![],
            primary_key_name: None,
            foreign_keys: vec![],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };
        assert!(preview_table_diff(DbEngine::Postgres, None, &spec_bad_default).is_err());

        let spec_empty_col = TableSpec {
            schema: "public".to_string(),
            name: "t".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![simple_col("", "integer")],
            primary_key: vec![],
            primary_key_name: None,
            foreign_keys: vec![],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };
        assert!(preview_table_diff(DbEngine::Mssql, None, &spec_empty_col).is_err());
    }

    #[test]
    fn postgres_and_mssql_escape_injection_identifiers_in_ddl() {
        let pg_spec = TableSpec {
            schema: "public".to_string(),
            name: "users\"; DROP TABLE x; --".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![simple_col("a\"b", "text")],
            primary_key: vec![],
            primary_key_name: None,
            foreign_keys: vec![],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };
        let pg_res = preview_table_diff(DbEngine::Postgres, None, &pg_spec).unwrap();
        assert!(pg_res.sql.contains("\"users\"\"; DROP TABLE x; --\""));
        assert!(pg_res.sql.contains("\"a\"\"b\""));

        let ms_spec = TableSpec {
            schema: "dbo".to_string(),
            name: "users]; DROP TABLE x; --".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![simple_col("a]b", "nvarchar(50)")],
            primary_key: vec![],
            primary_key_name: None,
            foreign_keys: vec![],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };
        let ms_res = preview_table_diff(DbEngine::Mssql, None, &ms_spec).unwrap();
        assert!(ms_res.sql.contains("[users]]; DROP TABLE x; --]"));
        assert!(ms_res.sql.contains("[a]]b]"));
    }

    #[test]
    fn pg_serial_bigserial_smallserial_create_and_add_column_emit_valid_unquoted_sql() {
        let mut s_col = simple_col("s_id", "SERIAL");
        s_col.is_nullable = true; // even if caller left nullable=true, serial must emit NOT NULL
        s_col.default_value = Some("1".to_string()); // must not emit conflicting DEFAULT
        s_col.is_identity = true;
        s_col.identity_strategy = Some(IdentityStrategy::Always); // must not emit GENERATED ALWAYS alongside serial

        let mut bs_col = simple_col("bs_id", "bigserial");
        bs_col.is_nullable = true;
        bs_col.is_identity = false;

        let mut ss_col = simple_col("ss_id", "SMALLSERIAL");
        ss_col.is_nullable = false;
        ss_col.is_identity = true;
        ss_col.identity_strategy = Some(IdentityStrategy::Serial);

        let create_spec = TableSpec {
            schema: "public".to_string(),
            name: "serial_demo".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![s_col.clone(), bs_col.clone(), ss_col.clone()],
            primary_key: vec!["s_id".to_string()],
            primary_key_name: None,
            foreign_keys: vec![],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };

        let create_res = preview_table_diff(DbEngine::Postgres, None, &create_spec).unwrap();
        assert!(create_res.sql.contains("\"s_id\" serial NOT NULL"));
        assert!(create_res.sql.contains("\"bs_id\" bigserial NOT NULL"));
        assert!(create_res.sql.contains("\"ss_id\" smallserial NOT NULL"));
        assert!(!create_res.sql.contains("GENERATED"));
        assert!(!create_res.sql.contains("DEFAULT 1"));
        assert!(!create_res.sql.contains("serial NULL"));
        assert!(!create_res.sql.contains("\"serial\""));

        // ALTER TABLE ADD COLUMN with serial/bigserial/smallserial
        let existing = TableDefinition {
            schema: "public".to_string(),
            name: "qa_products".to_string(),
            columns: vec![col_info("id", "integer", false, Some("nextval('qa_products_id_seq'::regclass)"), true, true, 1)],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![],
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        };
        let mut altered = TableSpec::from_table_definition(&existing);
        altered.columns.push(s_col);
        altered.columns.push(bs_col);
        altered.columns.push(ss_col);

        let add_res = preview_table_diff(DbEngine::Postgres, Some(&existing), &altered).unwrap();
        assert!(add_res.sql.contains("ADD COLUMN \"s_id\" serial NOT NULL;"));
        assert!(add_res.sql.contains("ADD COLUMN \"bs_id\" bigserial NOT NULL;"));
        assert!(add_res.sql.contains("ADD COLUMN \"ss_id\" smallserial NOT NULL;"));
        assert!(!add_res.warnings.iter().any(|w| w.code == "NOT_NULL_NO_DEFAULT"));
    }

    #[test]
    fn pg_alter_column_to_serial_bigserial_smallserial_never_emits_invalid_type_serial() {
        let existing = TableDefinition {
            schema: "public".to_string(),
            name: "qa_products".to_string(),
            columns: vec![
                col_info("id", "integer", false, Some("nextval('qa_products_id_seq'::regclass)"), true, true, 1),
                col_info("code", "integer", true, None, false, false, 2),
                col_info("ext_id", "integer", false, None, false, false, 3),
                col_info("tiny_seq", "integer", true, Some("0"), false, false, 4),
            ],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![],
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        };

        let mut target = TableSpec::from_table_definition(&existing);
        // Round-trip existing serial column unchanged as "serial" -> must be no-op!
        target.columns[0].data_type = "serial".to_string();
        // Change plain integer -> serial
        target.columns[1].data_type = "serial".to_string();
        target.columns[1].is_identity = true;
        target.columns[1].identity_strategy = Some(IdentityStrategy::Serial);
        // Change plain integer -> bigserial
        target.columns[2].data_type = "bigserial".to_string();
        target.columns[2].is_identity = true;
        target.columns[2].identity_strategy = Some(IdentityStrategy::Serial);
        // Change plain integer with default -> smallserial
        target.columns[3].data_type = "smallserial".to_string();
        target.columns[3].is_identity = true;
        target.columns[3].identity_strategy = Some(IdentityStrategy::Serial);

        let res = preview_table_diff(DbEngine::Postgres, Some(&existing), &target).unwrap();
        let lower = res.sql.to_lowercase();
        assert!(!lower.contains("type serial"), "must not emit TYPE serial:\n{}", res.sql);
        assert!(!lower.contains("type \"serial\""), "must not emit TYPE \"serial\":\n{}", res.sql);
        assert!(!lower.contains("type bigserial"), "must not emit TYPE bigserial:\n{}", res.sql);
        assert!(!lower.contains("type smallserial"), "must not emit TYPE smallserial:\n{}", res.sql);
        assert!(!lower.contains("::serial"), "must not emit ::serial:\n{}", res.sql);
        assert!(!lower.contains("::bigserial"), "must not emit ::bigserial:\n{}", res.sql);
        assert!(!lower.contains("::smallserial"), "must not emit ::smallserial:\n{}", res.sql);

        // id column was already serial -> should not be altered at all
        assert!(!res.sql.contains("ALTER COLUMN \"id\""), "existing serial should not churn:\n{}", res.sql);

        // code: integer -> serial creates sequence, sets NOT NULL, sets default nextval, sets OWNED BY
        assert!(res.sql.contains("ALTER TABLE \"public\".\"qa_products\" ALTER COLUMN \"code\" SET NOT NULL;"));
        assert!(res.sql.contains("CREATE SEQUENCE IF NOT EXISTS \"public\".\"qa_products_code_seq\" AS integer;"));
        assert!(res.sql.contains("SET DEFAULT nextval('\"public\".\"qa_products_code_seq\"'::regclass);"));
        assert!(res.sql.contains("ALTER SEQUENCE \"public\".\"qa_products_code_seq\" OWNED BY \"public\".\"qa_products\".\"code\";"));

        // ext_id: integer -> bigserial alters type to bigint + creates bigint sequence
        assert!(res.sql.contains("ALTER COLUMN \"ext_id\" TYPE bigint USING \"ext_id\"::bigint;"));
        assert!(res.sql.contains("CREATE SEQUENCE IF NOT EXISTS \"public\".\"qa_products_ext_id_seq\" AS bigint;"));

        // tiny_seq: drops old default, alters type to smallint + creates smallint sequence
        assert!(res.sql.contains("ALTER COLUMN \"tiny_seq\" DROP DEFAULT;"));
        assert!(res.sql.contains("ALTER COLUMN \"tiny_seq\" TYPE smallint USING \"tiny_seq\"::smallint;"));
        assert!(res.sql.contains("CREATE SEQUENCE IF NOT EXISTS \"public\".\"qa_products_tiny_seq_seq\" AS smallint;"));
    }

    #[test]
    fn mssql_identity_column_always_emits_not_null() {
        let mut id_col = simple_col("id", "int");
        id_col.is_nullable = true; // invalid in SQL Server if emitted as IDENTITY(1,1) NULL
        id_col.is_identity = true;
        id_col.is_primary_key = true;

        let spec = TableSpec {
            schema: "dbo".to_string(),
            name: "items".to_string(),
            original_schema: None,
            original_name: None,
            columns: vec![id_col],
            primary_key: vec!["id".to_string()],
            primary_key_name: None,
            foreign_keys: vec![],
            indexes: vec![],
            check_constraints: vec![],
            unique_constraints: vec![],
            comment: None,
        };
        let res = preview_table_diff(DbEngine::Mssql, None, &spec).unwrap();
        assert!(res.sql.contains("[id] int IDENTITY(1,1) NOT NULL"));
        assert!(!res.sql.contains("IDENTITY(1,1) NULL"));
    }
}
