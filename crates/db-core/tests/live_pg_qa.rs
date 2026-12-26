use std::collections::BTreeMap;

use schemaforge_db_core::{
    preview_table_diff, CellValue, ColumnSpec, ConnectionConfig, DatabaseDriver, DbEngine,
    FilterOperator, FilterSpec, IdentityStrategy, MssqlAuthMode, PostgresDriver, RowDelete,
    RowInsert, RowUpdate, SecretString, SslMode, TableDataRequest, TableMutationRequest,
    TableSpec,
};

fn col_spec(name: &str, data_type: &str) -> ColumnSpec {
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

#[tokio::test]
#[ignore = "requires local postgres-dev on 127.0.0.1:5432"]
async fn live_pg_qa_products_crud_filters_and_serial_ddl() {
    let host = std::env::var("SF_PG_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port: u16 = std::env::var("SF_PG_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(5432);
    let database = std::env::var("SF_PG_DB").unwrap_or_else(|_| "college_db".to_string());
    let username = std::env::var("SF_PG_USER").unwrap_or_else(|_| "student".to_string());
    let password = std::env::var("SF_PG_PASS").unwrap_or_else(|_| "student_pass".to_string());

    let cfg = ConnectionConfig {
        engine: DbEngine::Postgres,
        host,
        port,
        database,
        username,
        password: Some(SecretString::new(password)),
        ssl_mode: SslMode::Disable,
        trust_server_certificate: false,
        mssql_auth: MssqlAuthMode::SqlLogin,
        connect_timeout_secs: 5,
        application_name: "SchemaForge-LiveQA".to_string(),
    };

    let driver = PostgresDriver::new(cfg).expect("driver init");
    let tbl = "qa_products_e2e";

    // Clean slate
    driver
        .execute_ddl_transaction(
            None,
            &[format!("DROP TABLE IF EXISTS \"public\".\"{tbl}\" CASCADE;")],
        )
        .await
        .expect("cleanup before test");

    // 1. CREATE TABLE with SERIAL PK + all problematic types
    let mut id_col = col_spec("id", "SERIAL");
    id_col.is_primary_key = true;
    id_col.is_nullable = false;
    id_col.is_identity = true;
    id_col.identity_strategy = Some(IdentityStrategy::Serial);

    let mut name_col = col_spec("name", "varchar(120)");
    name_col.is_nullable = false;

    let mut price_col = col_spec("price", "numeric(10,2)");
    price_col.is_nullable = false;

    let mut created_at_col = col_spec("created_at", "timestamp");
    created_at_col.is_nullable = false;
    created_at_col.default_value = Some("now()".to_string());

    let tstz_col = col_spec("timestamptz_test", "timestamptz");
    let date_col = col_spec("birth_date", "date");
    let time_col = col_spec("alarm_time", "time");
    let uuid_col = col_spec("ext_uuid", "uuid");
    let json_col = col_spec("meta_json", "json");
    let jsonb_col = col_spec("meta_jsonb", "jsonb");
    let bytea_col = col_spec("raw_bytes", "bytea");

    let mut bool_col = col_spec("boolean_test", "boolean");
    bool_col.is_nullable = false;
    bool_col.default_value = Some("true".to_string());

    let create_spec = TableSpec {
        schema: "public".to_string(),
        name: tbl.to_string(),
        original_schema: None,
        original_name: None,
        columns: vec![
            id_col,
            name_col,
            price_col,
            created_at_col,
            tstz_col,
            date_col,
            time_col,
            uuid_col,
            json_col,
            jsonb_col,
            bytea_col,
            bool_col,
        ],
        primary_key: vec!["id".to_string()],
        primary_key_name: None,
        foreign_keys: vec![],
        indexes: vec![],
        check_constraints: vec![],
        unique_constraints: vec![],
        comment: None,
    };

    let create_ddl = preview_table_diff(DbEngine::Postgres, None, &create_spec).unwrap();
    driver
        .execute_ddl_transaction(None, &create_ddl.statements)
        .await
        .expect("CREATE TABLE with SERIAL + all types");

    // 2. Introspect & verify serial metadata + no-op round-trip
    let def = driver
        .get_table_details(None, "public", tbl)
        .await
        .expect("introspect table");
    assert_eq!(def.columns[0].identity_generation.as_deref(), Some("serial"));
    let roundtrip = TableSpec::from_table_definition(&def);
    let noop = preview_table_diff(DbEngine::Postgres, Some(&def), &roundtrip).unwrap();
    assert!(!noop.has_changes, "roundtrip should be no-op, got: {}", noop.sql);

    // 3. INSERT two rows (omitting SERIAL id & DEFAULT created_at)
    let mut row1 = BTreeMap::new();
    row1.insert("name".to_string(), CellValue::Text("Mouse".to_string()));
    row1.insert("price".to_string(), CellValue::Decimal("199.90".to_string()));
    row1.insert("created_at".to_string(), CellValue::Text("".to_string())); // should be skipped for DEFAULT now()
    row1.insert(
        "timestamptz_test".to_string(),
        CellValue::Timestamp("2026-12-25T10:00:00+00:00".to_string()),
    );
    row1.insert("birth_date".to_string(), CellValue::Date("2026-12-25".to_string()));
    row1.insert("alarm_time".to_string(), CellValue::Time("10:15:30".to_string()));
    row1.insert(
        "ext_uuid".to_string(),
        CellValue::Uuid("550e8400-e29b-41d4-a716-446655440000".to_string()),
    );
    row1.insert("meta_json".to_string(), CellValue::Json(serde_json::json!({"tag": "a"})));
    row1.insert("meta_jsonb".to_string(), CellValue::Json(serde_json::json!({"score": 10})));
    row1.insert("raw_bytes".to_string(), CellValue::Bytes("\\xdeadbeef".to_string()));
    row1.insert("boolean_test".to_string(), CellValue::Bool(true));

    let mut row2 = BTreeMap::new();
    row2.insert("name".to_string(), CellValue::Text("Keyboard".to_string()));
    row2.insert("price".to_string(), CellValue::Text("499.95".to_string()));
    row2.insert(
        "timestamptz_test".to_string(),
        CellValue::Text("2026-12-26T06:33:20.530105+00:00".to_string()),
    );
    row2.insert("raw_bytes".to_string(), CellValue::Bytes("0x010203".to_string()));
    row2.insert("boolean_test".to_string(), CellValue::Bool(false));

    let ins_res = driver
        .apply_table_mutations(&TableMutationRequest {
            database: None,
            schema: "public".to_string(),
            table: tbl.to_string(),
            inserts: vec![RowInsert { values: row1 }, RowInsert { values: row2 }],
            updates: vec![],
            deletes: vec![],
        })
        .await
        .expect("INSERT all types");
    assert_eq!(ins_res.inserted, 2);

    // 4. UPDATE numeric, timestamp, bytea, AND manual update of SERIAL column id (1 -> 101)
    let mut upd_pk = BTreeMap::new();
    upd_pk.insert("id".to_string(), CellValue::Int(1));
    let mut upd_changes = BTreeMap::new();
    upd_changes.insert("id".to_string(), CellValue::Int(101));
    upd_changes.insert("price".to_string(), CellValue::Text("250.50".to_string()));
    upd_changes.insert(
        "created_at".to_string(),
        CellValue::Text("2026-12-26T12:34:56.789".to_string()),
    );
    upd_changes.insert("raw_bytes".to_string(), CellValue::Bytes("0xcafebabe".to_string()));

    let upd_res = driver
        .apply_table_mutations(&TableMutationRequest {
            database: None,
            schema: "public".to_string(),
            table: tbl.to_string(),
            inserts: vec![],
            updates: vec![RowUpdate {
                primary_key: upd_pk,
                changes: upd_changes,
            }],
            deletes: vec![],
        })
        .await
        .expect("UPDATE numeric, timestamp, bytea, and serial id");
    assert_eq!(upd_res.updated, 1);

    // 5a. Filter price > 350 -> returns only Keyboard (499.95)
    let f_price = driver
        .fetch_table_data(&TableDataRequest {
            database: None,
            schema: "public".to_string(),
            table: tbl.to_string(),
            page: 1,
            page_size: 50,
            sort: vec![],
            filters: vec![FilterSpec {
                column: "price".to_string(),
                operator: FilterOperator::Gt,
                value: Some("350".to_string()),
            }],
        })
        .await
        .expect("filter price > 350");
    assert_eq!(f_price.total_rows, 1);
    assert_eq!(f_price.rows[0][1], CellValue::Text("Keyboard".to_string()));

    // 5b. Filter timestamptz_test = 2026-12-26T06:33:20.530105+00:00
    let f_ts_eq = driver
        .fetch_table_data(&TableDataRequest {
            database: None,
            schema: "public".to_string(),
            table: tbl.to_string(),
            page: 1,
            page_size: 50,
            sort: vec![],
            filters: vec![FilterSpec {
                column: "timestamptz_test".to_string(),
                operator: FilterOperator::Eq,
                value: Some("2026-12-26T06:33:20.530105+00:00".to_string()),
            }],
        })
        .await
        .expect("filter timestamptz = ISO");
    assert_eq!(f_ts_eq.total_rows, 1);
    assert_eq!(f_ts_eq.rows[0][1], CellValue::Text("Keyboard".to_string()));

    // 5c. Filter timestamptz_test CONTAINS 2026-12-26T06:33:20.530105+00:00 (exact UI display string)
    let f_ts_contains = driver
        .fetch_table_data(&TableDataRequest {
            database: None,
            schema: "public".to_string(),
            table: tbl.to_string(),
            page: 1,
            page_size: 50,
            sort: vec![],
            filters: vec![FilterSpec {
                column: "timestamptz_test".to_string(),
                operator: FilterOperator::Contains,
                value: Some("2026-12-26T06:33:20.530105+00:00".to_string()),
            }],
        })
        .await
        .expect("filter timestamptz CONTAINS ISO");
    assert_eq!(f_ts_contains.total_rows, 1);
    assert_eq!(f_ts_contains.rows[0][1], CellValue::Text("Keyboard".to_string()));

    // 5d. Incompatible filter boolean_test > 2 MUST return an error (never all rows!)
    let bad_bool_err = driver
        .fetch_table_data(&TableDataRequest {
            database: None,
            schema: "public".to_string(),
            table: tbl.to_string(),
            page: 1,
            page_size: 50,
            sort: vec![],
            filters: vec![FilterSpec {
                column: "boolean_test".to_string(),
                operator: FilterOperator::Gt,
                value: Some("2".to_string()),
            }],
        })
        .await
        .expect_err("boolean_test > 2 must error");
    assert!(
        bad_bool_err.to_string().contains("boolean_test"),
        "unexpected error: {bad_bool_err}"
    );

    // 6. ALTER TABLE ADD COLUMN with SERIAL, BIGSERIAL, SMALLSERIAL + plain int column
    let cur_def = driver.get_table_details(None, "public", tbl).await.unwrap();
    let mut spec_add = TableSpec::from_table_definition(&cur_def);
    spec_add.columns.push(col_spec("s_col", "SERIAL"));
    spec_add.columns.push(col_spec("bs_col", "BIGSERIAL"));
    spec_add.columns.push(col_spec("ss_col", "SMALLSERIAL"));
    let mut code_col = col_spec("code", "integer");
    code_col.is_nullable = false;
    code_col.default_value = Some("1".to_string());
    spec_add.columns.push(code_col);

    let add_ddl = preview_table_diff(DbEngine::Postgres, Some(&cur_def), &spec_add).unwrap();
    driver
        .execute_ddl_transaction(None, &add_ddl.statements)
        .await
        .expect("ALTER TABLE ADD COLUMN SERIAL/BIGSERIAL/SMALLSERIAL");

    // 7. ALTER TABLE ALTER COLUMN existing integer -> BIGSERIAL
    let cur_def2 = driver.get_table_details(None, "public", tbl).await.unwrap();
    let mut spec_alter = TableSpec::from_table_definition(&cur_def2);
    let code_target = spec_alter
        .columns
        .iter_mut()
        .find(|c| c.name == "code")
        .unwrap();
    code_target.data_type = "bigserial".to_string();
    code_target.is_identity = true;
    code_target.identity_strategy = Some(IdentityStrategy::Serial);
    code_target.default_value = None;

    let alter_ddl = preview_table_diff(DbEngine::Postgres, Some(&cur_def2), &spec_alter).unwrap();
    driver
        .execute_ddl_transaction(None, &alter_ddl.statements)
        .await
        .expect("ALTER COLUMN integer -> bigserial");

    // 8. DELETE by PK
    let mut del_pk = BTreeMap::new();
    del_pk.insert("id".to_string(), CellValue::Int(101));
    let del_res = driver
        .apply_table_mutations(&TableMutationRequest {
            database: None,
            schema: "public".to_string(),
            table: tbl.to_string(),
            inserts: vec![],
            updates: vec![],
            deletes: vec![RowDelete { primary_key: del_pk }],
        })
        .await
        .expect("DELETE by updated serial PK");
    assert_eq!(del_res.deleted, 1);

    // Cleanup
    driver
        .execute_ddl_transaction(
            None,
            &[format!("DROP TABLE IF EXISTS \"public\".\"{tbl}\" CASCADE;")],
        )
        .await
        .expect("cleanup after test");
}
