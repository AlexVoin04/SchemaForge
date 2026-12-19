# Прогресс разработки SchemaForge

## Окружение (проверено)

| Инструмент | Версия |
| --- | --- |
| `rustc` | `1.90.0` (1159e78c4 2025-09-14) |
| `cargo` | `1.90.0` (840b83a10 2025-07-30) |
| `clippy` | `0.1.90` |
| `node` | `v22.12.0` |
| `npm` | `10.9.0` |
| `docker` | `28.3.0` |
| `cargo-tauri` | `tauri-cli 2.9.1` |
| `git` | `2.50.0.windows.2` |

---

## Этап 0 — Архитектура и каркас ✅
- [x] Проверка установленных инструментов окружения
- [x] Создание `ARCHITECTURE.md`
- [x] Создание `PROGRESS.md`
- [x] Инициализация корневого `Cargo.toml` и `.gitignore`

## Этап 1 — Ядро, драйверы, Dual-Mode сборка ✅
- [x] `crates/db-core`: трейт `DatabaseDriver`, модели, `SecretString` (redacted `Debug`, zeroize-on-drop, без `Serialize`), экранирование идентификаторов (`quote_identifier`, `quote_qualified_name`), `ALLOWED_DB_HOSTS` SSRF-валидатор с DNS-проверкой (11 unit-тестов)
- [x] `crates/db-core`: драйвер PostgreSQL (`tokio-postgres` + `tokio-postgres-rustls` + `deadpool-postgres` + `CancelToken`)
- [x] `crates/db-core`: драйвер SQL Server (`tiberius-ng 0.13` + `tokio-util` compat + `bb8 0.9` + `winauth` только на Windows)
- [x] `crates/server`: `axum 0.8` REST + WS-каркас, `SessionManager` с TTL и фоновой очисткой, `presets.json` (`lockCustomHosts`), `rust-embed`, строгий CORS, desktop launch token middleware (`X-SchemaForge-Token`) (9 unit/HTTP-тестов)
- [x] `frontend/`: Vite + React 18 + TS + Tailwind CSS + Zustand, i18n RU/EN JSON-словари, тёмная/светлая темы, `ConnectionScreen`, `WorkspaceShell`
- [x] `crates/desktop`: Tauri v2 (`schemaforge.exe`, локальный `axum` на `127.0.0.1:0` + одноразовый токен через `get_desktop_config`, NSIS `currentUser` + portable)
- [x] `Dockerfile` (multi-stage), `docker-compose.yml`, `presets.example.json`, `.dockerignore`

## Этап 2 — Обозреватель объектов, SQL IDE и редактируемый Data Grid ✅
- [x] `crates/db-core`: полная ленивая интроспекция метаданных для **PostgreSQL** и **SQL Server**:
  - базы данных (`list_databases`), с поддержкой переключения целевой БД (кэш пулов по БД в PostgreSQL, `USE [db]` в SQL Server);
  - схемы (`list_schemas`), таблицы (`list_tables`), полная структура таблицы (`get_table_details`: колонки, типы, nullability, default, identity, PK, FK, индексы, ограничения `CHECK`/`UNIQUE`, триггеры);
  - представления (`list_views`) и процедуры/функции (`list_routines`) с исходным `DEFINITION`.
- [x] `crates/db-core/src/sql/`:
  - `batch_parser.rs` — парсер батчей: `GO [N]` (вне строк, комментариев и идентификаторов) для SQL Server и учёт `$$...$$`, `$tag$...$tag$`, `E'...'`, вложенных `/* ... */` и `--` для PostgreSQL + расчёт `(line, column)` ошибок (9 unit-тестов);
  - `script_gen.rs` — безопасная генерация шаблонов `CREATE`, `SELECT TOP 1000 / LIMIT 1000`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `DROP` (1 unit-тест);
  - `crud_gen.rs` — параметризованная постраничная выборка (сортировка + 11 операторов фильтрации) и генератор транзакционных пакетов `INSERT` / `UPDATE by PK` / `DELETE by PK` + `dry-run` SQL-превью (3 unit-теста);
  - `explain_parser.rs` — разбор `EXPLAIN (FORMAT JSON)` / `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` (PG) и `SET SHOWPLAN_XML ON` / `SET STATISTICS XML ON` (MSSQL) в единое дерево `ExplainNode` (2 unit-теста).
