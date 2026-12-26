use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::models::{DbEngine, TableDefinition};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IdentityStrategy {
    Always,
    ByDefault,
    Serial,
    Identity,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum ForeignKeyAction {
    #[default]
    #[serde(rename = "NO ACTION")]
    NoAction,
    #[serde(rename = "CASCADE")]
    Cascade,
    #[serde(rename = "SET NULL")]
    SetNull,
    #[serde(rename = "RESTRICT")]
    Restrict,
    #[serde(rename = "SET DEFAULT")]
    SetDefault,
}

impl ForeignKeyAction {
    pub fn from_str_lossy(value: Option<&str>) -> Self {
        let Some(raw) = value else {
            return Self::NoAction;
        };
        match raw.trim().replace('_', " ").to_uppercase().as_str() {
            "CASCADE" => Self::Cascade,
            "SET NULL" => Self::SetNull,
            "RESTRICT" => Self::Restrict,
            "SET DEFAULT" => Self::SetDefault,
            _ => Self::NoAction,
        }
    }

    pub fn as_sql(self) -> &'static str {
        match self {
            Self::NoAction => "NO ACTION",
            Self::Cascade => "CASCADE",
            Self::SetNull => "SET NULL",
            Self::Restrict => "RESTRICT",
            Self::SetDefault => "SET DEFAULT",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSpec {
    pub name: String,
    #[serde(default)]
    pub original_name: Option<String>,
    pub data_type: String,
    #[serde(default)]
    pub is_nullable: bool,
    #[serde(default)]
    pub default_value: Option<String>,
    #[serde(default)]
    pub is_primary_key: bool,
    #[serde(default)]
    pub is_identity: bool,
    #[serde(default)]
    pub identity_strategy: Option<IdentityStrategy>,
    #[serde(default)]
    pub is_unique: bool,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub ordinal_position: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKeySpec {
    pub name: String,
    #[serde(default)]
    pub source_columns: Vec<String>,
    pub target_schema: String,
    pub target_table: String,
    #[serde(default)]
    pub target_columns: Vec<String>,
    #[serde(default)]
    pub on_delete: ForeignKeyAction,
    #[serde(default)]
    pub on_update: ForeignKeyAction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexSpec {
    pub name: String,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub is_unique: bool,
    #[serde(default)]
    pub index_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckConstraintSpec {
    pub name: String,
    pub expression: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UniqueConstraintSpec {
    pub name: String,
    #[serde(default)]
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableSpec {
    pub schema: String,
    pub name: String,
    #[serde(default)]
    pub original_schema: Option<String>,
    #[serde(default)]
    pub original_name: Option<String>,
    #[serde(default)]
    pub columns: Vec<ColumnSpec>,
    #[serde(default)]
    pub primary_key: Vec<String>,
    #[serde(default)]
    pub primary_key_name: Option<String>,
    #[serde(default)]
    pub foreign_keys: Vec<ForeignKeySpec>,
    #[serde(default)]
    pub indexes: Vec<IndexSpec>,
    #[serde(default)]
    pub check_constraints: Vec<CheckConstraintSpec>,
    #[serde(default)]
    pub unique_constraints: Vec<UniqueConstraintSpec>,
    #[serde(default)]
    pub comment: Option<String>,
}

impl TableSpec {
    /// Converts introspected `TableDefinition` metadata into a canonical editable `TableSpec`.
    pub fn from_table_definition(def: &TableDefinition) -> Self {
        let mut primary_key_name: Option<String> = None;
        let mut check_constraints: Vec<CheckConstraintSpec> = Vec::new();
        let mut unique_constraints: Vec<UniqueConstraintSpec> = Vec::new();
        let mut unique_constraint_names: BTreeSet<String> = BTreeSet::new();
        let mut single_col_uniques: BTreeSet<String> = BTreeSet::new();

        for con in &def.constraints {
            let ctype = con.constraint_type.trim().to_uppercase();
            if ctype == "PRIMARY KEY" {
                primary_key_name = Some(con.name.clone());
            } else if ctype == "CHECK" {
                if let Some(raw_def) = &con.definition {
                    let expr = strip_leading_check_keyword(raw_def);
                    check_constraints.push(CheckConstraintSpec {
                        name: con.name.clone(),
                        expression: expr,
                    });
                }
            } else if ctype == "UNIQUE" && !con.columns.is_empty() {
                unique_constraint_names.insert(con.name.clone());
                if con.columns.len() == 1 {
                    single_col_uniques.insert(con.columns[0].clone());
                }
                unique_constraints.push(UniqueConstraintSpec {
                    name: con.name.clone(),
                    columns: con.columns.clone(),
                });
            }
        }

        // Group multi-column foreign key entries by constraint name preserving order.
        let mut foreign_keys: Vec<ForeignKeySpec> = Vec::new();
        for fk in &def.foreign_keys {
            if let Some(existing) = foreign_keys.iter_mut().find(|item| item.name == fk.name) {
                existing.source_columns.push(fk.source_column.clone());
                existing.target_columns.push(fk.target_column.clone());
            } else {
                foreign_keys.push(ForeignKeySpec {
                    name: fk.name.clone(),
                    source_columns: vec![fk.source_column.clone()],
                    target_schema: fk.target_schema.clone(),
                    target_table: fk.target_table.clone(),
                    target_columns: vec![fk.target_column.clone()],
                    on_delete: ForeignKeyAction::from_str_lossy(fk.on_delete.as_deref()),
                    on_update: ForeignKeyAction::from_str_lossy(fk.on_update.as_deref()),
                });
            }
        }

        // Exclude PK indexes and indexes backing UNIQUE constraints so diffing never attempts
        // to DROP INDEX on a constraint-owned index in PostgreSQL or SQL Server.
        let indexes: Vec<IndexSpec> = def
            .indexes
            .iter()
            .filter(|idx| !idx.is_primary && !unique_constraint_names.contains(&idx.name))
            .map(|idx| IndexSpec {
                name: idx.name.clone(),
                columns: idx.columns.clone(),
                is_unique: idx.is_unique,
                index_type: idx.index_type.clone(),
            })
            .collect();

        let pk_set: BTreeSet<&str> = def.primary_key.iter().map(String::as_str).collect();

        let columns: Vec<ColumnSpec> = def
            .columns
            .iter()
            .map(|col| {
                let is_serial = col.data_type.to_lowercase().contains("serial")
                    || col
                        .default_value
                        .as_deref()
                        .is_some_and(|d| d.to_lowercase().starts_with("nextval("));
                let identity_strategy = if col.is_identity {
                    match col.identity_generation.as_deref() {
                        Some("always") => Some(IdentityStrategy::Always),
                        Some("byDefault") => Some(IdentityStrategy::ByDefault),
                        Some("serial") => Some(IdentityStrategy::Serial),
                        Some("identity") => Some(IdentityStrategy::Identity),
                        _ => {
                            if is_serial {
                                Some(IdentityStrategy::Serial)
                            } else {
                                Some(IdentityStrategy::ByDefault)
                            }
                        }
                    }
                } else {
                    None
                };

                ColumnSpec {
                    name: col.name.clone(),
                    original_name: Some(col.name.clone()),
                    data_type: col.data_type.clone(),
                    is_nullable: col.is_nullable,
                    default_value: col.default_value.clone(),
                    is_primary_key: col.is_primary_key || pk_set.contains(col.name.as_str()),
                    is_identity: col.is_identity,
                    identity_strategy,
                    is_unique: single_col_uniques.contains(&col.name),
                    comment: col.comment.clone(),
                    ordinal_position: col.ordinal_position,
                }
            })
            .collect();

        let primary_key = if !def.primary_key.is_empty() {
            def.primary_key.clone()
        } else {
            columns
                .iter()
                .filter(|c| c.is_primary_key)
                .map(|c| c.name.clone())
                .collect()
        };

        Self {
            schema: def.schema.clone(),
            name: def.name.clone(),
            original_schema: Some(def.schema.clone()),
            original_name: Some(def.name.clone()),
            columns,
            primary_key,
            primary_key_name,
            foreign_keys,
            indexes,
            check_constraints,
            unique_constraints,
            comment: def.comment.clone(),
        }
    }
}

pub(crate) fn strip_leading_check_keyword(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 5 && trimmed[..5].eq_ignore_ascii_case("CHECK") {
        let rest = &trimmed[5..];
        if rest.is_empty()
            || rest.starts_with(char::is_whitespace)
            || rest.starts_with('(')
        {
            return rest.trim().to_string();
        }
    }
    trimmed.to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableRef {
    pub schema: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnRename {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedColumn {
    pub name: String,
    #[serde(default)]
    pub default_constraint_name: Option<String>,
    #[serde(default)]
    pub had_default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnAlterDiff {
    pub name: String,
    pub old_type: String,
    pub new_type: String,
    pub type_changed: bool,
    pub old_nullable: bool,
    pub new_nullable: bool,
    pub nullable_changed: bool,
    #[serde(default)]
    pub old_default: Option<String>,
    #[serde(default)]
    pub new_default: Option<String>,
    pub default_changed: bool,
    #[serde(default)]
    pub default_constraint_name: Option<String>,
    pub old_identity: bool,
    pub new_identity: bool,
    pub identity_changed: bool,
    #[serde(default)]
    pub old_identity_strategy: Option<IdentityStrategy>,
    #[serde(default)]
    pub identity_strategy: Option<IdentityStrategy>,
    #[serde(default)]
    pub old_comment: Option<String>,
    #[serde(default)]
    pub new_comment: Option<String>,
    pub comment_changed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrimaryKeySpec {
    #[serde(default)]
    pub name: Option<String>,
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableAlterDiff {
    pub schema: String,
    pub name: String,
    #[serde(default)]
    pub rename_to: Option<String>,
    #[serde(default)]
    pub drop_foreign_keys: Vec<String>,
    #[serde(default)]
    pub drop_indexes: Vec<String>,
    #[serde(default)]
    pub drop_check_constraints: Vec<String>,
    #[serde(default)]
    pub drop_unique_constraints: Vec<String>,
    #[serde(default)]
    pub drop_primary_key: Option<String>,
    #[serde(default)]
    pub rename_columns: Vec<ColumnRename>,
    #[serde(default)]
    pub drop_columns: Vec<DroppedColumn>,
    #[serde(default)]
    pub add_columns: Vec<ColumnSpec>,
    #[serde(default)]
    pub alter_columns: Vec<ColumnAlterDiff>,
    #[serde(default)]
    pub add_primary_key: Option<PrimaryKeySpec>,
    #[serde(default)]
    pub add_unique_constraints: Vec<UniqueConstraintSpec>,
    #[serde(default)]
    pub add_check_constraints: Vec<CheckConstraintSpec>,
    #[serde(default)]
    pub add_indexes: Vec<IndexSpec>,
    #[serde(default)]
    pub add_foreign_keys: Vec<ForeignKeySpec>,
    #[serde(default)]
    pub comment_changed: Option<Option<String>>,
    #[serde(default)]
    pub column_order_changed: bool,
}

impl TableAlterDiff {
    /// Returns true if no executable schema-altering operation is present.
    /// `column_order_changed` is intentionally excluded because it only emits an informational warning.
    pub fn is_empty(&self) -> bool {
        self.rename_to.is_none()
            && self.drop_foreign_keys.is_empty()
            && self.drop_indexes.is_empty()
            && self.drop_check_constraints.is_empty()
            && self.drop_unique_constraints.is_empty()
            && self.drop_primary_key.is_none()
            && self.rename_columns.is_empty()
            && self.drop_columns.is_empty()
            && self.add_columns.is_empty()
            && self.alter_columns.is_empty()
            && self.add_primary_key.is_none()
            && self.add_unique_constraints.is_empty()
            && self.add_check_constraints.is_empty()
            && self.add_indexes.is_empty()
            && self.add_foreign_keys.is_empty()
            && self.comment_changed.is_none()
    }

    pub fn effective_table_name(&self) -> &str {
        self.rename_to.as_deref().unwrap_or(&self.name)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TableDiff {
    Create(TableSpec),
    Drop { schema: String, name: String },
    Alter(TableAlterDiff),
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagramDiff {
    pub tables: Vec<TableDiff>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DdlWarningSeverity {
    Info,
    Warning,
    Destructive,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlWarning {
    pub severity: DdlWarningSeverity,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub object: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlDiffSummary {
    pub tables_created: usize,
    pub tables_altered: usize,
    pub tables_dropped: usize,
    pub columns_added: usize,
    pub columns_altered: usize,
    pub columns_dropped: usize,
    pub foreign_keys_added: usize,
    pub foreign_keys_dropped: usize,
    pub indexes_added: usize,
    pub indexes_dropped: usize,
    pub constraints_added: usize,
    pub constraints_dropped: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlPreviewResult {
    pub engine: DbEngine,
    pub statements: Vec<String>,
    pub sql: String,
    pub warnings: Vec<DdlWarning>,
    pub has_changes: bool,
    pub has_destructive_changes: bool,
    pub summary: DdlDiffSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlApplyResult {
    pub applied: bool,
    pub statements_executed: usize,
    pub execution_time_ms: u64,
    pub sql: String,
    pub warnings: Vec<DdlWarning>,
    pub updated_tables: Vec<TableDefinition>,
    pub dropped_tables: Vec<TableRef>,
}
