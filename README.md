# SchemaForge

**SchemaForge** — быстрый, лёгкий, кросс-СУБД GUI-клиент (Database IDE) для учебных заведений, заменяющий **Microsoft SQL Server Management Studio (SSMS)** и **pgAdmin 4**.

Приложение работает с удалёнными серверами **PostgreSQL** и **Microsoft SQL Server** на **чистом Rust** (без ODBC, `libpq` и OpenSSL) и поставляется в **двух режимах из одной кодовой базы**:

1. **Windows Desktop (`schemaforge.exe`, без прав администратора):** portable `.exe` и/или per-user NSIS-установщик в `%LOCALAPPDATA%` (без UAC), оболочка **Tauri v2** на системном WebView2.
2. **Web / Docker-контейнер:** единый легковесный Linux-образ (~141 МБ, `debian:bookworm-slim`) со встроенным фронтендом (`rust-embed`) для локальной сети учебного заведения.

---

## Статус проекта

| Этап | Описание | Статус |
| --- | --- | --- |
| **Этап 0** | Архитектура, Cargo Workspace, проверка окружения | ✅ Готово |
| **Этап 1** | Ядро `db-core` (PG + MSSQL), `axum`-сервер с изоляцией сессий, Tauri v2, Docker, базовый UI | ✅ Готово |
| **Этап 2** | Обозреватель объектов БД и полноценный потоковый SQL-редактор | ⏳ Запланировано |
| **Этап 3** | Визуальный конструктор таблиц, DDL-превью, ER-диаграмма, Data Grid CRUD | ⏳ Запланировано |
| **Этап 4** | Потоковый экспорт/импорт (CSV / JSON / SQL), история запросов | ⏳ Запланировано |

---

## Основные возможности (Этап 1)

- **Две СУБД на чистом Rust:**
  - **PostgreSQL:** `tokio-postgres` + `tokio-postgres-rustls` (`ring`) + `deadpool-postgres` + `CancelToken`.
  - **Microsoft SQL Server:** `tiberius-ng 0.13` + `tokio-util` (`compat`) + `bb8 0.9` (TLS, `TrustServerCertificate`, SQL-логины; Windows SSPI через `winauth` в Windows Desktop-сборке).
- **Изолированные сессии** (подходит для одновременной работы целой группы студентов в браузере).
- **Без собственной базы аккаунтов и LDAP** — прямой вход по логину/паролю самой СУБД.
- **Конфигурация пресетов (`presets.json`)** с опцией `lockCustomHosts: true`, запрещающей произвольные адреса.
- **SSRF-защита (`ALLOWED_DB_HOSTS`)** с поддержкой IP, CIDR-подсетей, хостнеймов, `*.domain` и async DNS-проверкой.
- **Кнопка «Завершить сессию»** — мгновенно закрывает все пулы подключений текущей сессии, удаляет cookie/storage и возвращает на экран входа.
- **Базовый SQL-раннер** для проверки подключений и типизированного отображения результатов (`NULL`, `bool`, `int`, `bigInt`, `float`, `decimal`, `text`, `bytes`, `uuid`, `date`, `time`, `timestamp`, `json`).
- **Интерфейс:** Русский (по умолчанию) / English (i18n JSON-словари), тёмная и светлая темы, чекбокс «Не сохранять данные на этом ПК» (включён по умолчанию).

---

## Структура репозитория

```text
SchemaForge/
├── Cargo.toml                  # Корневой Cargo Workspace (resolver = "2")
├── Dockerfile                  # Multi-stage: node:22-alpine -> rust:1.90-bookworm -> debian:bookworm-slim
├── docker-compose.yml          # Основной сервис + профиль dev (PostgreSQL 16 + SQL Server 2022)
├── presets.example.json        # Пример конфигурации пресетов серверов
├── ARCHITECTURE.md             # Подробное описание архитектуры, API и безопасности
├── PROGRESS.md                 # Журнал выполненных этапов и результатов проверок
├── crates/
│   ├── db-core/                # Трейт DatabaseDriver, драйверы PG/MSSQL, SecretString, SSRF и экранирование
│   ├── server/                 # Axum 0.8 REST/WS сервер, SessionManager (TTL), presets.json, rust-embed
│   └── desktop/                # Оболочка Tauri v2 (schemaforge.exe, 127.0.0.1:0, NSIS currentUser)
└── frontend/                   # Vite + React 18 + TypeScript + Tailwind CSS + Zustand + i18n (RU/EN)
```

