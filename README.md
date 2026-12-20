# SchemaForge

**SchemaForge** — кросс-СУБД GUI-клиент (Database IDE) для учебных заведений, заменяющий **Microsoft SQL Server Management Studio (SSMS)** и **pgAdmin 4**.

Работает с **PostgreSQL** и **Microsoft SQL Server** на **чистом Rust** (без ODBC, `libpq` и OpenSSL) и поставляется в **двух режимах из одной кодовой базы**:

1. **Windows Desktop (`schemaforge.exe`, без прав администратора):** portable `.exe` или per-user NSIS-установщик в `%LOCALAPPDATA%` (без UAC) на базе **Tauri v2** и системного WebView2.
2. **Web / Docker-контейнер:** единый Linux-образ (`debian:bookworm-slim`) со встроенным фронтендом (`rust-embed`) для локальной сети учебного заведения.

---

## Статус проекта

| Этап | Описание | Статус |
| --- | --- | --- |
| **Этап 0** | Архитектура, Cargo Workspace, проверка окружения | ✅ Готово |
| **Этап 1** | Ядро `db-core` (PG + MSSQL), `axum`-сервер с изоляцией сессий, Tauri v2, Docker | ✅ Готово |
| **Этап 2** | Обозреватель объектов, SQL IDE (Monaco), редактируемый Data Grid | ✅ Готово |
| **Этап 3** | Конструктор таблиц, DDL Diff-движок, интерактивные ER-диаграммы | ✅ Готово |
| **Этап 4** | Потоковый экспорт/импорт (SQL/CSV/JSON/XLSX), запуск `.sql`-скриптов, Администрирование и Activity Monitor | ✅ Готово |

---

## Основные возможности

- **Две СУБД на чистом Rust:** PostgreSQL (`tokio-postgres` + `rustls`/`ring` + `deadpool-postgres`) и SQL Server (`tiberius-ng` + `bb8`, SQL-логины; SSPI/`winauth` в Windows Desktop).
- **Обозреватель объектов (Object Explorer):** ленивое дерево (Подключения → БД → Схемы → Таблицы [Колонки, Ключи/ограничения, Индексы, Триггеры], Представления, Процедуры/Функции), поиск, контекстное меню ПКМ и генерация SQL-шаблонов.
- **SQL IDE на Monaco Editor:** 100% локальный бандл (без CDN), вкладки с привязкой к БД, автодополнение, парсер батчей (`GO` / `$$`), отмена запроса на сервере, маркеры ошибок, история сессии, виртуализированные таблицы результатов и дерево `EXPLAIN` / `SHOWPLAN_XML`.
- **Редактируемый Data Grid:** виртуализация строк и колонок (`@tanstack/react-table` v8 + `@tanstack/react-virtual` v3), пагинация, сортировка, фильтры, инлайн-редактирование, различие `NULL` и `""`, редактор длинных значений/JSON, dry-run SQL-превью и транзакционное применение правок.
- **Конструктор таблиц и DDL Diff-движок:** визуальное создание/изменение таблиц (колонки, типы, FK, индексы, `CHECK`/`UNIQUE`, комментарии), безопасный 5-фазный diff, предупреждения о деструктивных операциях и атомарное применение в транзакции.
- **Интерактивный ERD-редактор (`@xyflow/react`):** загрузка схемы, автораскладка `dagre` (`LR`/`TB`), drag-and-drop создание FK, редактирование таблиц с холста, сохранение/загрузка `.json`, экспорт в PNG, SVG и полный SQL DDL.
- **Потоковый экспорт:** выгрузка таблицы, всей схемы или результата SQL-запроса без буферизации в RAM — **SQL** (DDL / Data / DDL+Data с топологической сортировкой FK), **CSV** (`;`/`,`, заголовки, **UTF-8 с BOM** по умолчанию), **JSON / NDJSON**, **XLSX** (`rust_xlsxwriter`).
- **4-шаговый мастер импорта и запуск `.sql`-дампов:** импорт CSV (UTF-8 / Windows-1251), JSON/NDJSON и XLSX (`calamine`) с предпросмотром первых 20 строк, автотипами, маппингом или созданием новой таблицы и транзакционной пакетной вставкой с отчётом по строкам; пошаговое выполнение внешних `.sql`-скриптов с логом батчей.
- **Администрирование и Activity Monitor:** создание и удаление БД (с подтверждением ввода имени), роли/логины, `GRANT`/`REVOKE` с предпросмотром SQL, просмотр текущих сессий (`pg_stat_activity` / `sys.dm_exec_sessions`), автообновление, отмена запроса и завершение соединения.
- **Безопасность учебного класса:** изолированные сессии (`HttpOnly` cookie в Web, `X-SchemaForge-Token` + `Bearer` в Desktop), `presets.json` (`lockCustomHosts`), SSRF-фильтр `ALLOWED_DB_HOSTS`, `SecretString` (пароли не логируются и не сохраняются), интерфейс RU/EN и тёмная/светлая темы.

