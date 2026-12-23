pub mod admin;
pub mod connections;
pub mod ddl;
pub mod grid;
pub mod metadata;
pub mod presets;
pub mod session;
pub mod transfer;
pub mod ws;

use axum::extract::{DefaultBodyLimit, State};
use axum::middleware;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::Serialize;

use crate::auth::desktop_token_middleware;
use crate::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    status: &'static str,
    version: &'static str,
    mode: &'static str,
}

async fn health(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
        mode: state.config.mode.as_str(),
    })
}

pub fn api_router(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .route("/presets", get(presets::list_presets))
        .route("/presets/servers", post(presets::create_preset_server))
        .route(
            "/presets/servers/{id}",
            put(presets::update_preset_server).delete(presets::delete_preset_server),
        )
        .route("/presets/import", post(presets::import_preset_servers))
        .route("/session", get(session::get_session))
        .route("/session/logout", post(session::logout_session))
        .route("/query/cancel", post(connections::cancel_query_global))
        .route("/connections/test", post(connections::test_connection))
        .route(
            "/connections",
            get(connections::list_connections).post(connections::create_connection),
        )
        .route("/connections/{id}", delete(connections::delete_connection))
        .route("/connections/{id}/query", post(connections::execute_query))
        .route("/connections/{id}/cancel", post(connections::cancel_query))
        .route("/connections/{id}/explain", post(connections::explain_query))
        // Metadata introspection (lazy levels) & capabilities
        .route(
            "/connections/{id}/capabilities",
            get(metadata::get_capabilities),
        )
        .route(
            "/connections/{id}/databases",
            get(metadata::list_databases),
        )
        .route("/connections/{id}/schemas", get(metadata::list_schemas))
        .route(
            "/connections/{id}/schemas/{schema}/tables",
            get(metadata::list_tables),
        )
        .route(
            "/connections/{id}/schemas/{schema}/tables/{table}",
            get(metadata::get_table_details),
        )
        .route(
            "/connections/{id}/schemas/{schema}/views",
            get(metadata::list_views),
        )
        .route(
            "/connections/{id}/schemas/{schema}/routines",
            get(metadata::list_routines),
        )
        .route(
            "/connections/{id}/scripts/generate",
            post(metadata::generate_script),
        )
        // Editable Data Grid
        .route(
            "/connections/{id}/schemas/{schema}/tables/{table}/rows/query",
            post(grid::query_table_rows),
        )
        .route(
            "/connections/{id}/schemas/{schema}/tables/{table}/rows/preview",
            post(grid::preview_table_mutations),
        )
        .route(
            "/connections/{id}/schemas/{schema}/tables/{table}/rows/apply",
            post(grid::apply_table_mutations),
        )
        // Stage 3: DDL Diff Engine & ERD
        .route("/ddl/preview", post(ddl::preview_ddl))
        .route("/ddl/apply", post(ddl::apply_ddl))
        .route(
            "/connections/{id}/ddl/preview",
            post(ddl::preview_ddl_for_connection),
        )
        .route(
            "/connections/{id}/ddl/apply",
            post(ddl::apply_ddl_for_connection),
        )
        .route(
            "/connections/{id}/schemas/{schema}/erd",
            get(ddl::get_schema_erd),
        )
        // Stage 4: Streaming Export, Import Wizard & .sql Script Runner
        .route("/connections/{id}/export", post(transfer::export_data))
        .route(
            "/connections/{id}/import/preview",
            post(transfer::import_preview).layer(DefaultBodyLimit::max(100 * 1024 * 1024)),
        )
        .route(
            "/connections/{id}/import/repreview",
            post(transfer::import_repreview),
        )
        .route(
            "/connections/{id}/import/execute",
            post(transfer::import_execute),
        )
        .route(
            "/connections/{id}/scripts/execute",
            post(transfer::execute_sql_script).layer(DefaultBodyLimit::max(100 * 1024 * 1024)),
        )
        // Stage 4: Administration (Databases, Roles, Permissions, Activity Monitor)
        .route(
            "/connections/{id}/admin/databases/preview",
            post(admin::preview_create_database),
        )
        .route(
            "/connections/{id}/admin/databases",
            post(admin::create_database),
        )
        .route(
            "/connections/{id}/admin/databases/drop/preview",
            post(admin::preview_drop_database),
        )
        .route(
            "/connections/{id}/admin/databases/drop",
            post(admin::drop_database),
        )
        .route("/connections/{id}/admin/roles", get(admin::list_roles).post(admin::create_role))
        .route(
            "/connections/{id}/admin/roles/preview",
            post(admin::preview_create_role),
        )
        .route(
            "/connections/{id}/admin/roles/drop/preview",
            post(admin::preview_drop_role),
        )
        .route(
            "/connections/{id}/admin/roles/drop",
            post(admin::drop_role),
        )
        .route(
            "/connections/{id}/admin/roles/bulk-create",
            post(admin::bulk_create_roles),
        )
        .route(
            "/connections/{id}/admin/roles/reset-password",
            post(admin::reset_passwords),
        )
        .route(
            "/connections/{id}/change-password",
            post(admin::change_own_password),
        )
        .route(
            "/admin/credentials/export-xlsx",
            post(admin::export_credentials_xlsx),
        )
        .route(
            "/connections/{id}/admin/student-setup/preview",
            post(admin::preview_student_setup),
        )
        .route(
            "/connections/{id}/admin/student-setup/apply",
            post(admin::apply_student_setup),
        )
        .route(
            "/connections/{id}/admin/permissions",
            get(admin::list_permissions).post(admin::apply_permission),
        )
        .route(
            "/connections/{id}/admin/permissions/preview",
            post(admin::preview_permission),
        )
        .route("/connections/{id}/admin/activity", get(admin::list_activity))
        .route(
            "/connections/{id}/admin/activity/{pid}/cancel",
            post(admin::cancel_backend),
        )
        .route(
            "/connections/{id}/admin/activity/{pid}/terminate",
            post(admin::terminate_backend),
        )
        .route("/ws", get(ws::ws_handler))
        .route_layer(middleware::from_fn_with_state(
            state,
            desktop_token_middleware,
        ))
}