- [x] `crates/db-core/src/drivers/`:
  - множественные result sets (`Vec<ResultSet>`), сообщения (`Vec<QueryMessage>`), `totalRowsAffected`, `executionTimeMs`, точные `line`/`column`/`position` ошибок;
  - реальная серверная отмена запроса: `tokio_postgres::CancelToken` (PG) и TDS Attention `0x06` (`tiberius::Client::cancel_query`) (MSSQL);
  - атомарное применение правок Data Grid внутри одной транзакции (`client.transaction()` в PG, `begin_transaction`/`commit_transaction`/`rollback_transaction` в MSSQL).
- [x] `crates/server`: новые маршруты метаданных, генерации скриптов, глобальной отмены `POST /api/query/cancel`, `EXPLAIN` и Data Grid CRUD (`rows/query`, `rows/preview`, `rows/apply`) с изоляцией по сессии (10 unit/HTTP-тестов).
- [x] `frontend/`:
  - `ObjectExplorer.tsx` — сворачиваемое ленивое дерево (Подключения → БД → Схемы → Таблицы [Колонки, Ключи/ограничения, Индексы, Триггеры], Представления, Процедуры/Функции), поиск/фильтр, «Обновить», контекстное меню ПКМ и модальное подтверждение `TRUNCATE`/`DROP`;
  - `SqlIde.tsx` + `utils/monacoSetup.ts` + `ExplainPlanViewer.tsx` — локально собранный `@monaco-editor/react` + `monaco-editor` (без внешних CDN), многовкладочность (создание/закрытие/переименование/привязка к БД), автодополнение таблиц/схем/колонок + ключевые слова T-SQL/PostgreSQL, запуск всего или выделенного по `F5`/`Ctrl+Enter`, кнопка «Остановить запрос», маркеры ошибок в редакторе, история запросов текущей сессии, нижняя панель («Результаты» с виртуализацией и переключением result sets, «Сообщения», «План выполнения» дерево + raw JSON/XML);
  - `EditableDataGrid.tsx` + `CellRenderer.tsx` — виртуализация строк и колонок (`@tanstack/react-table` v8 + `@tanstack/react-virtual` v3 для 50 000+ строк), пагинация, сортировка, конструктор фильтров, инлайн-редактирование с подсветкой изменённых ячеек, добавление и пометка на удаление, чёткий бейдж `NULL` vs `""`, модальный редактор длинных текстовых и JSON-полей, «Предпросмотр SQL», «Применить изменения», «Отменить правки»;
  - полная локализация RU / EN в `frontend/src/i18n/{ru,en}.json`.

---

