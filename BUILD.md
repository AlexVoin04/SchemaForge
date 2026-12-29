# Руководство по сборке и развёртыванию SchemaForge

**SchemaForge** — кросс-СУБД клиент (PostgreSQL и Microsoft SQL Server) на чистом Rust + React/TypeScript, не требующий установки ODBC-драйверов, `libpq` или OpenSSL. Из одной кодовой базы собираются:

1. **Windows Desktop (`.exe` без прав администратора):**
   - **Portable-версия** (`schemaforge.exe`) — единый автономный файл со встроенным фронтендом;
   - **Per-user NSIS-установщик** (`installMode: "currentUser"`) — ставится в `%LOCALAPPDATA%` без UAC и прав администратора.
2. **Web / Docker-образ** (`debian:bookworm-slim`) — единый контейнер для локальной сети учебного заведения с изолированными браузерными сессиями.

> Все команды для Windows ниже написаны **строго под Windows PowerShell 5.1** (без оператора `&&`, каждая команда с новой строки).

---

## 1. Требования к окружению сборки

| Инструмент | Минимальная версия | Назначение |
| --- | --- | --- |
| Rust (`rustup`, `cargo`, `rustc`) | `1.90.0+` | Сборка `db-core`, `server`, `desktop` |
| Node.js + `npm` | `20+` (проверено на `22.12`) | Сборка фронтенда (Vite + React + локальный Monaco) |
| Visual Studio Build Tools (Windows) | MSVC C++ Build Tools | Линковка нативных Windows-бинарников |
| `cargo-tauri` (для NSIS / `tauri build`) | `2.x` | Генерация NSIS-установщика |
| Microsoft Edge WebView2 Runtime | встроен в Windows 10/11 | Системный рендеринг окна Tauri |
| Docker Desktop / Docker Engine | `24+` | Сборка контейнера и запуск тестовых СУБД |

> **Важно:** `crates/server` встраивает каталог `frontend/dist` через `rust-embed`, поэтому перед любой Rust-сборкой сначала должен существовать актуальный `frontend/dist`.

---

## 2. Сборка для Windows (`.exe` без прав администратора)

### 2.1 Шаг 1 — Сборка фронтенда (100% локальный бандл без CDN)

```powershell
cd frontend
npm ci
npm run build
cd ..
```

---

### 2.2 Вариант A — Portable `.exe` (`schemaforge.exe`)

Для автономной portable-сборки **обязательно** передайте фичу `tauri/custom-protocol` (или используйте `cargo tauri build --no-bundle` из `crates\desktop`):

```powershell
cargo build --release -p schemaforge-desktop --bin schemaforge --features tauri/custom-protocol
```

Альтернатива через Tauri CLI (автоматически включает `custom-protocol` и запускает `beforeBuildCommand`):

```powershell
cd crates\desktop
cargo tauri build --no-bundle
```

> **⚠️ Важно:** обычный `cargo build --release -p schemaforge-desktop --bin schemaforge` **без** `--features tauri/custom-protocol` собирает dev-обёртку, которая пытается подключиться к `http://localhost:5173` и при запуске выдаёт **`ERR_CONNECTION_REFUSED`**.

**Готовый файл:**
```text
target\release\schemaforge.exe
```

При необходимости положите файл `presets.json` рядом с `schemaforge.exe` (на основе `presets.example.json`) — приложение автоматически подхватит его при старте.

> **Примечание (PostgreSQL):** в `schemaforge.exe` политика автоматической изоляции новых баз данных `PG_AUTO_REVOKE_PUBLIC_CONNECT` по умолчанию имеет значение `all` (выполняется `REVOKE CONNECT ON DATABASE ... FROM PUBLIC` после `CREATE DATABASE`). При необходимости значение (`all` / `non_superuser` / `off`) задаётся через переменную окружения Windows — файл `.env` относится только к Docker Compose.

---

### 2.3 Вариант B — Per-user NSIS-установщик (без UAC и прав администратора)

В [crates/desktop/tauri.conf.json](crates/desktop/tauri.conf.json) настроены:
- `"identifier": "edu.schemaforge.ide"`;
- `"bundle.targets": ["nsis"]`;
- `"bundle.windows.nsis.installMode": "currentUser"` — установка в `%LOCALAPPDATA%\SchemaForge` с ярлыками только в `HKCU` (без запроса UAC);
- `"bundle.windows.webviewInstallMode": { "type": "skip" }` — не запускает системный бутстраппер WebView2, требующий прав администратора.

Выполните сборку (если `tauri-cli` ещё не установлен, сначала выполните `cargo install tauri-cli --version "^2.9"`):