Подробнее об архитектуре, контрактах REST/WebSocket API и модели безопасности см. в [ARCHITECTURE.md](ARCHITECTURE.md), а о статусе и результатах проверок — в [PROGRESS.md](PROGRESS.md).

---

## Безопасность и настройка для учебного класса

### 1. Изоляция сессий
- **Web / Docker-режим:** каждый браузер получает изолированную сессию по 256-битному случайному токену в cookie `sf_session` (`HttpOnly; SameSite=Lax; Path=/`, при `COOKIE_SECURE=true` — ещё и `Secure`). Пулы подключений хранятся только в памяти сервера и автоматически закрываются по истечении `SESSION_TTL_SECS` (фоновая очистка каждые 60 секунд). Один студент не может видеть, опрашивать или удалять подключения другого.
- **Desktop-режим (Tauri v2):** локальный `axum` слушает `127.0.0.1:0` на случайном порту. При каждом запуске генерируется одноразовый 256-битный `desktop_token`, передаваемый во фронтенд только через IPC-команду `get_desktop_config`. Все запросы к `/api/*` (кроме `/api/health`) проверяют заголовок `X-SchemaForge-Token` за константное время; сессия передаётся через `Authorization: Bearer <session_token>`.

### 2. Конфигурация пресетов `presets.json`
Файл читается:
- в **Docker / Web-режиме** — по пути из переменной окружения `PRESETS_PATH` (по умолчанию `presets.json`);
- в **Desktop-режиме** — рядом с `schemaforge.exe` (если отсутствует — резервно проверяется `PRESETS_PATH`).

Пример (`presets.example.json`):
```json
{
  "lockCustomHosts": false,
  "servers": [
    {
      "id": "college-mssql",
      "name": "Учебный SQL Server",
      "engine": "mssql",
      "host": "127.0.0.1",
      "port": 1433,
      "trustServerCertificate": true
    },
    {
      "id": "college-pg",
      "name": "Учебный PostgreSQL",
      "engine": "postgres",
      "host": "127.0.0.1",
      "port": 5432,
      "sslMode": "prefer"
    }
  ]
}
```

Если указать `"lockCustomHosts": true`, пользователь сможет выбирать только серверы из списка и вводить логин, пароль и имя БД. Бэкенд принудительно игнорирует переданные клиентом `host`/`port`/`engine`/`sslMode`/`trustServerCertificate` и отклоняет попытки указать произвольный сервер кодом `403 CUSTOM_HOSTS_LOCKED`.

### 3. SSRF-защита (`ALLOWED_DB_HOSTS`)
Список разрешённых хостов, IP, CIDR-подсетей или wildcard-доменов через запятую. Если переменная пуста — ограничений нет.

Пример:
```env
ALLOWED_DB_HOSTS=10.20.0.0/16,sql-01.college.local,*.lab.local
```
- Запросы к неразрешённым IP/хостам отклоняются **до** открытия TCP-соединения (`403 HOST_NOT_ALLOWED`).
- Если в правилах есть IP/CIDR, а пользователь передал доменное имя, выполняется DNS-резолв и **каждый** возвращённый адрес обязан входить в allowlist (защита от DNS rebinding и cloud metadata `169.254.169.254`).

### 4. Прочие меры защиты
- Пароли обёрнуты в `SecretString` (зануляются в памяти при удалении, скрыты в `Debug`, не имеют `Serialize` и никогда не попадают в логи).
- Чекбокс **«Не сохранять данные на этом ПК»** включён по умолчанию (не пишет метаданные последних серверов в `localStorage`; пароли **никогда** не сохраняются ни в каком режиме).
- Строгое экранирование идентификаторов (`"ident"` с удвоением `"` для PostgreSQL, `[ident]` с удвоением `]` для SQL Server; запрет пустых имён и `\0`).
- Строгий CORS (без wildcard `*` вместе с `allow_credentials(true)`).
- Docker-контейнер запускается от непривилегированного пользователя `schemaforge` (UID `10001`).

---