## Этап 3 — Конструктор таблиц, DDL Diff-движок и ER-диаграммы ✅
- [x] `crates/db-core`: расширены метаданные (`ColumnInfo.comment`, `ColumnInfo.default_constraint_name`, `TableDefinition.comment`) и драйверы **PostgreSQL** (`pg_catalog.obj_description`/`col_description`) и **SQL Server** (`sys.default_constraints.name`, `sys.extended_properties` `MS_Description`, колонки `sys.key_constraints` для `PK`/`UNIQUE`).
- [x] `crates/db-core/src/driver.rs` + `drivers/{postgres,mssql}.rs`: добавлен метод `execute_ddl_transaction` для атомарного выполнения DDL внутри одной транзакции (автоматический откат при ошибке).
- [x] `crates/db-core/src/ddl/`:
  - `models.rs` — структурированные модели `TableSpec`, `ColumnSpec`, `ForeignKeySpec`, `IndexSpec`, `CheckConstraintSpec`, `UniqueConstraintSpec`, `TableDiff`, `TableAlterDiff`, `DiagramDiff`, `DdlWarning`, `DdlPreviewResult`, `DdlApplyResult`, `TableSpec::from_table_definition` (исключение PK- и UNIQUE-backing индексов из `indexes`);
  - `diff.rs` — нормализация типов/алиасов PG, скобок `DEFAULT`/`CHECK`, валидация типов и выражений против multi-statement инъекций, `diff_table` и `diff_diagram` (автоматический `DROP` внешних ключей, ссылающихся на удаляемые таблицы);
  - `postgres.rs` — генератор DDL для PostgreSQL (`CREATE TABLE`, `ALTER TABLE ... RENAME TO / RENAME COLUMN`, `ALTER COLUMN ... TYPE ... USING`, `SET/DROP NOT NULL`, `GENERATED ALWAYS/BY DEFAULT AS IDENTITY` / `SERIAL`, `COMMENT ON TABLE / COLUMN`, `ON DELETE / ON UPDATE`);
  - `mssql.rs` — генератор DDL для SQL Server (`[schema].[table]`, `EXEC sp_rename`, удаление `DEFAULT`-ограничения перед сменой/удалением колонки с уникальными переменными `@df_N`, `ALTER COLUMN <type> <NULL|NOT NULL>`, `IDENTITY(1,1)` + предупреждение `IDENTITY_CHANGE_MSSQL`, `RESTRICT` → `NO ACTION` предупреждение, `sys.sp_addextendedproperty`/`sp_updateextendedproperty`/`sp_dropextendedproperty`);
  - `mod.rs` — 5-фазная оркестрация `generate_diagram_ddl` (поддержка циклических FK и безопасного порядка операций), `generate_full_create_ddl` (15 unit-тестов на PG/MSSQL, экранирование, валидацию и diff).
- [x] `crates/server/src/routes/ddl.rs`: эндпоинты `POST /api/ddl/preview`, `POST /api/ddl/apply`, `POST /api/connections/{id}/ddl/preview`, `POST /api/connections/{id}/ddl/apply`, `GET /api/connections/{id}/schemas/{schema}/erd` с изоляцией по сессии и возвратом обновлённых метаданных (2 новых HTTP-теста).
- [x] `frontend/`:
  - `DdlPreviewModal.tsx` — read-only Monaco SQL (локальный бандл без CDN), сводка изменений, цветные предупреждения (`info`/`warning`/`destructive`), копирование, скачивание `.sql`, открытие в SQL-редакторе, кнопка «Применить к БД»;
  - `TableDesigner.tsx` — визуальный конструктор (вкладка и модальный режим для ERD): 4 вкладки (Колонки с каталогом типов PG/MSSQL и полями длины/точности, Внешние ключи, Индексы, CHECK-ограничения), порядок колонок, переименование, `PK`/`NOT NULL`/`IDENTITY/AUTO`/`UNIQUE`/`DEFAULT`/комментарии, синхронизация ссылок при переименовании колонки, нижняя панель («Предпросмотр SQL», «Применить к БД», «Отменить изменения»);
  - `components/erd/` (`ErdEditor.tsx`, `ErdTableNode.tsx`, `ErdFkEdge.tsx`, `ErdFkModal.tsx`, `erdLayout.ts`) — интерактивный редактор на `@xyflow/react` v12: загрузка схемы или выбранных таблиц, автораскладка `@dagrejs/dagre` (`LR`/`TB`), мини-карта, зум, панорамирование, сетка, кастомные карточки с `PK`/`FK`/`NN`, Crow's Foot связи (`1:1`/`1:N`) с подсветкой связанных колонок и тултипом FK при наведении, создание таблицы прямо на холсте, drag-and-drop создание FK от хендла колонки с модалкой правил `ON DELETE`/`ON UPDATE`, удаление/восстановление связей и таблиц с индикацией pending diff, «Предпросмотр SQL» / «Применить к БД», сохранение/загрузка `.json`, экспорт в **PNG**, **SVG** (`html-to-image`) и полный **SQL DDL**;
  - `ObjectExplorer.tsx` — пункты ПКМ для схемы/папки «Таблицы» («Создать таблицу», «Открыть ER-диаграмму») и таблицы («Редактировать структуру», «Открыть на ER-диаграмме») + автообновление дерева после DDL-изменений;
  - полная локализация RU / EN в `frontend/src/i18n/{ru,en}.json`;
  - оптимизация бандла (code-splitting): `React.lazy` + `Suspense` для `SqlIde`, `EditableDataGrid`, `TableDesigner`, `ErdEditor`, `DataTransferWizard` и вложенных модалок (`DdlPreviewModal`, `TableDesigner` внутри `ErdEditor`), вынос стилей `@xyflow/react/dist/style.css` в ленивый чанк ERD, синхронный вызов `ensureMonacoSqlSetup()` на верхнем уровне `DdlPreviewModal.tsx` (гарантия 100% локального Monaco без CDN), настройка `manualChunks` в `frontend/vite.config.ts` (`vendor-monaco`, `vendor-erd`, `vendor-tanstack`, `vendor-react`, `vendor-icons`).