```powershell
cd crates\desktop
cargo tauri build
```

**Готовый установщик:**
```text
target\release\bundle\nsis\SchemaForge_0.3.0_x64-setup.exe
```

---

### 2.4 Проверка работы без прав администратора

1. На иконках `SchemaForge_0.3.0_x64-setup.exe` и `schemaforge.exe` не должно быть значка щита UAC.
2. Под обычной учётной записью Windows (Standard User) установщик ставится в `%LOCALAPPDATA%\SchemaForge` без запроса пароля администратора.
3. Локальный API-сервер привязывается к `127.0.0.1:0` (не открывает внешний порт и не требует правил Windows Firewall / `urlacl`).
4. Доступ к локальному API защищён одноразовым 256-битным токеном `X-SchemaForge-Token`.
5. По умолчанию включён флаг **«Не сохранять данные на этом ПК»**; пароли никогда не пишутся на диск.

### 2.5 Где хранится `presets.json` в Desktop и Web / Docker

SchemaForge поддерживает добавление, редактирование, удаление, импорт и экспорт серверов прямо из интерфейса экрана подключения (пароли **никогда** не сохраняются, не принимаются и не экспортируются — сохраняется только необязательный `defaultUsername`):

| Сценарий запуска | Откуда читаются серверы | Куда сохраняются изменения из UI |
| --- | --- | --- |
| **Windows Portable** (папка пользователя / флешка с правом записи) | `<папка_с_exe>\presets.json` | Автоматически создаётся и обновляется **`<папка_с_exe>\presets.json`** при первом добавлении или импорте |
| **Windows NSIS (`currentUser`)** | `%LOCALAPPDATA%\SchemaForge\presets.json` | Автоматически создаётся и обновляется **`%LOCALAPPDATA%\SchemaForge\presets.json`** |
| **Общий компьютерный класс** (`PRESETS_PATH` или папка с `schemaforge.exe` только на чтение) | Серверы из `PRESETS_PATH` / read-only `presets.json` помечаются как системные (`editable: false`, значок замка) | Личные серверы пользователя сохраняются в **`%LOCALAPPDATA%\SchemaForge\user-presets.json`** (на Linux/macOS — `~/.config/SchemaForge/user-presets.json`) и объединяются при выдаче |
| **Web / Docker** (`mode: "web"`) | Общие серверы из смонтированного `/app/presets.json` (`:ro`, только чтение; сервер никогда не пишет на диск) | Если `lockCustomHosts: false`, личные серверы хранятся в браузере (`localStorage`, либо только в `sessionStorage` при включённом «Не сохранять данные на этом ПК»). Перенос между ПК — через **«Экспорт» / «Импорт» `.json`** (например, на флешке) |

> **Безопасность:** если в системном `presets.json` задано `"lockCustomHosts": true`, редактирование, добавление и импорт серверов полностью блокируются (`403 CUSTOM_HOSTS_LOCKED`), а пользовательские файлы `user-presets.json` не могут обойти ограничение.

---

## 3. Сборка и запуск Docker-образа

### 3.1 Настройка через `.env` (переключение между GHCR и локальной сборкой)

В корне репозитория лежит шаблон [`.env.example`](.env.example). Скопируйте его в `.env` (файл `.env` добавлен в `.gitignore` и `.dockerignore` и не попадает в Git или Docker-образ):

```powershell
Copy-Item .env.example .env
```

Основные переменные `.env`:

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `SCHEMAFORGE_REGISTRY` | *(пусто)* | Пусто = локальный образ `schemaforge:<tag>`; `ghcr.io/alexvoin04` = готовый образ из GHCR |
| `SCHEMAFORGE_TAG` | `latest` | Тег Docker-образа (например, `latest` или `0.3.0`) |
| `SCHEMAFORGE_PORT` | `8080` | Порт на хосте (`http://localhost:<порт>`) |
| `PRESETS_HOST_PATH` | `./presets.example.json` | Путь к файлу пресетов на хосте (монтируется в `/app/presets.json:ro`) |
| `ALLOWED_DB_HOSTS` | *(пусто)* | Белый список хостов/IP/CIDR (`10.20.0.10,10.20.0.0/24`) |
| `SESSION_TTL_SECS` | `3600` | Время жизни неактивной сессии в секундах |
| `COOKIE_SECURE` | `false` | Установите `true` за HTTPS reverse-proxy |
| `PG_AUTO_REVOKE_PUBLIC_CONNECT` | `all` | Автоматический `REVOKE CONNECT ON DATABASE ... FROM PUBLIC` после SQL `CREATE DATABASE` в PostgreSQL (`all` / `non_superuser` / `off`) |
| `RUST_LOG` | `info` | Уровень логирования (`error`, `warn`, `info`, `debug`) |

