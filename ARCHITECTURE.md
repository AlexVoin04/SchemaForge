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
│   │       ├── models.rs       # SecretString, ConnectionConfig, CellValue, QueryResult, метаданные
│   │       ├── driver.rs       # Трейт DatabaseDriver
│   │       ├── admin/          # Генерация учётных данных и helper-модели администрирования
│   │       ├── ddl/            # DDL Diff Engine (PG / MSSQL)
│   │       ├── sql/            # Парсер батчей, генерация CRUD/скриптов, парсер планов EXPLAIN
│   │       ├── transfer/       # Потоковый экспорт/импорт и топологическая сортировка FK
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
│   │       ├── lib.rs          # build_router(), start_server(), ServerHandle, AppState
│   │       ├── main.rs         # Точка входа для Docker / локального веб-режима
│   │       ├── config.rs       # ServerMode, ServerConfig, PresetsConfig, PresetsStore, атомарная запись
│   │       ├── error.rs        # ApiError -> JSON-ответы и HTTP-статусы (включая from_admin_db_error)
│   │       ├── session.rs      # SessionManager (TTL, очистка, закрытие пулов, constant_time_eq)
│   │       ├── uploads.rs      # UploadStore (временные файлы импорта с TTL-очисткой)
│   │       ├── auth.rs         # Middleware X-SchemaForge-Token (Desktop), cookie/Bearer extractor
│   │       ├── static_files.rs # rust-embed для ../../frontend/dist + SPA fallback
│   │       └── routes/
│   │           ├── mod.rs      # GET /api/health, сборка /api роутера
│   │           ├── presets.rs  # GET /api/presets, CRUD и импорт пользовательских пресетов
│   │           ├── session.rs  # GET /api/session, POST /api/session/logout
│   │           ├── connections.rs # CRUD подключений, test, query, cancel, explain
│   │           ├── metadata.rs # capabilities, databases, schemas, tables, views, routines, scripts/generate
│   │           ├── grid.rs     # Data Grid: query / preview / apply
│   │           ├── ddl.rs      # DDL preview/apply и ERD-граф
│   │           ├── transfer.rs # Потоковый export, import wizard, scripts/execute
│   │           ├── admin.rs    # БД, роли, массовое создание, сброс/смена пароля, student-setup, права, активность
│   │           └── ws.rs       # GET /api/ws (аутентифицированный WebSocket)
│   └── desktop/                # schemaforge-desktop (Tauri v2, бинарник schemaforge.exe)
│       ├── Cargo.toml
│       ├── build.rs
│       ├── tauri.conf.json     # Windows NSIS currentUser + portable
│       ├── capabilities/default.json
│       ├── icons/              # 32x32, 128x128, 128x128@2x PNG + icon.ico
│       └── src/main.rs         # Старт локального axum, resolve_for_desktop(), IPC-конфигурация
└── frontend/                   # Vite + React 18 + TypeScript + Tailwind CSS + Zustand
    └── src/
        ├── types/api.ts        # DTO-типы, зеркалирующие Rust serde-структуры
        ├── i18n/               # ru.json (по умолчанию), en.json, useI18n()
        ├── api/client.ts       # Адаптер Desktop (IPC + Header + Bearer) / Web (Cookie)
        ├── store/useAppStore.ts# Zustand-состояние, тема, язык, doNotSaveOnThisPc, browserPresets
        ├── utils/
        │   ├── presetsTransfer.ts    # Валидация, импорт/экспорт и слияние пресетов
        │   └── userPresetsStorage.ts # Хранилище браузерных серверов (localStorage / sessionStorage)
        └── components/
            ├── ConnectionScreen.tsx      # Пресеты / ручной ввод, тест связи, управление серверами
            ├── ServerPresetModal.tsx     # Создание/редактирование конфигурации сервера
            ├── PresetsTransferModals.tsx # Модалки импорта/экспорта presets.json
            ├── WorkspaceShell.tsx        # Рабочее окно, вкладки, шапка, смена пароля
            ├── ObjectExplorer.tsx        # Ленивое дерево объектов, фильтры, контекстное меню
            ├── SqlIde.tsx                # Monaco-редактор, .sql-файлы, история, запуск
            ├── ExplainPlanViewer.tsx     # Визуальный план выполнения
            ├── EditableDataGrid.tsx      # Виртуализированная таблица CRUD
            ├── TableDesigner.tsx         # Конструктор таблиц с DDL-предпросмотром
            ├── erd/                      # Интерактивные ER-диаграммы
            ├── DataTransferWizard.tsx    # Мастер экспорта/импорта и запуск .sql-дампов
            └── AdminPanel.tsx            # Администрирование БД, ролей, прав и активности