---

## Этап 4 — Потоковый экспорт/импорт, `.sql`-скрипты, администрирование, полировка и документация сборки ✅
- [x] `crates/db-core`:
  - `transfer/topo.rs` — топологическая сортировка таблиц по зависимостям `FOREIGN KEY` (алгоритм Кана, игнорирование self-FK, детерминированный порядок, обработка циклов; 2 unit-теста);
  - `transfer/export.rs` — потоковый экспорт без буферизации всей выборки в RAM:
    - **SQL:** только DDL (`CREATE TABLE` + `FK` + индексы + комментарии), только данные (`INSERT`), или DDL + данные с топологической сортировкой FK (`SET IDENTITY_INSERT` для MSSQL, `OVERRIDING SYSTEM VALUE` для PG);
    - **CSV:** настраиваемый разделитель (`;` / `,`), заголовки, опция **UTF-8 с BOM** (включена по умолчанию для кириллицы в Windows Excel);
    - **JSON:** массив объектов (`[...]`) или NDJSON;
    - **XLSX:** генерация Excel-файлов через `rust_xlsxwriter` в режиме `constant_memory` с нативными типами данных, автошириной колонок и несколькими листами при экспорте схемы;
    - автоматические имена файлов с именем таблицы/схемы/БД и timestamp (`users_YYYY-MM-DD_HH-MM-SS.<ext>`) (4 unit-теста);
  - `transfer/import.rs` — парсеры CSV (UTF-8 и Windows-1251 через `encoding_rs`, автоопределение разделителя), JSON/NDJSON и XLSX (`calamine` с выбором листа), предпросмотр первых 20 строк, автоопределение типов колонок для PG/MSSQL и приведение значений (3 unit-теста);
  - `admin/mod.rs` — безопасные генераторы SQL и DTO для управления БД (`CREATE/DROP DATABASE`), ролями/пользователями (`SecretString` + маскирование паролей в preview), правами (`GRANT`/`REVOKE` на схемы и таблицы) и монитора активности (2 unit-теста);
  - `driver.rs` + `drivers/{postgres,mssql}.rs` — `stream_query_rows` (потоковая отдача чанками по 256 строк через ограниченный канал), `bulk_insert_rows` (транзакционная пакетная вставка с `SAVEPOINT`/`SAVE TRANSACTION` и точным определением номера строки при ошибке + полный `ROLLBACK`), и полная реализация методов администрирования (`create_database`, `drop_database`, `list_roles`, `create_role`, `drop_role`, `list_permissions`, `apply_permission`, `list_activity` [`pg_stat_activity` / `sys.dm_exec_sessions` + `sys.dm_exec_requests`], `cancel_backend_session` [`pg_cancel_backend`], `terminate_backend_session` [`pg_terminate_backend` / `KILL <spid>`]).
- [x] `crates/server`:
  - `uploads.rs` — сессионное хранилище временных файлов импорта с автоочисткой по TTL, при `logout` и завершении работы сервера;
  - `routes/transfer.rs` — `POST /api/connections/{id}/export` (`Body::from_stream`, `Content-Disposition` в CORS `expose_headers`), `POST /api/connections/{id}/import/{preview,repreview,execute}` (multipart до 100 МБ + потоковый NDJSON-прогресс), `POST /api/connections/{id}/scripts/execute` (запуск `.sql`-файлов через парсер батчей `GO`/`$$` с пошаговым NDJSON-логом);
  - `routes/admin.rs` — маршруты управления БД (`databases{/preview,/drop,/drop/preview}`), ролями (`roles{/preview,/drop,/drop/preview}`), правами (`permissions{/preview}`) и монитора активности (`activity`, `activity/{pid}/{cancel,terminate}`) (2 новых HTTP-теста).