**Режим A — локальная сборка из исходников** (`SCHEMAFORGE_REGISTRY=` пусто в `.env`):

```powershell
docker compose up -d --build --force-recreate
```

**Режим B — готовый образ из GHCR** (установите `SCHEMAFORGE_REGISTRY=ghcr.io/alexvoin04` в `.env`):

```powershell
docker compose pull
docker compose up -d
```

**Запуск на сервере без исходников** (только `docker-compose.ghcr.yml`, `.env` и `presets.json` — без секции `build:`):

```powershell
Copy-Item .env.example .env
Copy-Item presets.example.json presets.json
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d
```

> **Примечание:** открывайте приложение в браузере по адресу **`http://localhost:8080`** (а не `http://0.0.0.0:8080`, который выводится в логе привязки сокета внутри контейнера). После обновления версии нажмите **`Ctrl + Shift + R`**, чтобы сбросить кэш браузера.

Проверка подстановки конфигурации, статуса и здоровья сервиса:

```powershell
docker compose config
docker compose logs -f schemaforge
curl.exe http://localhost:8080/api/health
```

### 3.2 Переменные окружения контейнера

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `BIND_ADDR` | `0.0.0.0:8080` | Адрес и порт HTTP-сервера внутри контейнера |
| `PRESETS_PATH` | `/app/presets.json` | Путь к JSON-файлу пресетов серверов внутри контейнера |
| `ALLOWED_DB_HOSTS` | *(пусто)* | SSRF-политика: IP, CIDR, хосты и маски (`*.db.college.local`) через запятую с DNS-проверкой |
| `SESSION_TTL_SECS` | `3600` | Время жизни неактивной сессии в секундах |
| `COOKIE_SECURE` | `false` | Поставьте `true` за HTTPS reverse-proxy |
| `CORS_ORIGINS` | *(пусто)* | Дополнительные разрешённые Origin через запятую |
| `PG_AUTO_REVOKE_PUBLIC_CONNECT` | `all` | Автоматический `REVOKE CONNECT ON DATABASE ... FROM PUBLIC` после SQL `CREATE DATABASE` в PostgreSQL (`all` / `non_superuser` / `off`) |
| `RUST_LOG` | `info` | Уровень логирования (`error`, `warn`, `info`, `debug`) |

### 3.3 Настройка `presets.json` для учебной аудитории

Скопируйте `presets.example.json` в `presets.json`, укажите `PRESETS_HOST_PATH=./presets.json` в `.env` и заполните серверы лаборатории (либо сформируйте файл прямо через кнопку **«Экспорт»** в интерфейсе SchemaForge с галочкой `lockCustomHosts: true`):

```json
{
  "lockCustomHosts": true,
  "servers": [
    {
      "id": "lab-postgres",
      "name": "Учебный PostgreSQL 16 (ауд. 304)",
      "engine": "postgres",
      "host": "10.20.0.10",
      "port": 5432,
      "defaultDatabase": "college_db",
      "sslMode": "prefer"
    },
    {
      "id": "lab-mssql",
      "name": "Учебный SQL Server 2022 (ауд. 304)",
      "engine": "mssql",
      "host": "10.20.0.11",
      "port": 1433,
      "defaultDatabase": "edu_db",
      "defaultUsername": "24.101-01",
      "trustServerCertificate": true
    }
  ]
}
```

При `"lockCustomHosts": true` студенты выбирают только пресеты из списка; попытки указать произвольный хост/порт или изменить пресеты отклоняются сервером с кодом `403 CUSTOM_HOSTS_LOCKED`.

### 3.4 Пример `docker-compose.yml` для локальной сети учебного заведения

```yaml
services:
  schemaforge:
    image: ${SCHEMAFORGE_REGISTRY:-ghcr.io/alexvoin04}/schemaforge:${SCHEMAFORGE_TAG:-0.3.0}
    container_name: schemaforge-lab
    restart: unless-stopped
    ports:
      - "${SCHEMAFORGE_PORT:-8080}:8080"
    environment:
      BIND_ADDR: "0.0.0.0:8080"
      PRESETS_PATH: "/app/presets.json"
      ALLOWED_DB_HOSTS: "10.20.0.10,10.20.0.11,10.20.0.0/24"
      SESSION_TTL_SECS: "3600"
      COOKIE_SECURE: "false"
      RUST_LOG: "info"
    volumes:
      - ${PRESETS_HOST_PATH:-./presets.json}:/app/presets.json:ro
    read_only: true
    tmpfs:
      - /tmp:size=512M
    security_opt:
      - no-new-privileges:true
```