---

## Быстрый старт

Подробная инструкция по сборке, настройке `presets.json`, `ALLOWED_DB_HOSTS`, dev-контейнерам и решению частых проблем находится в **[BUILD.md](BUILD.md)**.

### Docker (Web-режим)

```powershell
docker compose up -d --build --force-recreate
```

Откройте в браузере `http://localhost:8080` (не `http://0.0.0.0:8080`).

### Windows Desktop — Portable `.exe` (PowerShell 5.1)

```powershell
npm --prefix frontend run build
cargo build --release -p schemaforge-desktop --bin schemaforge --features tauri/custom-protocol
.\target\release\schemaforge.exe
```

### Windows Desktop — Per-user NSIS-установщик (без прав админа)

```powershell
cd crates\desktop
cargo tauri build
```

Готовый установщик: `target\release\bundle\nsis\SchemaForge_0.1.0_x64-setup.exe`.

---

## Структура репозитория

```text
SchemaForge/
├── Cargo.toml                  # Корневой Cargo Workspace (resolver = "2")
├── Dockerfile                  # Multi-stage сборка: node:22-alpine -> rust:1.90-bookworm -> debian:bookworm-slim
├── docker-compose.yml          # Сервис schemaforge + профиль dev (PostgreSQL 16 + SQL Server 2022)
├── presets.example.json        # Пример конфигурации пресетов серверов
├── ARCHITECTURE.md             # Архитектура, контракты и модель безопасности
├── BUILD.md                    # Подробная инструкция по сборке (Windows/Docker) и Troubleshooting
├── PROGRESS.md                 # Журнал выполненных этапов и результатов проверок
├── crates/
│   ├── db-core/                # Драйверы PG/MSSQL, SQL/DDL/Transfer/Admin модули, безопасность
│   ├── server/                 # Axum 0.8 REST/WS сервер, изоляция сессий, uploads, rust-embed
│   └── desktop/                # Оболочка Tauri v2 (schemaforge.exe, NSIS currentUser)
└── frontend/                   # Vite + React 18 + TypeScript + Tailwind CSS + Zustand + i18n (RU/EN)
```

Подробнее: [ARCHITECTURE.md](ARCHITECTURE.md) • [BUILD.md](BUILD.md) • [PROGRESS.md](PROGRESS.md).

---

## API-эндпоинты (`crates/server`)