## Переменные окружения

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `BIND_ADDR` | `0.0.0.0:8080` | Адрес и порт HTTP-сервера |
| `PRESETS_PATH` | `presets.json` (`/app/presets.json` в Docker) | Путь к JSON-файлу пресетов серверов |
| `ALLOWED_DB_HOSTS` | *(пусто)* | SSRF allowlist (IP, CIDR, hostname, `*.domain` через запятую) |
| `SESSION_TTL_SECS` | `3600` | Время жизни неактивной сессии в секундах |
| `COOKIE_SECURE` | `false` | Установить флаг `Secure` на cookie `sf_session` (включить за HTTPS-прокси) |
| `CORS_ORIGINS` | *(пусто)* | Явный список разрешённых origin через запятую (wildcard `*` игнорируется) |
| `RUST_LOG` | `info` | Уровень логирования (`tracing_subscriber::EnvFilter`) |

---

## Требования к окружению для сборки

| Инструмент | Версия | Примечание |
| --- | --- | --- |
| **Rust / Cargo** | `>= 1.90.0` | `tauri = "=2.12.7"` и `tauri-build = "=2.7.6"` зафиксированы под `rustc 1.90` |
| **Node.js / npm** | `>= 20` (проверено на `22.12.0`) | Сборка фронтенда (`frontend/`) |
| **Docker / Compose** | Docker `28+`, Compose v2 | Для контейнерной сборки и тестового окружения |
| **Tauri CLI** | `2.x` (`cargo install tauri-cli`) | Только для сборки Desktop `.exe` / NSIS-установщика |
| **WebView2 Runtime** | Встроен в Windows 10/11 | Системный движок для Windows Desktop-режима |

> Системные библиотеки `libpq`, ODBC-драйверы, OpenSSL, CMake и NASM **не требуются** — TLS реализован на `rustls` + `ring`, драйверы СУБД — чистый Rust.

---

## Запуск и сборка

### Вариант 1: Docker Compose (сеть учебного заведения / продакшн)

1. Скопируйте пример пресетов и настройте адреса серверов:
   ```bash
   cp presets.example.json presets.json
   ```
   При необходимости отредактируйте `volumes` в [docker-compose.yml](docker-compose.yml) (замените `./presets.example.json` на `./presets.json`).

2. Соберите и запустите контейнер:
   ```bash
   docker compose up -d --build
   ```
   С ограничением разрешённых хостов (PowerShell):
   ```powershell
   $env:ALLOWED_DB_HOSTS="10.20.0.0/16,*.college.local"
   docker compose up -d --build
   ```
   Или (Bash):
   ```bash
   ALLOWED_DB_HOSTS="10.20.0.0/16,*.college.local" docker compose up -d --build
   ```

3. Откройте `http://localhost:8080` в браузере (или `http://<IP-сервера>:8080` из локальной сети).

4. Прямая сборка и запуск без Compose:
   ```bash
   docker build -t schemaforge:latest .
   docker run -d --name schemaforge \
     -p 8080:8080 \
     -e PRESETS_PATH=/app/presets.json \
     -e ALLOWED_DB_HOSTS="" \
     -v "$(pwd)/presets.example.json:/app/presets.json:ro" \
     schemaforge:latest
   ```
   *(В PowerShell вместо `$(pwd)` используйте `${PWD}`.)*

5. Остановка:
   ```bash
   docker compose down
   ```

> **Замечание по Linux Docker-сборке:** в [Dockerfile](Dockerfile) на этапе сборки удаляется `"crates/desktop",` из `Cargo.toml`, поэтому образ не тянет WebKit2GTK/GTK. Итоговый runtime-образ на `debian:bookworm-slim` весит **~141 МБ**.

---

### Вариант 2: Docker Compose с тестовыми СУБД (`dev`-профиль)

В [docker-compose.yml](docker-compose.yml) предусмотрен профиль `dev` с тестовыми контейнерами **PostgreSQL 16** и **SQL Server 2022**:

```bash
# Запустить SchemaForge + PostgreSQL + SQL Server
docker compose --profile dev up -d --build

# Или только SchemaForge + PostgreSQL (без загрузки образа SQL Server)
docker compose --profile dev up -d --build schemaforge postgres-dev
```

Учётные данные тестовых контейнеров:

| Сервис | Хост из контейнера `schemaforge` | Хост с ПК / Desktop | Порт | БД | Логин | Пароль |
| --- | --- | --- | --- | --- | --- | --- |
| `postgres-dev` | `postgres-dev` | `127.0.0.1` | `5432` | `college_db` | `student` | `student_pass` |
| `mssql-dev` | `mssql-dev` | `127.0.0.1` | `1433` | `master` | `sa` | `Student_Pass123!` |

