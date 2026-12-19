# Архитектура SchemaForge

## 1. Обзор

**SchemaForge** — кросс-СУБД GUI-клиент (Database IDE) для учебного заведения, заменяющий SSMS и pgAdmin 4. Поддерживает **PostgreSQL** и **Microsoft SQL Server** на чистом Rust (без ODBC и `libpq`) и поставляется в двух режимах из единой кодовой базы:

1. **Desktop (Windows, без прав администратора):** оболочка Tauri v2 (системный WebView2), запускающая локальный `axum` на `127.0.0.1:0` со случайным портом и одноразовым 256-битным токеном. Доступна сборка в portable `.exe` (`schemaforge.exe`) и per-user NSIS-установщик (`installMode: "currentUser"` в `%LOCALAPPDATA%` без UAC).
2. **Web / Docker:** единый легковесный Linux-контейнер (`debian:bookworm-slim`), в котором `schemaforge-server` раздаёт собранный фронтенд через `rust-embed` и обслуживает изолированные браузерные сессии студентов.

---

## 2. Структура Cargo Workspace и модулей

```text
SchemaForge/
├── Cargo.toml                  # Корневой workspace (resolver = "2")
├── ARCHITECTURE.md
├── PROGRESS.md
├── Dockerfile                  # Multi-stage сборка (node -> rust -> debian-slim)
├── docker-compose.yml          # Основной сервис + профиль dev (PG + MSSQL)
├── presets.example.json        # Пример конфигурации пресетов серверов
├── crates/
│   ├── db-core/                # schemaforge-db-core (библиотека ядра)
│   │   └── src/
│   │       ├── lib.rs          # Публичный API, ensure_crypto_provider(), create_driver()
│   │       ├── error.rs        # Унифицированный enum DbError
│   │       ├── models.rs       # SecretString, ConnectionConfig, CellValue, QueryResult, задел под метаданные
│   │       ├── driver.rs       # Трейт DatabaseDriver
│   │       ├── security/
│   │       │   ├── mod.rs
│   │       │   ├── identifier.rs     # Экранирование идентификаторов PG ("...") и MSSQL ([...])
│   │       │   └── host_allowlist.rs # SSRF-валидатор ALLOWED_DB_HOSTS (+ DNS-проверка)
│   │       └── drivers/
│   │           ├── mod.rs
│   │           ├── postgres.rs # tokio-postgres + tokio-postgres-rustls + deadpool-postgres + CancelToken
│   │           └── mssql.rs    # tiberius-ng 0.13 + tokio-util compat + bb8 0.9 (+ winauth на Windows)
│   ├── server/                 # schemaforge-server (библиотека + standalone/Docker бинарник)
│   │   └── src/
│   │       ├── lib.rs          # build_router(), start_server(), ServerHandle
│   │       ├── main.rs         # Точка входа для Docker / локального веб-режима
│   │       ├── config.rs       # ServerMode, ServerConfig, PresetsConfig, load_presets()
│   │       ├── error.rs        # ApiError -> JSON-ответы и HTTP-статусы
│   │       ├── session.rs      # SessionManager (TTL, очистка, закрытие пулов, constant_time_eq)
│   │       ├── auth.rs         # Middleware X-SchemaForge-Token (Desktop), cookie/Bearer extractor
│   │       ├── static_files.rs # rust-embed для ../../frontend/dist + SPA fallback
│   │       └── routes/
│   │           ├── mod.rs      # GET /api/health, сборка /api роутера
│   │           ├── presets.rs  # GET /api/presets
│   │           ├── session.rs  # GET /api/session, POST /api/session/logout
│   │           ├── connections.rs # CRUD подключений, test, query, cancel
│   │           └── ws.rs       # GET /api/ws (каркас WebSocket для Этапов 2–4)
│   └── desktop/                # schemaforge-desktop (Tauri v2, бинарник schemaforge.exe)
│       ├── Cargo.toml
│       ├── build.rs
│       ├── tauri.conf.json     # Windows NSIS currentUser + portable
│       ├── capabilities/default.json
│       ├── icons/              # 32x32, 128x128, 128x128@2x PNG + icon.ico
│       └── src/main.rs         # Старт локального axum, передача адреса/токена через IPC
└── frontend/                   # Vite + React 18 + TypeScript + Tailwind CSS + Zustand
    └── src/
        ├── types/api.ts        # DTO-типы, зеркалирующие Rust serde-структуры
        ├── i18n/               # ru.json (по умолчанию), en.json, useI18n()
        ├── api/client.ts       # Адаптер Desktop (IPC + Header + Bearer) / Web (Cookie)
        ├── store/useAppStore.ts# Zustand-состояние, тема, язык, режим «Не сохранять»
        └── components/
            ├── ConnectionScreen.tsx # Пресеты / ручной ввод, тест связи, флаг приватности
            └── WorkspaceShell.tsx   # Шапка, заглушки панелей Этапов 2–4, базовый запуск SQL
```