| Группа | Метод | Путь | Назначение |
| --- | --- | --- | --- |
| Система | `GET` | `/api/health` | Статус сервера, версия, режим (`web` / `desktop`) |
| | `GET` | `/api/presets` | Пресеты из `presets.json`, `lockCustomHosts`, `allowlistActive` |
| | `GET` | `/api/session` | Метаданные текущей изолированной сессии |
| | `POST` | `/api/session/logout` | Закрыть пулы сессии, удалить временные загрузки и cookie |
| | `GET` | `/api/ws` | Аутентифицированный WebSocket-каркас |
| Подключения | `POST` | `/api/connections/test` | Проверка подключения с учётом политик безопасности |
| | `GET / POST` | `/api/connections` | Список / создание подключений текущей сессии |
| | `DELETE` | `/api/connections/{id}` | Закрыть пул и удалить подключение |
| SQL | `POST` | `/api/connections/{id}/query` | Выполнение SQL с батч-парсером (`GO` / `$$`) и отменой |
| | `POST` | `/api/connections/{id}/cancel` | Отмена запроса конкретного подключения по `queryId` |
| | `POST` | `/api/query/cancel` | Глобальная отмена активного запроса в сессии |
| | `POST` | `/api/connections/{id}/explain` | План выполнения (`EXPLAIN` / `SHOWPLAN_XML`) |
| Метаданные | `GET` | `/api/connections/{id}/databases` | Список баз данных |
| | `GET` | `/api/connections/{id}/schemas` | Список схем выбранной БД |
| | `GET` | `/api/connections/{id}/schemas/{schema}/tables` | Список таблиц схемы |
| | `GET` | `/api/connections/{id}/schemas/{schema}/tables/{table}` | Колонки, PK/FK, индексы, ограничения, триггеры, комментарии |
| | `GET` | `/api/connections/{id}/schemas/{schema}/views` | Список представлений |
| | `GET` | `/api/connections/{id}/schemas/{schema}/routines` | Список функций и процедур |
| | `POST` | `/api/connections/{id}/scripts/generate` | Генерация шаблонов `CREATE`/`SELECT`/`INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/`DROP` |
| Data Grid | `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/query` | Постраничная выборка с сортировкой и фильтрами |
| | `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/preview` | Dry-run предпросмотр SQL-транзакции правок |
| | `POST` | `/api/connections/{id}/schemas/{schema}/tables/{table}/rows/apply` | Атомарное применение правок в транзакции |
| DDL и ERD | `POST` | `/api/ddl/preview` (и `/api/connections/{id}/ddl/preview`) | Расчёт DDL diff и предупреждений |
| | `POST` | `/api/ddl/apply` (и `/api/connections/{id}/ddl/apply`) | Выполнение DDL в транзакции с возвратом метаданных |
| | `GET` | `/api/connections/{id}/schemas/{schema}/erd` | Граф таблиц и FK схемы для ERD |
| Экспорт / Импорт | `POST` | `/api/connections/{id}/export` | Потоковая выгрузка в `SQL` / `CSV` / `JSON` / `NDJSON` / `XLSX` |
| | `POST` | `/api/connections/{id}/import/preview` | Загрузка файла (до 100 МБ), предпросмотр 20 строк и автотипы |
| | `POST` | `/api/connections/{id}/import/repreview` | Повторный разбор при смене кодировки/разделителя/листа |
| | `POST` | `/api/connections/{id}/import/execute` | Транзакционная пакетная вставка с NDJSON-прогрессом |
| | `POST` | `/api/connections/{id}/scripts/execute` | Пошаговое выполнение `.sql`-скрипта/дампа |
| Администрирование | `POST` | `/api/connections/{id}/admin/databases` (`/preview`, `/drop`, `/drop/preview`) | Создание и удаление БД (с подтверждением имени) |
| | `GET / POST` | `/api/connections/{id}/admin/roles` (`/preview`, `/drop`, `/drop/preview`) | Роли/логины и SQL-превью с маскированием паролей |
| | `GET / POST` | `/api/connections/{id}/admin/permissions` (`/preview`) | Просмотр, превью и применение `GRANT` / `REVOKE` |
| | `GET / POST` | `/api/connections/{id}/admin/activity` (`/{pid}/cancel`, `/{pid}/terminate`) | Монитор активности, отмена запроса и завершение сессии |

---

## Проверка кода (PowerShell 5.1)

```powershell
npm --prefix frontend run build
cargo check --workspace
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```
