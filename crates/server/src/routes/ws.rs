use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::Response;
use serde::{Deserialize, Serialize};

use crate::auth::extract_session_token;
use crate::AppState;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ClientWsMessage {
    Ping,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ServerWsMessage {
    Ready {
        stage: u8,
        session_active: bool,
    },
    Pong,
    Unsupported {
        message: &'static str,
    },
}

/// WebSocket endpoint scaffold reserved for Stage 2-4 streaming SQL execution,
/// progress notifications, and export/import streaming events.
pub async fn ws_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let session_token = extract_session_token(&headers);
    ws.on_upgrade(move |socket| handle_socket(socket, state, session_token))
}

async fn handle_socket(
    mut socket: WebSocket,
    state: AppState,
    session_token: Option<String>,
) {
    let snapshot = state.sessions.get_snapshot(session_token.as_deref()).await;
    if let Ok(ready) = serde_json::to_string(&ServerWsMessage::Ready {
        stage: 1,
        session_active: snapshot.active,
    }) {
        if socket.send(Message::Text(ready.into())).await.is_err() {
            return;
        }
    }

    while let Some(Ok(msg)) = socket.recv().await {
        match msg {
            Message::Text(text) => {
                let reply = match serde_json::from_str::<ClientWsMessage>(&text) {
                    Ok(ClientWsMessage::Ping) => ServerWsMessage::Pong,
                    Err(_) => ServerWsMessage::Unsupported {
                        message: "Streaming query messages will be enabled in Stage 2",
                    },
                };
                if let Ok(payload) = serde_json::to_string(&reply) {
                    if socket.send(Message::Text(payload.into())).await.is_err() {
                        break;
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
}