### Принцип расширяемости драйверов
Любая новая СУБД (например, MySQL / MariaDB / SQLite) добавляется как:
1. Вариант в `DbEngine` и реализация `quote_identifier`.
2. Модуль в `crates/db-core/src/drivers/<engine>.rs`, реализующий `DatabaseDriver`.
3. Ветка в фабрике `create_driver`.

HTTP-слой (`crates/server`) и фронтенд работают только с абстракцией `Arc<dyn DatabaseDriver>` и унифицированными DTO (`CellValue`, `QueryResult`, `ServerInfo`).

---

## 3. REST и WebSocket API

### Этап 1 (реализовано)

| Метод | Путь | Авторизация | Описание |
| --- | --- | --- | --- |
| `GET` | `/api/health` | нет | Проверка жизнеспособности сервера, режим работы (`web` / `desktop`). |
| `GET` | `/api/presets` | Desktop token (в Desktop) | Возвращает `lockCustomHosts`, список пресетов серверов (без паролей) и флаг `allowlistActive`. |
| `GET` | `/api/session` | Desktop token + session (опционально) | Метаданные текущей изолированной сессии (`active`, `connectionCount`, `ttlSeconds`). |
| `POST` | `/api/session/logout` | Desktop token | Мгновенно закрывает все пулы подключений текущей сессии, удаляет её и сбрасывает cookie `sf_session`. |
| `POST` | `/api/connections/test` | Desktop token | Проверяет `lockCustomHosts`, `ALLOWED_DB_HOSTS` (включая DNS), открывает временное соединение, выполняет `test_connection()` и сразу закрывает его. |
| `POST` | `/api/connections` | Desktop token | Создаёт постоянное подключение (пул) в изолированной сессии. В Web-режиме выставляет `HttpOnly; SameSite=Lax` cookie `sf_session`. В Desktop-режиме дополнительно возвращает `sessionToken` для заголовка `Authorization: Bearer`. |
| `GET` | `/api/connections` | Desktop token + session | Список активных подключений **только текущей сессии** (без паролей). |
| `DELETE` | `/api/connections/{id}` | Desktop token + session | Закрывает пул и удаляет подключение, если оно принадлежит текущей сессии. |
| `POST` | `/api/connections/{id}/query` | Desktop token + session | Выполняет SQL-запрос с ограничением `maxRows`, опциональным `timeoutMs` и поддержкой `queryId` для отмены. |
| `POST` | `/api/connections/{id}/cancel` | Desktop token + session | Отменяет активный запрос по `queryId` (`CancelToken` для PG, `CancellationToken` + сброс TDS-потока для MSSQL). |
| `GET` | `/api/ws` | Desktop token + session (опц.) | Аутентифицированный WebSocket-каркас (ping/pong, сообщения статуса) под потоковые операции Этапов 2–4. |

### Этапы 2–4 (зарезервированные контракты)

#### Этап 2 — Обозреватель объектов и потоковый SQL-редактор
- `GET /api/connections/{id}/databases` — список баз данных на сервере.
- `GET /api/connections/{id}/schemas` — список схем текущей БД.
- `GET /api/connections/{id}/schemas/{schema}/tables` — таблицы и представления с базовыми метаданными.
- `GET /api/connections/{id}/schemas/{schema}/tables/{table}` — колонки, PK/FK, индексы, ограничения.
- `GET /api/connections/{id}/schemas/{schema}/views` — представления и их определения.
- `GET /api/connections/{id}/schemas/{schema}/routines` — функции и хранимые процедуры.
- WS-события `/api/ws`: `query:start`, `query:columns`, `query:chunk`, `query:done`, `query:error`, `query:cancel`.

#### Этап 3 — Визуальный конструктор, ER-диаграмма и Data Grid CRUD
- `POST /api/connections/{id}/ddl/preview` — безопасная генерация DDL (`CREATE` / `ALTER` / `DROP`) с экранированием идентификаторов без выполнения.
- `POST /api/connections/{id}/ddl/apply` — применение DDL в транзакции.
- `GET /api/connections/{id}/schemas/{schema}/erd` — граф сущностей и внешних ключей.
- `GET /api/connections/{id}/schemas/{schema}/tables/{table}/rows` — постраничная выборка с сортировкой и фильтрацией (параметризованно).
- `POST / PATCH / DELETE /api/connections/{id}/schemas/{schema}/tables/{table}/rows` — безопасные CRUD-операции по первичному ключу.

#### Этап 4 — Потоковый экспорт/импорт и история
- `POST /api/connections/{id}/export` — потоковая выгрузка таблицы или результата запроса в `CSV` / `JSON` / `SQL`.
- `POST /api/connections/{id}/import` — потоковая/multipart загрузка данных в таблицу с транзакционной пакетной вставкой.

---

