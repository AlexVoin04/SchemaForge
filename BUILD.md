# Руководство по сборке и развёртыванию SchemaForge

**SchemaForge** — кросс-СУБД клиент (PostgreSQL и Microsoft SQL Server) на чистом Rust + React/TypeScript, не требующий установки ODBC-драйверов, `libpq` или OpenSSL. Из одной кодовой базы собираются:

1. **Windows Desktop (`.exe` без прав администратора):**
   - **Portable-версия** (`schemaforge.exe`) — единый исполняемый файл со встроенным фронтендом, запускается с флешки или из папки пользователя;
   - **Per-user NSIS-установщик** (`installMode: "currentUser"`) — ставится в `%LOCALAPPDATA%` без запроса UAC и без прав администратора.
2. **Web / Docker-образ** (`debian:bookworm-slim`) — единый контейнер для развёртывания в локальной сети учебного заведения с изолированными браузерными сессиями студентов.

---

## 1. Требования к окружению сборки

| Инструмент | Минимальная версия | Назначение |
| --- | --- | --- |
| Rust (`rustup`, `cargo`, `rustc`) | `1.90.0+` | Сборка `db-core`, `server`, `desktop` |
| Node.js + `npm` | `20+` (проверено на `22.12`) | Сборка фронтенда (Vite + React + локальный Monaco) |
| Visual Studio Build Tools (Windows) | MSVC C++ Build Tools | Линковка нативных Windows-бинарников |
| `cargo-tauri` (опционально, для NSIS) | `2.x` (`cargo install tauri-cli`) | Генерация NSIS-установщика |
| Microsoft Edge WebView2 Runtime | предустановлен в Windows 10/11 | Системный рендеринг окна Tauri |
| Docker Desktop / Docker Engine | `24+` | Сборка контейнера и запуск тестовых СУБД |

> **Важно:** `crates/server` встраивает каталог `frontend/dist` на этапе компиляции через `rust-embed`, а `crates/desktop` использует `frontend/dist` как `frontendDist`. Поэтому перед сборкой Rust-артефактов **всегда** сначала собирайте фронтенд.

---

## 2. Сборка для Windows (`.exe` без прав администратора)

### 2.1 Шаг 1 — Сборка фронтенда (100% локальный бандл без CDN)

```powershell
cd frontend
npm ci
npm run build
cd ..
```

После выполнения появится каталог `frontend/dist` со всеми локальными ресурсами (включая воркеры Monaco Editor — выход в интернет клиенту не требуется).

---

### 2.2 Вариант A — Сборка Portable `.exe` (`schemaforge.exe`)

Portable-сборка создаёт полностью автономный бинарник `schemaforge.exe`, который не требует установки и не создаёт записей в системном реестре `HKLM`.

```powershell
cargo build --release -p schemaforge-desktop --bin schemaforge
```

Или через Tauri CLI без создания установщика:

```powershell
cargo tauri build --no-bundle --config crates/desktop/tauri.conf.json
```

**Готовый файл:**
```text
target\release\schemaforge.exe
```