---

## 4. Запуск dev-окружения с тестовыми PostgreSQL и SQL Server

### 4.1 Тестовые контейнеры СУБД

```powershell
docker compose --profile dev up -d postgres-dev mssql-dev
```

| СУБД | Хост из контейнера `schemaforge` | Хост с ПК / Desktop | Порт | БД | Логин | Пароль |
| --- | --- | --- | --- | --- | --- | --- |
| **PostgreSQL 16** | `postgres-dev` | `127.0.0.1` | `5432` | `college_db` | `student` | `student_pass` |
| **SQL Server 2022** | `mssql-dev` | `127.0.0.1` | `1433` | `master` | `sa` | `Student_Pass123!` |

Остановка тестовых контейнеров:

```powershell
docker compose --profile dev down
```

### 4.2 Разработка в Web-режиме (два терминала PowerShell)

Терминал 1 — Backend:
```powershell
npm --prefix frontend run build
$env:BIND_ADDR="127.0.0.1:8080"
$env:PRESETS_PATH="presets.example.json"
$env:RUST_LOG="info,schemaforge_server=debug"
cargo run -p schemaforge-server --bin schemaforge-server
```

Терминал 2 — Frontend (Vite HMR):
```powershell
cd frontend
npm run dev
```

Откройте `http://localhost:5173`.

### 4.3 Разработка в Desktop-режиме (Tauri v2)

```powershell
cd crates\desktop
cargo tauri dev
```

---

## 5. Частые проблемы и решения (Troubleshooting)

### 1. `ERR_ADDRESS_INVALID` при клике на `http://0.0.0.0:8080` в логах Docker
- **Причина:** `0.0.0.0:8080` — это адрес прослушивания всех сетевых интерфейсов внутри контейнера. Браузеры Windows не открывают `0.0.0.0` как клиентский адрес.
- **Решение:** открывайте **`http://localhost:8080`** (или `http://<IP-сервера>:8080` с других ПК в локальной сети). После пересборки нажмите **`Ctrl + Shift + R`**.

### 2. `ERR_CONNECTION_REFUSED` при запуске `schemaforge.exe`
- **Причина:** проект был собран командой `cargo build --release` **без** фичи `tauri/custom-protocol`. Такой бинарник пытается загрузить фронтенд с dev-сервера `http://localhost:5173`.
- **Решение:** пересоберите с фичей `tauri/custom-protocol`:
  ```powershell
  npm --prefix frontend run build
  cargo build --release -p schemaforge-desktop --bin schemaforge --features tauri/custom-protocol
  ```
  Либо собирайте через `cargo tauri build --no-bundle` из каталога `crates\desktop`.

### 3. `timed out waiting for a SQL Server connection` при подключении к локальному `SQLEXPRESS`
- **Причина:** в SQL Server Express по умолчанию отключён протокол TCP/IP или используется динамический порт.
- **Решение:**
  1. Нажмите **`Win + X`** → **«Управление компьютером»** → **«Службы и приложения»** → **«Диспетчер конфигурации SQL Server»** (или нажмите **`Win + R`** и выполните **`SQLServerManager16.msc`**; для более старых версий — `15` / `14`).
  2. Откройте **«Сетевая конфигурация SQL Server»** → **«Протоколы для SQLEXPRESS»**.
  3. Включите **TCP/IP** (ПКМ → «Включить»).
  4. Откройте свойства **TCP/IP** → вкладка **«IP-адреса»** → пролистайте вниз до секции **`IPAll`**:
     - очистите поле **«Динамические TCP-порты»** (оставьте пустым);
     - в поле **«TCP-порт»** укажите **`1433`**.
  5. Перейдите в **«Службы SQL Server»** и перезапустите службу **`SQL Server (SQLEXPRESS)`**.
  6. В SchemaForge укажите:
     - **Desktop-версия (`schemaforge.exe`):** хост **`127.0.0.1`**, порт **`1433`**, включите *TrustServerCertificate*.
     - **Docker-версия (`http://localhost:8080`):** хост **`host.docker.internal`**, порт **`1433`**, используйте **SQL-аутентификацию** (логин/пароль SQL Server) вместо Windows Integrated (SSPI), так как SSPI доступен только в Windows Desktop.