> **Важно про адреса внутри Docker:**
> - Когда вы подключаетесь из браузера к `schemaforge` в контейнере, адрес `127.0.0.1` означает **сам контейнер `schemaforge`**, а не ваш компьютер. Для тестовых контейнеров в той же сети Compose указывайте имена сервисов `postgres-dev` / `mssql-dev` (или включите `trustServerCertificate` для MSSQL и `sslMode: "prefer"` / `"disable"` для PostgreSQL).
> - Для подключения из контейнера к СУБД на хост-машине используйте `host.docker.internal` (Windows/macOS Docker Desktop).
> - При запуске **Windows Desktop (`schemaforge.exe`)** или локального `cargo run -p schemaforge-server` используйте `127.0.0.1`.

Остановка тестового стека:
```bash
docker compose --profile dev down
```

---

### Вариант 3: Локальная разработка (Web + Vite HMR)

Запустите бэкенд и фронтенд в двух терминалах:

1. **Терминал 1 — Rust backend (`http://127.0.0.1:8080`):**
   ```bash
   # Требуется существующий frontend/dist для rust-embed (достаточно выполнить один раз)
   cd frontend && npm install && npm run build && cd ..

   # Запуск сервера (в debug-режиме CORS автоматически разрешает http://localhost:5173)
   cargo run -p schemaforge-server
   ```

2. **Терминал 2 — Vite dev-сервер с прокси `/api` (`http://localhost:5173`):**
   ```bash
   cd frontend
   npm run dev
   ```

---

### Вариант 4: Standalone веб-бинарник (один файл с вшитым UI)

```bash
cd frontend
npm ci
npm run build
cd ..

cargo build --release -p schemaforge-server --bin schemaforge-server
```

Запуск (бинарник содержит весь собранный UI внутри через `rust-embed`):
```powershell
$env:BIND_ADDR="0.0.0.0:8080"
$env:PRESETS_PATH=".\presets.example.json"
.\target\release\schemaforge-server.exe
```

---

### Вариант 5: Windows Desktop (Tauri v2, без прав администратора)

1. **Режим разработки (окно WebView2 + HMR):**
   ```bash
   cd frontend && npm install && cd ..
   cd crates/desktop
   cargo tauri dev
   ```

2. **Portable `.exe` (без установки и прав админа):**
   ```bash
   cd frontend && npm ci && npm run build && cd ..
   cargo build --release -p schemaforge-desktop --bin schemaforge
   ```
   Готовый файл: `target/release/schemaforge.exe`. Положите `presets.json` рядом с `schemaforge.exe` при необходимости.

3. **Per-user NSIS-установщик (без UAC, в `%LOCALAPPDATA%`):**
   ```bash
   cd crates/desktop
   cargo tauri build --bundles nsis
   ```
   Настройки в [crates/desktop/tauri.conf.json](crates/desktop/tauri.conf.json): `installMode: "currentUser"`, языки установщика `Russian` / `English`, готовый установщик появится в `target/release/bundle/nsis/`.

---

## Проверка и тестирование

```bash
# 1. Сборка и проверка типов фронтенда
cd frontend && npm run build && cd ..

# 2. Проверка компиляции всего Rust workspace (db-core, server, desktop)
cargo check --workspace

# 3. Unit- и интеграционные тесты (экранирование SQL-инъекций, ALLOWED_DB_HOSTS, изоляция сессий, lockCustomHosts, desktop token)
cargo test --workspace

# 4. Строгий линтинг
cargo clippy --workspace --all-targets -- -D warnings
```

---

## Основные API-эндпоинты (Этап 1)

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/health` | Состояние сервера, версия, режим (`web` / `desktop`) |
| `GET` | `/api/presets` | Список пресетов, `lockCustomHosts`, `allowlistActive` |
| `GET` | `/api/session` | Статус текущей изолированной сессии |
| `POST` | `/api/session/logout` | Закрыть все пулы сессии и сбросить cookie |
| `POST` | `/api/connections/test` | Проверка подключения без сохранения в сессию |
| `POST` | `/api/connections` | Создание подключения в изолированной сессии |
| `GET` | `/api/connections` | Список подключений только текущей сессии |
| `DELETE` | `/api/connections/{id}` | Закрыть пул и удалить подключение |
| `POST` | `/api/connections/{id}/query` | Выполнить SQL-запрос (`maxRows`, `timeoutMs`, `queryId`) |
| `POST` | `/api/connections/{id}/cancel` | Отменить активный запрос по `queryId` |
| `GET` | `/api/ws` | WebSocket-каркас (ping/pong) под потоковые операции Этапов 2–4 |
