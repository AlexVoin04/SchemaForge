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

## Реализованные эндпоинты (Этапы 1–3)

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/health` | Статус сервера, версия, режим (`web` / `desktop`) |
| `GET` | `/api/presets` | Пресеты из `presets.json`, `lockCustomHosts`, `allowlistActive` |
| `GET` | `/api/session` | Сводка текущей изолированной сессии |
| `POST` | `/api/session/logout` | Закрытие всех пулов текущей сессии и очистка cookie `sf_session` |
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
| `GET` | `/api/ws` | Аутентифицированный WebSocket-каркас |

---

## Ключевые файлы Этапов 2–3

- `crates/db-core/src/`: `error.rs`, `models.rs`, `driver.rs`, `lib.rs`, `sql/{mod,batch_parser,script_gen,crud_gen,explain_parser}.rs`, `ddl/{mod,models,diff,postgres,mssql}.rs`, `drivers/{postgres,mssql}.rs`
- `crates/server/src/`: `error.rs`, `session.rs`, `lib.rs`, `routes/{mod,connections,metadata,grid,ddl}.rs`
- `frontend/src/`: `vite-env.d.ts`, `types/api.ts`, `api/client.ts`, `store/useAppStore.ts`, `utils/{monacoSetup,tableSpec}.ts`, `i18n/{ru,en}.json`, `components/{CellRenderer,ExplainPlanViewer,ObjectExplorer,SqlIde,EditableDataGrid,DdlPreviewModal,TableDesigner,DataTransferWizard,WorkspaceShell}.tsx`, `components/erd/{ErdEditor,ErdTableNode,ErdFkEdge,ErdFkModal,erdLayout}.ts(x)`

---

## Результаты проверок (Этап 3 + code-splitting)

| Команда | Результат |
| --- | --- |
| `frontend: npm run build` (`tsc --noEmit && vite build`) | ✅ exit 0, 2378 модулей за 10.73s; входной `index-*.js` снижен с `3,655.98 kB` до `100.29 kB` (gzip `24.74 kB`), отдельные чанки `vendor-react` (`143.58 kB`), `vendor-icons` (`26.22 kB`), `vendor-tanstack` (`96.96 kB`), `vendor-erd` (`254.08 kB` + `15.87 kB` CSS), `vendor-monaco` (`2,870.57 kB` + `101.77 kB` CSS), локальный воркер `editor.worker-*.js` (`317.04 kB`), 0 обращений к внешним CDN |
| `cargo check --workspace` | ✅ exit 0, 0 предупреждений (`db-core`, `server`, `desktop`) |
| `cargo test --workspace` | ✅ exit 0 — **53 passed, 0 failed** (`schemaforge-db-core`: 41/41, `schemaforge-server`: 12/12, `schemaforge-desktop`: 0/0, doc-tests: 0/0) |
| `cargo clippy --workspace --all-targets -- -D warnings` | ✅ exit 0, 0 предупреждений |

---

## Известные нюансы окружения и сборки

1. **Фиксация версий Tauri под `rustc 1.90.0`:** в `crates/desktop/Cargo.toml` зафиксированы `tauri = "=2.12.7"` и `tauri-build = "=2.7.6"`.
2. **Криптопровайдер `rustls`:** используется `ring` (чистый Rust без CMake/NASM).
3. **Локальный бандл Monaco Editor (`monaco-editor 0.58`):** импортируются только `editor.api`, `editor.worker?worker` и грамматика `languages/definitions/sql/sql`, что исключает внешние CDN-запросы и не раздувает `rust-embed` лишними языковыми воркерами.
4. **TanStack Table v8 (`^8.21.2`):** зафиксирована стабильная ветка v8 (`useReactTable` + `getCoreRowModel`) совместно с `@tanstack/react-virtual` v3 для React 18.
5. **ERD-библиотеки:** `@xyflow/react` v12 (`^12.12.1`), `@dagrejs/dagre` (`^3.1.5`), `html-to-image` (`^1.11.13`).
6. **Файлы для компиляции `rust-embed` и Tauri:** перед `cargo check`/`cargo build` должен существовать каталог `frontend/dist` (`npm run build` в `frontend/`).

---

## Следующие этапы (ожидают подтверждения)
- [ ] Этап 4 — Потоковый экспорт/импорт (CSV/JSON/SQL) и финальная полировка
