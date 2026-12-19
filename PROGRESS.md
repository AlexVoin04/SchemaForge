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
- [x] `frontend/`: Vite + React 18 + TS + Tailwind CSS + Zustand, i18n RU/EN JSON-словари, тёмная/светлая темы, `ConnectionScreen` (пресеты, `lockCustomHosts`, ручной ввод, тест связи, флаг «Не сохранять данные на этом ПК»), `WorkspaceShell` (шапка с кнопкой «Завершить сессию», заглушки панелей Этапов 2–4, базовый запуск SQL)
- [x] `crates/desktop`: Tauri v2 (`schemaforge.exe`, локальный `axum` на `127.0.0.1:0` + одноразовый токен через `get_desktop_config`, конфигурация NSIS `currentUser` и portable-режим, сгенерированные PNG/ICO иконки)
- [x] `Dockerfile` (multi-stage), `docker-compose.yml` (основной сервис + профиль `dev` с `postgres-dev` и `mssql-dev`), `presets.example.json`, `.dockerignore`
- [x] Все проверки пройдены без ошибок и предупреждений

---

## Реализованные эндпоинты (Этап 1)

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/health` | Статус сервера, версия, режим (`web` / `desktop`) |
| `GET` | `/api/presets` | Пресеты из `presets.json`, `lockCustomHosts`, `allowlistActive` |
| `GET` | `/api/session` | Сводка текущей изолированной сессии |
| `POST` | `/api/session/logout` | Закрытие всех пулов текущей сессии и очистка cookie `sf_session` |
| `POST` | `/api/connections/test` | Проверка подключения с учётом `lockCustomHosts` и `ALLOWED_DB_HOSTS` |
| `POST` | `/api/connections` | Создание подключения в изолированной сессии (cookie в Web / Bearer token в Desktop) |
| `GET` | `/api/connections` | Список подключений только текущей сессии (без паролей) |
| `DELETE` | `/api/connections/{id}` | Закрытие пула и удаление подключения текущей сессии |
| `POST` | `/api/connections/{id}/query` | Выполнение SQL-запроса (`maxRows`, `timeoutMs`, `queryId`) |
| `POST` | `/api/connections/{id}/cancel` | Отмена активного запроса по `queryId` |
| `GET` | `/api/ws` | Аутентифицированный WebSocket-каркас (ping/pong) под Этапы 2–4 |

---

## Ключевые файлы Этапа 0–1

- Корень: `Cargo.toml`, `.gitignore`, `.dockerignore`, `README.md`, `ARCHITECTURE.md`, `PROGRESS.md`, `Dockerfile`, `docker-compose.yml`, `presets.example.json`
- `crates/db-core/`: `Cargo.toml`, `src/lib.rs`, `src/error.rs`, `src/models.rs`, `src/driver.rs`, `src/security/{mod,identifier,host_allowlist}.rs`, `src/drivers/{mod,postgres,mssql}.rs`
- `crates/server/`: `Cargo.toml`, `src/lib.rs`, `src/main.rs`, `src/config.rs`, `src/error.rs`, `src/session.rs`, `src/auth.rs`, `src/static_files.rs`, `src/routes/{mod,presets,session,connections,ws}.rs`
- `crates/desktop/`: `Cargo.toml`, `build.rs`, `tauri.conf.json`, `capabilities/default.json`, `icons/*`, `src/main.rs`
- `frontend/`: `package.json`, `vite.config.ts`, `tsconfig.json`, `tailwind.config.js`, `postcss.config.js`, `index.html`, `src/{main,App,index}.{tsx,css}`, `src/types/api.ts`, `src/i18n/{ru.json,en.json,index.ts}`, `src/api/client.ts`, `src/store/useAppStore.ts`, `src/components/{ConnectionScreen,WorkspaceShell}.tsx`

---

## Результаты проверок (Этап 1)

| Команда | Результат |
| --- | --- |
| `frontend: npm run build` (`tsc --noEmit && vite build`) | ✅ exit 0, 1590 модулей собрано за 2.96s (`dist/index.html`, `dist/assets/index-*.css`, `dist/assets/index-*.js`) |
| `cargo check --workspace` | ✅ exit 0, 0 предупреждений (`db-core`, `server`, `desktop`) |
| `cargo test --workspace` | ✅ exit 0 — **20 passed, 0 failed** (`schemaforge-db-core`: 11/11, `schemaforge-server`: 9/9, `schemaforge-desktop`: 0/0, doc-tests: 0/0) |
| `cargo clippy --workspace --all-targets -- -D warnings` | ✅ exit 0, 0 предупреждений |
| `docker compose build schemaforge` | ✅ exit 0, образ `schemaforge-schemaforge:latest` (**141 MB**) на `debian:bookworm-slim` |
| Docker E2E (`schemaforge` + `postgres-dev` PG 16.16) | ✅ 10/10 проверок пройдено (`GET /`, `rust-embed` assets + `Cache-Control`, SPA fallback, `/api/unknown` → `404`, `/api/health`, `/api/presets`, `connections/test`, `connections` + cookie flags, изоляция сессий `401`, live SQL-запрос, `logout` `Max-Age=0`, проверка отсутствия пароля в логах) |
| Документация `README.md` | ✅ создан с инструкциями по всем режимам запуска и сборки |

---

## Известные нюансы окружения и сборки

1. **Фиксация версий Tauri под `rustc 1.90.0`:** latest `tauri@2.13.1` и `tauri-build@2.8.1` требуют `rustc 1.92`, поэтому в `crates/desktop/Cargo.toml` зафиксированы `tauri = "=2.12.7"` и `tauri-build = "=2.7.6"`.
2. **Криптопровайдер `rustls`:** намеренно используется `ring` (вместо `aws-lc-rs`, чтобы избежать CMake/NASM при кроссплатформенной сборке на Windows MSVC и Linux Docker). Предупреждение о deprecated `rustls::crypto::ring::default_provider()` точечно подавлено в `crates/db-core/src/lib.rs` (`ring_crypto_provider()`).
3. **Axum 0.8 и `nest("/api", ...)`:** внутри вложенного роутера Axum срезает префикс `/api`, поэтому `desktop_token_middleware` в `crates/server/src/auth.rs` проверяет оба пути (`"/health"` и `"/api/health"`).
4. **Сборка Docker-образа без GUI-зависимостей:** в `Dockerfile` на этапе сборки `schemaforge-server` строка `"crates/desktop",` удаляется из `Cargo.toml`, чтобы Linux-образ не тянул WebKit2GTK / GTK.
5. **Windows SSPI (`winauth`):** фича `winauth` для `tiberius-ng 0.13` включается только под `[target.'cfg(windows)'.dependencies]`; в Linux/Docker-режиме SSPI-режимы корректно возвращают `DbError::Unsupported`.
6. **Файлы для компиляции `rust-embed` и Tauri:** перед `cargo check`/`cargo build` должен существовать каталог `frontend/dist` (`npm run build` в `frontend/`).

---

## Следующие этапы (ожидают подтверждения)
- [ ] Этап 2 — Обозреватель объектов БД и потоковый SQL-редактор
- [ ] Этап 3 — Визуальный конструктор таблиц, DDL-превью, ER-диаграмма и Data Grid CRUD
- [ ] Этап 4 — Потоковый экспорт/импорт (CSV/JSON/SQL), история запросов и финальная полировка