- [x] `frontend/`:
  - `DataTransferWizard.tsx` — полноценный модуль из 3 вкладок: потоковый экспорт (таблица / вся схема / SQL-запрос → SQL / CSV / JSON / XLSX), 4-шаговый мастер импорта (загрузка с UTF-8/Windows-1251 → предпросмотр 20 строк и автотипы → маппинг в существующую или создание новой таблицы → транзакционный прогресс и отчёт об ошибках по строкам) и запуск внешних `.sql`-скриптов с пошаговым логом;
  - `AdminPanel.tsx` — новая вкладка «Администрирование» (управление БД с модалкой создания и подтверждением ввода имени при удалении, роли/логины, `GRANT`/`REVOKE` с живым предпросмотром SQL, Монитор активности с автообновлением и кнопками «Отменить запрос» / «Завершить соединение»);
  - интеграции в `WorkspaceShell.tsx`, `ObjectExplorer.tsx` (ПКМ-меню БД/схем/таблиц + автообновление списка БД), `SqlIde.tsx` (экспорт результата запроса и запуск `.sql`), `EditableDataGrid.tsx` (экспорт таблицы);
  - аудит i18n и тем: **481 / 481** ключ в `ru.json` и `en.json` (0 пропущенных и 0 пустых), `color-scheme` для нативных контролов в светлой и тёмной темах.
- [x] Инфраструктура и документация:
  - проверены и обновлены `Dockerfile` и `docker-compose.yml` (явная поддержка `ALLOWED_DB_HOSTS`, `PRESETS_PATH`, `RUST_LOG`, `SESSION_TTL_SECS`, `COOKIE_SECURE`);
  - проверен `crates/desktop/tauri.conf.json` (`installMode: "currentUser"`, `webviewInstallMode: { type: "skip" }` — установка и запуск строго без UAC и прав администратора + portable `.exe`);
  - создан подробный [`BUILD.md`](BUILD.md) на русском языке.

---