```

### Принцип расширяемости драйверов
Любая новая СУБД (например, MySQL / MariaDB / SQLite) добавляется как:
1. Вариант в `DbEngine` и реализация `quote_identifier`.
2. Модуль в `crates/db-core/src/drivers/<engine>.rs`, реализующий `DatabaseDriver`.
3. Ветка в фабрике `create_driver`.

HTTP-слой (`crates/server`) и фронтенд работают только с абстракцией `Arc<dyn DatabaseDriver>` и унифицированными DTO (`CellValue`, `QueryResult`, `ServerInfo`).

---

## 3. REST и WebSocket API

Все маршруты под `/api/*` (кроме `/api/health`) в Desktop-режиме защищены middleware `X-SchemaForge-Token`. Маршруты, работающие с конкретным подключением или сессией, дополнительно требуют активную сессию (`sf_session` cookie в Web-режиме или `Authorization: Bearer <sessionToken>` в Desktop-режиме).

### 3.1 Служебные маршруты, пресеты и сессия

| Метод | Путь | Авторизация | Описание |
| --- | --- | --- | --- |
| `GET` | `/api/health` | нет | Проверка жизнеспособности сервера, версия и режим работы (`web` / `desktop`). |
| `GET` | `/api/presets` | Desktop token (в Desktop) | Возвращает `lockCustomHosts`, список `servers` (без паролей; у каждого объекта поля `source: "system" \| "user"` и `editable: bool`), `allowlistActive`, `canManageServerPresets` и опциональный `presetsFilePath` (только в Desktop). |
| `POST` | `/api/presets/servers` | Desktop token (Desktop only) | Создаёт пользовательский пресет (`201 Created`) и атомарно записывает файл. В `web`-режиме, при `lockCustomHosts: true` или отсутствии writable-пути возвращает `403`. |
| `PUT` | `/api/presets/servers/{id}` | Desktop token (Desktop only) | Обновляет пользовательский пресет (`source: "user"`). Системные пресеты (`source: "system"`), `web`-режим и `lockCustomHosts: true` отклоняются кодом `403`. |
| `DELETE` | `/api/presets/servers/{id}` | Desktop token (Desktop only) | Удаляет пользовательский пресет (`source: "user"`). Системные пресеты, `web`-режим и `lockCustomHosts: true` отклоняются кодом `403`. |
| `POST` | `/api/presets/import` | Desktop token (Desktop only) | Импортирует до 500 пресетов в режиме `merge` или `replace` (пропускает записи, конфликтующие с `id` системных пресетов). В `web`-режиме и при `lockCustomHosts: true` возвращает `403`. |
| `GET` | `/api/session` | Desktop token + session (опционально) | Метаданные текущей изолированной сессии (`active`, `connectionCount`, `ttlSeconds`). |
| `POST` | `/api/session/logout` | Desktop token | Мгновенно закрывает все пулы подключений текущей сессии, удаляет её и сбрасывает cookie `sf_session`. |
| `POST` | `/api/query/cancel` | Desktop token + session | Глобальная отмена активного запроса по `queryId` в рамках текущей сессии. |
| `GET` | `/api/ws` | Desktop token + session (опц.) | Аутентифицированный WebSocket (ping/pong, служебные уведомления). |

### 3.2 Подключения, SQL и метаданные

| Метод | Путь | Авторизация | Описание |
| --- | --- | --- | --- |
| `POST` | `/api/connections/test` | Desktop token | Проверяет `lockCustomHosts`, `ALLOWED_DB_HOSTS` (включая DNS), открывает временное соединение, выполняет `test_connection()` и сразу закрывает его. |
| `POST` | `/api/connections` | Desktop token | Создаёт постоянное подключение (пул) в изолированной сессии. В Web-режиме выставляет `HttpOnly; SameSite=Lax` cookie `sf_session`. В Desktop-режиме дополнительно возвращает `sessionToken` для заголовка `Authorization: Bearer`. |
| `GET` | `/api/connections` | Desktop token + session | Список активных подключений **только текущей сессии** (без паролей). |
| `DELETE` | `/api/connections/{id}` | Desktop token + session | Закрывает пул и удаляет подключение, если оно принадлежит текущей сессии. |
| `POST` | `/api/connections/{id}/query` | Desktop token + session | Выполняет SQL-запрос с ограничением `maxRows`, опциональным `timeoutMs` и поддержкой `queryId` для отмены. |
| `POST` | `/api/connections/{id}/cancel` | Desktop token + session | Отменяет активный запрос по `queryId` (`CancelToken` для PG, `CancellationToken` + сброс TDS-потока для MSSQL). |
| `POST` | `/api/connections/{id}/explain` | Desktop token + session | Возвращает оценочный или фактический план выполнения запроса (`EXPLAIN` / `SHOWPLAN_XML`). |
| `GET` | `/api/connections/{id}/capabilities` | Desktop token + session | Возвращает возможности и права текущего подключения (`ConnectionCapabilities`) — используется, в частности, для показа/скрытия вкладки «Администрирование». |
| `GET` | `/api/connections/{id}/databases` | Desktop token + session | Список баз данных на сервере (для PG включает `publicConnectAllowed` и `onlyPublicConnect`). |
| `GET` | `/api/connections/{id}/schemas` | Desktop token + session | Список схем выбранной БД (для PG включает `canCreate` и фильтрацию по `USAGE`). |
| `GET` | `/api/connections/{id}/schemas/{schema}/tables` | Desktop token + session | Таблицы и представления схемы с базовыми метаданными. |
| `GET` | `/api/connections/{id}/schemas/{schema}/tables/{table}` | Desktop token + session | Колонки, PK/FK, индексы, ограничения и триггеры таблицы. |
| `GET` | `/api/connections/{id}/schemas/{schema}/views` | Desktop token + session | Представления схемы. |
| `GET` | `/api/connections/{id}/schemas/{schema}/routines` | Desktop token + session | Функции и хранимые процедуры схемы. |
| `POST` | `/api/connections/{id}/scripts/generate` | Desktop token + session | Генерация SQL-скриптов для таблиц, представлений и рутин. |

### 3.3 Editable Data Grid, DDL Diff Engine и ER-диаграммы

| Метод | Путь | Авторизация | Описание |
| --- | --- | --- | --- |
| `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/query` | Desktop token + session | Постраничная выборка строк с сортировкой и фильтрацией (параметризованно). |
| `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/preview` | Desktop token + session | Предпросмотр SQL для пакета правок (`inserts` / `updates` / `deletes`). |
| `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/apply` | Desktop token + session | Атомарное применение правок строк в транзакции. |
| `POST` | `/api/ddl/preview` | Desktop token + session | Безопасная генерация DDL (`CREATE` / `ALTER` / `DROP`) с экранированием идентификаторов и предупреждениями (по `connectionId` в теле). |
| `POST` | `/api/ddl/apply` | Desktop token + session | Применение DDL в транзакции (по `connectionId` в теле). |
| `POST` | `/api/connections/{id}/ddl/preview` | Desktop token + session | То же, что `/api/ddl/preview`, с идентификатором подключения в пути. |
| `POST` | `/api/connections/{id}/ddl/apply` | Desktop token + session | То же, что `/api/ddl/apply`, с идентификатором подключения в пути. |
| `GET` | `/api/connections/{id}/schemas/{schema}/erd` | Desktop token + session | Граф сущностей, колонок и внешних ключей схемы для ER-диаграммы. |

### 3.4 Потоковый экспорт, импорт и запуск `.sql`-скриптов

| Метод | Путь | Авторизация | Описание |
| --- | --- | --- | --- |
| `POST` | `/api/connections/{id}/export` | Desktop token + session | Потоковая выгрузка таблицы, схемы или результата запроса в `CSV` / `JSON` / `NDJSON` / `SQL` / `XLSX`. |
| `POST` | `/api/connections/{id}/import/preview` | Desktop token + session | Multipart-загрузка файла (`CSV` / `JSON` / `XLSX`, лимит `100 MiB`) и первичный предпросмотр с автоопределением типов. |
| `POST` | `/api/connections/{id}/import/repreview` | Desktop token + session | Повторный предпросмотр ранее загруженного файла при изменении настроек разбора (кодировка, разделитель, лист). |
| `POST` | `/api/connections/{id}/import/execute` | Desktop token + session | Транзакционная пакетная вставка импортируемых данных в целевую таблицу. |
| `POST` | `/api/connections/{id}/scripts/execute` | Desktop token + session | Multipart-загрузка и пошаговое выполнение `.sql`-скрипта/дампа (лимит `100 MiB`, поддержка `GO` и `$$`; событие `batchDone` содержит `messages` с уведомлениями СУБД и авто-`REVOKE`). |

### 3.5 Администрирование и управление учётными записями

| Метод | Путь | Авторизация | Описание |
| --- | --- | --- | --- |
| `POST` | `/api/connections/{id}/admin/databases/preview` | Desktop token + session | Предпросмотр SQL создания базы данных. |
| `POST` | `/api/connections/{id}/admin/databases` | Desktop token + session | Создание базы данных. |
| `POST` | `/api/connections/{id}/admin/databases/drop/preview` | Desktop token + session | Предпросмотр SQL удаления базы данных. |
| `POST` | `/api/connections/{id}/admin/databases/drop` | Desktop token + session | Удаление базы данных. |
| `GET` | `/api/connections/{id}/admin/roles` | Desktop token + session | Список ролей/логинов сервера. |
| `POST` | `/api/connections/{id}/admin/roles` | Desktop token + session | Создание роли/логина. |
| `POST` | `/api/connections/{id}/admin/roles/preview` | Desktop token + session | Предпросмотр SQL создания роли/логина. |
| `POST` | `/api/connections/{id}/admin/roles/drop/preview` | Desktop token + session | Предпросмотр SQL удаления роли/логина. |
| `POST` | `/api/connections/{id}/admin/roles/drop` | Desktop token + session | Удаление роли/логина. |
| `POST` | `/api/connections/{id}/admin/roles/bulk-create` | Desktop token + session | Массовое создание учётных записей учебной группы (с возвратом сгенерированных паролей для ведомости). |
| `POST` | `/api/connections/{id}/admin/roles/reset-password` | Desktop token + session | Единичный или массовый сброс паролей выбранных ролей/логинов. |
| `POST` | `/api/connections/{id}/change-password` | Desktop token + session | Самостоятельная смена собственного пароля текущим пользователем (студентом). |
| `POST` | `/api/admin/credentials/export-xlsx` | Desktop token | Генерация Excel-ведомости (`.xlsx`) со списком созданных/сброшенных учётных записей. |
| `POST` | `/api/connections/{id}/admin/student-setup/preview` | Desktop token + session | Предпросмотр SQL мастера автонастройки прав студентов (`CREATE ANY DATABASE` / `CREATEDB`, счётчики и опциональный `REVOKE CONNECT FROM PUBLIC` в PG даже без выбора логинов). |
| `POST` | `/api/connections/{id}/admin/student-setup/apply` | Desktop token + session | Применение мастера автонастройки прав студентов (возвращает `revokedDatabases` и `revokedDatabasesCount`). |
| `GET` | `/api/connections/{id}/admin/permissions` | Desktop token + session | Список выданных прав. |
| `POST` | `/api/connections/{id}/admin/permissions` | Desktop token + session | Применение изменения прав (`GRANT` / `REVOKE`). |
| `POST` | `/api/connections/{id}/admin/permissions/preview` | Desktop token + session | Предпросмотр SQL изменения прав. |
| `GET` | `/api/connections/{id}/admin/activity` | Desktop token + session | Список активных сессий и запросов сервера БД (монитор активности). |
| `POST` | `/api/connections/{id}/admin/activity/{pid}/cancel` | Desktop token + session | Отмена выполняемого запроса по PID / SPID. |
| `POST` | `/api/connections/{id}/admin/activity/{pid}/terminate` | Desktop token + session | Принудительное завершение сессии по PID / SPID. |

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

### 4.2 Сетевая безопасность, управление пресетами и защита данных
- **SSRF (`ALLOWED_DB_HOSTS`):** список разрешённых IP-адресов, CIDR-подсетей, точных хостнеймов и wildcard-доменов (`*.lab.local`) через запятую. Если переменная не пустая:
  - подключение к любому неразрешённому адресу (включая браузерные серверы, добавленные в `web`-режиме) отклоняется до открытия TCP-сокета;
  - при правилах IP/CIDR доменные имена дополнительно резолвятся через DNS, и **каждый** возвращённый IP обязан входить в allowlist (защита от DNS rebinding и облачных metadata-адресов вроде `169.254.169.254`).
- **Архитектура управления пресетами (`PresetsConfig` / `PresetsStore`):**
  - В `AppState` хранится `presets: Arc<RwLock<PresetsStore>>`, объединяющий два независимых слоя `PresetsConfig`: `system_presets` (`source: "system"`, `editable: false`) и `user_presets` (`source: "user"`). Итоговая конфигурация для резолвинга подключений формируется через `effective_config()`.
  - Если `system_presets.lock_custom_hosts == true`, пользовательские пресеты не могут расширить или обойти список администратора; бэкенд принудительно требует валидный `presetId` и подставляет `host`/`port`/`engine`/`sslMode`/`trustServerCertificate` строго из системного пресета (отклоняя попытки обхода статусом `403 CUSTOM_HOSTS_LOCKED`).
  - **Desktop-режим (`PresetsStore::resolve_for_desktop`):**
    - если `<exe_dir>/presets.json` и его каталог доступны для записи (и `PRESETS_PATH` не указывает на отдельный файл), используется режим одного файла; файл создаётся автоматически при первой записи;
    - если `PRESETS_PATH` задаёт отдельный системный конфиг либо `<exe_dir>` / `presets.json` защищён от записи (read-only), системные записи помечаются `source: "system", editable: false`, а пользовательские изменения автоматически сохраняются в fallback-файл `user-presets.json` (`%LOCALAPPDATA%\SchemaForge\user-presets.json` на Windows, `$XDG_CONFIG_HOME/SchemaForge/user-presets.json` или `$HOME/.config/SchemaForge/user-presets.json` на Linux/macOS);
    - любая запись выполняется **атомарно** (`atomic_write_presets`): временный файл в том же каталоге → `sync_all()` → `rename`.
  - **Web / Docker-режим:** сервер никогда не пишет на диск. Все изменяющие маршруты (`POST /api/presets/servers`, `PUT/DELETE /api/presets/servers/{id}`, `POST /api/presets/import`) строго блокируются кодом **`403 FORBIDDEN`**.
  - **Браузерные серверы в Web-режиме (`browserPresets`):** если `lockCustomHosts: false`, пользователь может управлять собственным списком серверов на клиенте (ключ `schemaforge.user_presets.v1`, без паролей): при `doNotSaveOnThisPc: false` список хранится в `localStorage`, а при `doNotSaveOnThisPc: true` (`noPersist`) — только в `sessionStorage` с автоматической миграцией при переключении флага и очисткой при завершении сессии. При подключении или тесте связи такие серверы проходят серверную проверку `ALLOWED_DB_HOSTS` (и `lockCustomHosts`) наравне с ручным вводом.
  - Системные пресеты (`source: "system"`) защищены от изменения и удаления (`403 FORBIDDEN`); при `POST /api/presets/import` записи с совпадающим системным `id` пропускаются.
- **Пароли:** обёрнуты в `SecretString` (`Zeroize` + `ZeroizeOnDrop`, `Debug` выводит `"[REDACTED]"`, сериализация `Serialize` отсутствует). Тела запросов `/api/connections*` не логируются. В пресетах и браузерном storage хранится только необязательный `defaultUsername`, но никогда не пароль.
- **Экранирование идентификаторов:**
  - PostgreSQL: `"..."` с удвоением `"`.
  - SQL Server: `[...]` с удвоением `]`.
  - Запрещены пустые идентификаторы и нуль-байты `\0`.
- **Авто-изоляция новых БД и фильтрация метаданных (PostgreSQL):**
  - Политика `PG_AUTO_REVOKE_PUBLIC_CONNECT` (`all` / `non_superuser` / `off`, по умолчанию `all`) автоматически выполняет `REVOKE CONNECT ON DATABASE ... FROM PUBLIC;` сразу после успешного батча `CREATE DATABASE` (как в SQL-редакторе, так и в пошаговом запуске `.sql`-скриптов), до выполнения следующего батча (чтобы явный последующий `GRANT CONNECT ... TO PUBLIC;` в том же скрипте мог намеренно открыть общую учебную БД).
  - Интроспекция (`databases`, `schemas`, `tables`, `views`, `table details`, `ERD`) выполняется лениво в текущем подключении без N+1 подключений и фильтруется системными проверками привилегий (`has_database_privilege`, `has_schema_privilege`, `has_table_privilege`): чужие таблицы/представления скрываются, прямые запросы к ним возвращают `403`, на ER-диаграммах исключаются FK на недоступные таблицы, а в `DatabaseInfo` / `SchemaInfo` отдаются признаки `publicConnectAllowed`, `onlyPublicConnect` и `canCreate`.
- **CORS:** строгий список разрешённых origin (без wildcard `*` с `allow_credentials(true)`).
- **TLS:** чистый Rust (`rustls` + криптопровайдер `ring`, без `aws-lc-sys` / OpenSSL / `libpq` / ODBC).

---

## 5. Фронтенд: состояние и i18n

### 5.1 Zustand-хранилище (`useAppStore`)
- `bootstrapped`, `mode` (`'web' | 'desktop'`), `theme` (`'dark' | 'light'`), `locale` (`'ru' | 'en'`).
- `doNotSaveOnThisPc` (инициализируется как `!hasPersistedUserPresets()`, т. е. `true` по умолчанию, если пользователь ранее не сохранял браузерные серверы в `localStorage`):
  - при значении `true` метаданные последних подключений не пишутся в `localStorage`, а браузерные серверы хранятся исключительно в `sessionStorage` и удаляются при завершении сессии;
  - при переключении `doNotSaveOnThisPc` вызывается `migrateUserPresetsStorage()` для переноса `browserPresets` между `localStorage` и `sessionStorage`;
  - **пароли никогда не сохраняются** ни в `localStorage`, ни в `sessionStorage`.
- `presets`, `browserPresets`, `connections`, `activeConnectionId`, `capabilitiesByConn`, `activeTab` (`'sql' | 'data' | 'designer' | 'erd' | 'transfer' | 'admin'`), `showNewConnectionModal`.
- `endSession()` вызывает `POST /api/session/logout`, очищает `sessionToken` в памяти, `sessionStorage` (при `doNotSaveOnThisPc: true` — также ключ `browserPresets` в обоих хранилищах) и возвращает на экран входа.

### 5.2 Интернационализация (i18n)
- JSON-словари `frontend/src/i18n/ru.json` (по умолчанию) и `frontend/src/i18n/en.json`.
- Хук `useI18n()` с подстановкой параметров `{name}` и автоматическим fallback на русский ключ.
- Переключение RU/EN и Светлая/Тёмная тема доступно и на экране входа, и в шапке рабочего окна.