### 4. Ошибка PowerShell: `Лексема "&&" не является допустимым разделителем операторов`
- **Причина:** Windows PowerShell 5.1 не поддерживает оператор `&&` (он появился только в PowerShell 7+).
- **Решение:** выполняйте команды **построчно** (каждая команда с новой строки) или разделяйте точкой с запятой `;`.

---

## 6. Проверка качества сборки и тестов (PowerShell 5.1)

```powershell
npm --prefix frontend run build
cargo check --workspace
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
docker build -t schemaforge:latest .
```

---

## 7. Выпуск релиза через GitHub Actions (CI/CD)

В репозитории настроены два воркфлоу:
- **CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) — запускается на `push` и `pull_request` в `main`: проверяет сборку, i18n-паритет и тесты фронтенда, `check`/`test`/`clippy` для Rust-ядра и сервера (Linux), `check`/`test`/`clippy` для Windows Desktop (Tauri с `tauri/custom-protocol`), а также тестовую сборку `Dockerfile`.
- **CD / Release** ([`.github/workflows/release.yml`](.github/workflows/release.yml)) — запускается при пуше тега `v*` (или вручную через `workflow_dispatch` от существующего тега `v*`): сверяет версии во всех файлах, собирает Windows Portable `.zip`, NSIS-установщик (`currentUser`, без UAC) и `SHA256SUMS.txt`, публикует Docker-образ в **GHCR** (`ghcr.io/<owner>/<repo>`) и создаёт **GitHub Release** с описанием на русском языке.

### 7.1 В каких файлах нужно поднять версию перед релизом

Джоба `validate` автоматически остановит релиз, если версия в теге `vX.Y.Z` не совпадает хотя бы с одним из файлов:

| Файл | Поле | Примечание |
| --- | --- | --- |
| [`Cargo.toml`](Cargo.toml) | `[workspace.package].version` | Все крейты (`db-core`, `server`, `desktop`) наследуют `version.workspace = true` |
| [`crates/desktop/tauri.conf.json`](crates/desktop/tauri.conf.json) | `"version"` | Версия приложения и имени NSIS-установщика |
| [`frontend/package.json`](frontend/package.json) | `"version"` | Версия фронтенд-пакета |

### 7.2 Коммит, создание тега и публикация (PowerShell 5.1)

Выполните команды **построчно** (подставьте нужную версию вместо `0.3.0`):

```powershell
git checkout main
git pull origin main
git status
```

Если версии в файлах менялись, закоммитьте их:

```powershell
git add Cargo.toml Cargo.lock crates/desktop/tauri.conf.json frontend/package.json frontend/package-lock.json
git commit -m "chore(release): bump version to 0.3.0"
```

Отправьте `main`, создайте тег и запушьте его в GitHub (именно пуш тега запускает `Release`):

```powershell
git push origin main
git tag v0.3.0
git push origin v0.3.0
```

> Для пререлиза используйте SemVer-суффикс, например `v0.3.0-rc.1` (тогда релиз пометится как **Pre-release**, а Docker-тег `:latest` не будет перезаписан).

### 7.3 Однократная настройка в интерфейсе GitHub

1. **Права GitHub Actions:** откройте в репозитории **`Settings → Actions → General → Workflow permissions`**:
   - Воркфлоу запрашивают права точечно (`packages: write` для GHCR, `contents: write` для GitHub Release), но в организациях политика по умолчанию может ограничивать запись — убедитесь, что Actions включены и разрешена выдача прав записи для `GITHUB_TOKEN` (*Read and write permissions* или разрешение явных `permissions:` в YAML).
2. **Публичная видимость Docker-образа в GHCR (после первого пуша тега):**
   - После первого успешного прогона `Release` откройте вкладку **`Packages`** в профиле/репозитории → выберите пакет **`schemaforge`** → **`Package settings`** → **`Change visibility`** → **`Public`**.
   - Пока пакет приватный, сервер учебного заведения не сможет скачать образ командой `docker pull` без `docker login ghcr.io`.

### 7.4 Запуск предсобранного образа из GHCR на сервере

На сервере учебного заведения локальная сборка больше не нужна — используйте готовый [`docker-compose.ghcr.yml`](docker-compose.ghcr.yml) и `.env`:

```powershell
Copy-Item .env.example .env
Copy-Item presets.example.json presets.json
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d
```

В файле `.env` при необходимости укажите `PRESETS_HOST_PATH=./presets.json`, нужный порт (`SCHEMAFORGE_PORT`) и тег релиза (`SCHEMAFORGE_TAG=0.3.0`). После запуска откройте в браузере **`http://localhost:8080`** (или `http://<IP-сервера>:8080`).