**Как распространять в компьютерных классах (Portable):**
1. Скопируйте `target\release\schemaforge.exe` в любую доступную студенту папку (например, `C:\Users\<student>\AppData\Local\SchemaForge\` или на сетевой диск / USB-накопитель).
2. При необходимости положите рядом с `schemaforge.exe` файл `presets.json` (скопировав и отредактировав `presets.example.json`). Приложение автоматически подхватит `presets.json` из каталога рядом с `.exe`.

---

### 2.3 Вариант B — Сборка Per-User NSIS-установщика (без UAC и прав администратора)

В файле [`crates/desktop/tauri.conf.json`](crates/desktop/tauri.conf.json) уже настроены:
- `"bundle.targets": ["nsis"]`
- `"bundle.windows.nsis.installMode": "currentUser"` — установка строго в `%LOCALAPPDATA%\SchemaForge` с регистрацией ярлыков только в `HKCU` (без запроса UAC);
- `"bundle.windows.webviewInstallMode": { "type": "skip" }` — установщик не запускает системный бутстраппер WebView2, требующий прав администратора (в Windows 10/11 WebView2 уже присутствует).

Установите `tauri-cli` (если ещё не установлен) и выполните сборку:

```powershell
cargo install tauri-cli --version "^2.9"
cd crates/desktop
cargo tauri build
```

**Готовый установщик:**
```text
target\release\bundle\nsis\SchemaForge_0.1.0_x64-setup.exe
```

---

### 2.4 Проверка работы без прав администратора (чек-лист)

Чтобы убедиться, что приложение и установщик корректно работают под ограниченной студенческой учётной записью Windows:

1. **Проверка манифеста UAC (без жёлто-синего щита):**
   - В Проводнике Windows на иконке `SchemaForge_0.1.0_x64-setup.exe` и `schemaforge.exe` **не должно** быть значка щита UAC.
   - При запуске под учётной записью с типом «Обычный пользователь» (Standard User) окно контроля учётных записей (UAC) не появляется.
2. **Проверка пути установки NSIS:**
   - Установщик по умолчанию предлагает каталог `%LOCALAPPDATA%\SchemaForge` (не `C:\Program Files`), доступный обычному пользователю на запись.
3. **Проверка локального API и безопасности:**
   - При старте `schemaforge.exe` поднимает встроенный Axum-сервер на случайном порту `127.0.0.1:0` (не требует `netsh http add urlacl` и не открывает порт во внешнюю сеть — Windows Firewall не запрашивает права администратора).
   - Доступ к локальному API защищён одноразовым 256-битным токеном `X-SchemaForge-Token`.
   - По умолчанию включён флаг **«Не сохранять данные на этом ПК»**, а пароли никогда не пишутся на диск.
4. **Проверка `presets.json`:**
   - Поместите `presets.json` рядом с `schemaforge.exe` (в `%LOCALAPPDATA%\SchemaForge\presets.json` или в папке portable-версии), перезапустите приложение и убедитесь, что список учебных серверов отображается на экране входа.

---

## 3. Сборка и развёртывание Docker-образа (локальная сеть учебного заведения)

### 3.1 Сборка Docker-образа

`Dockerfile` выполняет 3-этапную сборку (`node:22-alpine` → `rust:1.90-bookworm` → `debian:bookworm-slim`), запускается от непривилегированного пользователя `schemaforge` (UID `10001`) и не требует GTK/WebKit.

```bash
docker build -t schemaforge:latest .
```

### 3.2 Поддерживаемые переменные окружения

| Переменная | Значение по умолчанию | Описание |
| --- | --- | --- |
| `BIND_ADDR` | `0.0.0.0:8080` | Адрес и порт HTTP-сервера внутри контейнера |
| `PRESETS_PATH` | `/app/presets.json` | Путь к JSON-файлу с пресетами учебных серверов |
| `ALLOWED_DB_HOSTS` | *(пусто — без ограничений)* | SSRF-политика: список разрешённых IP, CIDR-подсетей, хостов и масок через запятую (например, `10.10.0.0/16,192.168.50.10,*.db.college.local`). Выполняется и DNS-проверка |
| `SESSION_TTL_SECS` | `3600` | Время жизни неактивной студенческой сессии в секундах (после истечения пулы БД автоматически закрываются) |
| `COOKIE_SECURE` | `false` | Выставьте `true`, если SchemaForge работает за HTTPS reverse-proxy (Nginx / Caddy / Traefik) |
| `CORS_ORIGINS` | *(пусто)* | Дополнительные разрешённые Origin через запятую (при работе на одном домене не требуется) |
| `RUST_LOG` | `info` | Уровень логирования (`error`, `warn`, `info`, `debug`, например `info,schemaforge_server=debug`) |

### 3.3 Настройка `presets.json` для учебной аудитории

Создайте на сервере файл `presets.json` на основе [`presets.example.json`](presets.example.json):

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
      "sslMode": "require",
      "trustServerCertificate": true
    }
  ]
}
```

> При `"lockCustomHosts": true` студенты не смогут указать произвольный хост/порт — сервер принудительно принимает только подключения по `presetId` и блокирует любые попытки подмены статусом `403`.

### 3.4 Пример `docker-compose.yml` для продакшена в локальной сети учебного заведения

```yaml
services:
  schemaforge:
    image: schemaforge:latest
    # Или сборка из исходников:
    # build:
    #   context: .
    #   dockerfile: Dockerfile
    container_name: schemaforge-lab
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      BIND_ADDR: "0.0.0.0:8080"
      PRESETS_PATH: "/app/presets.json"
      # Разрешить подключения только к учебным серверам БД в подсети лаборатории
      ALLOWED_DB_HOSTS: "10.20.0.10,10.20.0.11,10.20.0.0/24"
      SESSION_TTL_SECS: "3600"
      # Установите "true" при публикации через HTTPS (Nginx/Caddy)
      COOKIE_SECURE: "false"
      RUST_LOG: "info"
    volumes:
      - ./presets.json:/app/presets.json:ro
    read_only: true
    tmpfs:
      - /tmp:size=512M
    security_opt:
      - no-new-privileges:true
```

Запуск и проверка:

```bash
docker compose up -d
docker compose logs -f schemaforge
# Проверка healthcheck:
curl http://localhost:8080/api/health
```

Студенты открывают `http://<IP-сервера>:8080` в любом современном браузере. Каждый браузер получает изолированную `HttpOnly` cookie-сессию `sf_session`; по нажатию «Завершить сессию» все пулы подключений и временные файлы импорта немедленно удаляются.

---

## 4. Запуск dev-окружения с тестовыми контейнерами PostgreSQL и SQL Server

В корневом [`docker-compose.yml`](docker-compose.yml) настроен профиль `dev`, поднимающий обе поддерживаемые СУБД с преднастроенными учётными данными:

### 4.1 Запуск тестовых СУБД

```bash
docker compose --profile dev up -d postgres-dev mssql-dev
```

Параметры подключения к тестовым контейнерам:

| СУБД | Хост | Порт | БД | Логин | Пароль | Примечание |
| --- | --- | --- | --- | --- | --- | --- |
| **PostgreSQL 16** | `127.0.0.1` | `5432` | `college_db` | `student` | `student_pass` | `sslMode: disable` или `prefer` |
| **SQL Server 2022** | `127.0.0.1` | `1433` | `master` | `sa` | `Student_Pass123!` | Включить `TrustServerCertificate` |

Остановка и очистка тестовых контейнеров:

```bash
docker compose --profile dev down
# С удалением томов данных:
docker compose --profile dev down -v
```

### 4.2 Запуск в режиме разработки (Web: Axum + Vite HMR)

Откройте два терминала:

**Терминал 1 — Backend (`schemaforge-server`):**
```powershell
# Сначала убедитесь, что frontend/dist существует (один раз):
npm --prefix frontend run build

$env:BIND_ADDR="127.0.0.1:8080"
$env:PRESETS_PATH="presets.example.json"
$env:RUST_LOG="info,schemaforge_server=debug"
cargo run -p schemaforge-server --bin schemaforge-server
```

**Терминал 2 — Frontend (Vite dev-сервер с прокси `/api -> 127.0.0.1:8080`):**
```powershell
cd frontend
npm run dev
```

Откройте `http://localhost:5173`.

### 4.3 Запуск в режиме разработки (Desktop Tauri v2)

```powershell
cd crates/desktop
cargo tauri dev
```

Tauri автоматически запустит `npm run dev` для фронтенда и встроенный локальный Axum-бэкенд на `127.0.0.1:0` с одноразовым токеном.

---

## 5. Проверка качества сборки и тестов

```powershell
# 1. Проверка TypeScript и production-сборка фронтенда
npm --prefix frontend run build

# 2. Проверка компиляции всего Cargo workspace (db-core, server, desktop)
cargo check --workspace

# 3. Запуск всех unit- и HTTP-тестов
cargo test --workspace

# 4. Статический анализ Clippy без предупреждений
cargo clippy --workspace --all-targets -- -D warnings

# 5. Тестовая сборка Docker-образа
docker build -t schemaforge:test .
```