## Реализованные эндпоинты (Этапы 1–4)

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/health` | Статус сервера, версия, режим (`web` / `desktop`) |
| `GET` | `/api/presets` | Пресеты из `presets.json`, `lockCustomHosts`, `allowlistActive` |
| `GET` | `/api/session` | Сводка текущей изолированной сессии |
| `POST` | `/api/session/logout` | Закрытие всех пулов текущей сессии, удаление временных загрузок и очистка cookie `sf_session` |
| `POST` | `/api/connections/test` | Проверка подключения с учётом `lockCustomHosts` и `ALLOWED_DB_HOSTS` |
| `POST` | `/api/connections` | Создание подключения в изолированной сессии |
| `GET` | `/api/connections` | Список подключений только текущей сессии (без паролей) |
| `DELETE` | `/api/connections/{id}` | Закрытие пула и удаление подключения текущей сессии |
| `POST` | `/api/connections/{id}/query` | Выполнение SQL-скрипта с батч-парсером, множественными result sets, `database`, `maxRows`, `timeoutMs`, `queryId` |
| `POST` | `/api/connections/{id}/cancel` | Отмена активного запроса конкретного подключения по `queryId` |
| `POST` | `/api/query/cancel` | Глобальная отмена активного запроса в сессии по `queryId` (опционально `connectionId`) |
| `POST` | `/api/connections/{id}/explain` | План выполнения (`EXPLAIN (FORMAT JSON)` / `ANALYZE` для PG, `SHOWPLAN_XML` / `STATISTICS XML` для MSSQL) |
| `GET` | `/api/connections/{id}/databases` | Список баз данных сервера |
| `GET` | `/api/connections/{id}/schemas` | Список схем выбранной БД (`?database=...`) |
| `GET` | `/api/connections/{id}/schemas/{schema}/tables` | Список таблиц схемы (`?database=...`) |
| `GET` | `/api/connections/{id}/schemas/{schema}/tables/{table}` | Полное описание таблицы (колонки, PK, FK, индексы, ограничения, триггеры, комментарии, имена default-ограничений) |
| `GET` | `/api/connections/{id}/schemas/{schema}/views` | Список представлений и их `DEFINITION` |
| `GET` | `/api/connections/{id}/schemas/{schema}/routines` | Список процедур и функций с `DEFINITION` |
| `POST` | `/api/connections/{id}/scripts/generate` | Генерация экранированного SQL-скрипта (`create`/`select`/`insert`/`update`/`delete`/`truncate`/`drop`) |
| `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/query` | Постраничная выборка данных таблицы с сортировкой и параметризованными фильтрами |
| `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/preview` | Dry-run предпросмотр транзакционного SQL-пакета изменений |
| `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/apply` | Атомарное применение вставок, обновлений по PK и удалений по PK в одной транзакции |
| `POST` | `/api/ddl/preview` | Сравнение целевого `TableSpec` / набора таблиц с БД и генерация SQL DDL + предупреждений (также `POST /api/connections/{id}/ddl/preview`) |
| `POST` | `/api/ddl/apply` | Выполнение DDL внутри одной транзакции с откатом при ошибке и возвратом обновлённых метаданных (также `POST /api/connections/{id}/ddl/apply`) |
| `GET` | `/api/connections/{id}/schemas/{schema}/erd` | Загрузка графа таблиц и внешних ключей схемы для ERD-редактора |
| `POST` | `/api/connections/{id}/export` | Потоковый экспорт таблицы, схемы или SQL-запроса в `SQL` / `CSV` / `JSON` / `NDJSON` / `XLSX` с timestamp-именем файла |
| `POST` | `/api/connections/{id}/import/preview` | Загрузка файла (CSV/JSON/XLSX, UTF-8/Windows-1251), предпросмотр первых 20 строк и автоопределение типов |
| `POST` | `/api/connections/{id}/import/repreview` | Повторный разбор загруженного файла при смене кодировки, разделителя, заголовка или листа XLSX |
| `POST` | `/api/connections/{id}/import/execute` | Потоковый NDJSON-прогресс пакетной транзакционной вставки (в существующую или новую таблицу) с отчётом об ошибке по номеру строки |
| `POST` | `/api/connections/{id}/scripts/execute` | Загрузка и пошаговое выполнение `.sql`-скрипта/дампа через парсер батчей (`GO` / `$$`) |
| `POST` | `/api/connections/{id}/admin/databases{/preview,/drop,/drop/preview}` | Предпросмотр SQL, создание и удаление баз данных (с проверкой подтверждения имени) |
| `GET / POST` | `/api/connections/{id}/admin/roles{/preview,/drop,/drop/preview}` | Список, предпросмотр SQL, создание (с маскированием пароля в preview) и удаление ролей/логинов |
| `GET / POST` | `/api/connections/{id}/admin/permissions{/preview}` | Просмотр, предпросмотр SQL и применение `GRANT` / `REVOKE` на схемы и таблицы |
| `GET / POST` | `/api/connections/{id}/admin/activity` (`/{pid}/cancel`, `/{pid}/terminate`) | Монитор активности (`pg_stat_activity` / `sys.dm_exec_sessions` + `sys.dm_exec_requests`), отмена запроса и завершение сессии |
| `GET` | `/api/ws` | Аутентифицированный WebSocket-каркас |

---

## Ключевые файлы Этапов 2–4

- `crates/db-core/src/`: `error.rs`, `models.rs`, `driver.rs`, `lib.rs`, `sql/{mod,batch_parser,script_gen,crud_gen,explain_parser}.rs`, `ddl/{mod,models,diff,postgres,mssql}.rs`, `transfer/{mod,topo,export,import}.rs`, `admin/mod.rs`, `drivers/{postgres,mssql}.rs`
- `crates/server/src/`: `error.rs`, `session.rs`, `uploads.rs`, `lib.rs`, `routes/{mod,connections,metadata,grid,ddl,transfer,admin}.rs`
- `frontend/src/`: `vite-env.d.ts`, `types/api.ts`, `api/client.ts`, `store/useAppStore.ts`, `utils/{monacoSetup,tableSpec}.ts`, `i18n/{ru,en}.json`, `components/{CellRenderer,ExplainPlanViewer,ObjectExplorer,SqlIde,EditableDataGrid,DdlPreviewModal,TableDesigner,DataTransferWizard,AdminPanel,WorkspaceShell}.tsx`, `components/erd/{ErdEditor,ErdTableNode,ErdFkEdge,ErdFkModal,erdLayout}.ts(x)`
- Корень и документация: `BUILD.md`, `Dockerfile`, `docker-compose.yml`, `crates/desktop/tauri.conf.json`

---

## Финальные результаты проверок (Этап 4 — релизная готовность)

| Команда | Результат |
| --- | --- |
| `frontend: npm run build` (`tsc --noEmit && vite build`) | ✅ exit 0, 2379 модулей за 9.69s; ленивые чанки `DataTransferWizard` (`43.42 kB`), `AdminPanel` (`40.13 kB`), `ErdEditor` (`43.02 kB`), `TableDesigner` (`36.79 kB`), `SqlIde` (`27.64 kB`), `EditableDataGrid` (`23.36 kB`), 0 обращений к внешним CDN |
| `i18n audit` (`ru.json` vs `en.json` + все `.ts`/`.tsx`) | ✅ 481 / 481 ключ, 0 расхождений, 0 отсутствующих ключей |
| `cargo check --workspace` | ✅ exit 0, 0 предупреждений (`db-core`, `server`, `desktop`) |
| `cargo test --workspace` | ✅ exit 0 — **66 passed, 0 failed** (`schemaforge-db-core`: 52/52, `schemaforge-server`: 14/14, `schemaforge-desktop`: 0/0, doc-tests: 0/0) |
| `cargo clippy --workspace --all-targets -- -D warnings` | ✅ exit 0, 0 предупреждений |
| `docker build -t schemaforge:test .` | ✅ exit 0 (multi-stage `node:22-alpine` → `rust:1.90-bookworm` → `debian:bookworm-slim`, release-сборка за 1m 17s) |

---

## Известные нюансы окружения и сборки

1. **Фиксация версий Tauri под `rustc 1.90.0`:** в `crates/desktop/Cargo.toml` зафиксированы `tauri = "=2.12.7"` и `tauri-build = "=2.7.6"`.
2. **Криптопровайдер `rustls`:** используется `ring` (чистый Rust без CMake/NASM).
3. **Локальный бандл Monaco Editor (`monaco-editor 0.58`):** импортируются только `editor.api`, `editor.worker?worker` и грамматика `languages/definitions/sql/sql`, что исключает внешние CDN-запросы и не раздувает `rust-embed` лишними языковыми воркерами.
4. **TanStack Table v8 (`^8.21.2`):** зафиксирована стабильная ветка v8 (`useReactTable` + `getCoreRowModel`) совместно с `@tanstack/react-virtual` v3 для React 18.
5. **ERD-библиотеки:** `@xyflow/react` v12 (`^12.12.1`), `@dagrejs/dagre` (`^3.1.5`), `html-to-image` (`^1.11.13`).
6. **Импорт/Экспорт:** `rust_xlsxwriter = "0.80"` (с `constant_memory`), `calamine = "0.28"` (с `dates`), `csv = "1.4"`, `encoding_rs = "0.8"` — 100% чистый Rust без системных C-зависимостей.
7. **Файлы для компиляции `rust-embed` и Tauri:** перед `cargo check`/`cargo build` должен существовать каталог `frontend/dist` (`npm run build` в `frontend/`).

---

## Статус проекта
- [x] Этап 0 — Архитектура и каркас
- [x] Этап 1 — Ядро, драйверы, Dual-Mode сборка
- [x] Этап 2 — Обозреватель объектов, SQL IDE и редактируемый Data Grid
- [x] Этап 3 — Конструктор таблиц, DDL Diff-движок и ER-диаграммы
- [x] Этап 4 — Потоковый экспорт/импорт, `.sql`-скрипты, администрирование, полировка и документация сборки

**Все этапы проекта SchemaForge завершены.**