## 4. Модель сессий, пулов подключений и безопасности

### 4.1 Изоляция сессий
- `SessionManager` хранит `HashMap<String, SessionData>` под `tokio::sync::RwLock`.
- Каждая `SessionData` содержит:
  - `id` — 256-битный случайный идентификатор (CSPRNG, 64 hex-символа);
  - `created_at`, `last_accessed`;
  - `connections: HashMap<String, ConnectionEntry>` — изолированный набор пулов (`Arc<dyn DatabaseDriver>`) и сводок (`ConnectionSummary` **без пароля**).
- В **Web/Docker-режиме** идентификатор сессии хранится в cookie `sf_session` с флагами `HttpOnly; SameSite=Lax; Path=/` (и `Secure` при `COOKIE_SECURE=true`). Студент A не может увидеть, выполнить запрос или закрыть подключение студента B.
- В **Desktop-режиме** локальный `axum` слушает `127.0.0.1:0`. При старте генерируется одноразовый 256-битный `desktop_token`, передаваемый во фронтенд только через Tauri IPC-команду `get_desktop_config`. Каждый запрос к `/api/*` (кроме `/api/health`) обязан передавать заголовок `X-SchemaForge-Token` (сравнение за константное время). Идентификатор сессии передаётся через `Authorization: Bearer <session_token>` в оперативной памяти (чтобы запросы `tauri.localhost -> 127.0.0.1:<port>` работали без зависимости от third-party cookies).
- Фоновая задача очистки запускается каждые 60 секунд и закрывает (`driver.close().await`) все пулы сессий, неактивных дольше `SESSION_TTL_SECS` (по умолчанию 3600 с).
- При нажатии **«Завершить сессию»** (`POST /api/session/logout`) немедленно закрываются все пулы текущей сессии, запись удаляется из памяти, сбрасывается cookie и очищается состояние/storage на клиенте.

### 4.2 Сетевая безопасность и защита данных
- **SSRF (`ALLOWED_DB_HOSTS`):** список разрешённых IP-адресов, CIDR-подсетей, точных хостнеймов и wildcard-доменов (`*.lab.local`) через запятую. Если переменная не пустая:
  - подключение к любому неразрешённому адресу отклоняется до открытия TCP-сокета;
  - при правилах IP/CIDR доменные имена дополнительно резолвятся через DNS, и **каждый** возвращённый IP обязан входить в allowlist (защита от DNS rebinding и облачных metadata-адресов вроде `169.254.169.254`).
- **Пресеты (`presets.json`):** читается рядом с `schemaforge.exe` (Desktop) или из `PRESETS_PATH` (Docker). При `lockCustomHosts: true` бэкенд принудительно требует валидный `presetId` и игнорирует любые переданные клиентом `host`/`port`/`engine`/`sslMode`/`trustServerCertificate` (отклоняя попытки обхода статусом `403`).
- **Пароли:** обёрнуты в `SecretString` (`Zeroize` + `ZeroizeOnDrop`, `Debug` выводит `"[REDACTED]"`, сериализация `Serialize` отсутствует). Тела запросов `/api/connections*` не логируются.
- **Экранирование идентификаторов:**
  - PostgreSQL: `"..."` с удвоением `"`.
  - SQL Server: `[...]` с удвоением `]`.
  - Запрещены пустые идентификаторы и нуль-байты `\0`.
- **CORS:** строгий список разрешённых origin (без wildcard `*` с `allow_credentials(true)`).
- **TLS:** чистый Rust (`rustls` + криптопровайдер `ring`, без `aws-lc-sys` / OpenSSL / `libpq` / ODBC).

---

## 5. Фронтенд: состояние и i18n

### 5.1 Zustand-хранилище (`useAppStore`)
- `bootstrapped`, `mode` (`'web' | 'desktop'`), `theme` (`'dark' | 'light'`), `locale` (`'ru' | 'en'`).
- `doNotSaveOnThisPc` (по умолчанию `true` — безопасный режим для учебных классов):
  - при значении `true` метаданные последних серверов не пишутся в `localStorage`, а ранее сохранённые записи очищаются;
  - **пароли никогда не сохраняются** ни в `localStorage`, ни в `sessionStorage`.
- `presets`, `connections`, `activeConnectionId`, `activeTab` (`'sql' | 'data' | 'designer' | 'erd' | 'transfer'`), `showNewConnectionModal`.
- `endSession()` вызывает `POST /api/session/logout`, очищает `sessionToken` в памяти, `sessionStorage` и возвращает на экран входа.

### 5.2 Интернационализация (i18n)
- JSON-словари `frontend/src/i18n/ru.json` (по умолчанию) и `frontend/src/i18n/en.json`.
- Хук `useI18n()` с подстановкой параметров `{name}` и автоматическим fallback на русский ключ.
- Переключение RU/EN и Светлая/Тёмная тема доступно и на экране входа, и в шапке рабочего окна.
