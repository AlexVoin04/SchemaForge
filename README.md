<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-horizontal-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-horizontal-light.svg">
  <img alt="SchemaForge" src="./docs/assets/logo-horizontal-light.svg" height="56">
</picture>

**SchemaForge** — современный кросс-СУБД клиент (Database IDE) для учебных заведений, заменяющий **Microsoft SQL Server Management Studio (SSMS)** и **pgAdmin 4**. Работает с **PostgreSQL** и **Microsoft SQL Server** из единой кодовой базы — как портативное Windows-приложение без прав администратора или как веб-сервис в Docker-контейнере.

![Rust](https://img.shields.io/badge/Rust-1.90%2B-orange?logo=rust&logoColor=white)
![React](https://img.shields.io/badge/React-18%20%2B%20TypeScript-61dafb?logo=react&logoColor=black)
![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16%2B-4169E1?logo=postgresql&logoColor=white)
![SQL Server](https://img.shields.io/badge/SQL%20Server-2019%2F2022-CC2927?logo=microsoftsqlserver&logoColor=white)

![SQL-редактор SchemaForge (тёмная тема)](docs/screenshots/sql-ide-dark.png)

---

## Почему SchemaForge

- **Без установки ODBC, `libpq` и OpenSSL.** Драйверы PostgreSQL и Microsoft SQL Server написаны на чистом Rust — приложение работает сразу после запуска на любом компьютере.
- **Один проект для двух форматов поставки.** Собирается в автономный **Windows `.exe` без прав администратора** (portable или per-user NSIS-установщик без UAC) и в единый **Docker-контейнер** для локальной сети учебного заведения.
- **Чистый интерфейс Classic Workbench.** Компактная рабочая среда в духе современных IDE с тёмной и светлой темами, автоопределением системной темы, интерфейсом **RU / EN** и защитой от сбоев в отдельных вкладках.
- **Заточен под учебные классы.** Пресеты серверов, изоляция браузерных сессий, хранение паролей только в оперативной памяти, безопасное разделение прав студентов (`CREATE ANY DATABASE` / `CREATEDB` вместо опасной роли `dbcreator`) и массовое создание учётных записей целой группы за один клик.

---

## Обзор интерфейса

### Тёмная и светлая темы

| Тёмная тема | Светлая тема |
| --- | --- |
| ![Экран подключения — тёмная тема](docs/screenshots/login-dark.png) | ![Экран подключения — светлая тема](docs/screenshots/login-light.png) |
| ![SQL-редактор — тёмная тема](docs/screenshots/sql-ide-dark.png) | ![SQL-редактор — светлая тема](docs/screenshots/sql-ide-light.png) |
| ![ER-диаграмма — тёмная тема](docs/screenshots/erd-dark.png) | ![ER-диаграмма — светлая тема](docs/screenshots/erd-light.png) |

### Ключевые модули

| Визуальный план выполнения | Редактируемая таблица данных |
| --- | --- |
| ![План выполнения запроса](docs/screenshots/execution-plan.png) | ![Редактор данных таблицы](docs/screenshots/data-grid.png) |

| Конструктор таблиц | Потоковый экспорт, импорт и `.sql`-скрипты |
| --- | --- |
| ![Конструктор таблиц](docs/screenshots/table-designer.png) | ![Экспорт и импорт данных](docs/screenshots/export-import.png) |

| Администрирование: базы данных и фильтры | Администрирование: роли, группы и пароли |
| --- | --- |
| ![Управление базами данных с фильтрами](docs/screenshots/admin-databases.png) | ![Управление ролями и правами](docs/screenshots/admin-roles.png) |

---

## Основные возможности

- **Обозреватель объектов и управление подключениями**
  - Ленивое дерево объектов (серверы, базы данных, схемы, таблицы, колонки, ключи, индексы, триггеры, представления, процедуры и функции) с быстрым поиском.
  - Фильтры **«Системные»** и **«Только доступные»**, индикация недоступных баз (иконка замка) и контекстное меню узла сервера (обновление списка баз, создание своей БД).
  - Строгая привязка и изоляция вкладок по конкретному подключению и БД, автоматическое скрытие раздела «Администрирование» для обычных студенческих учётных записей.
- **SQL-редактор и план выполнения**
  - Встроенный редактор на базе Monaco (100% локально, без внешних CDN) с автодополнением, подсветкой ошибок, историей сессии и серверной отменой зависших запросов.
  - Открытие и сохранение `.sql`-файлов (`Ctrl+S`, drag-and-drop, автоопределение кодировок **UTF-8** и **Windows-1251**, индикатор несохранённых правок `•`).
  - Интерактивная визуальная **схема плана выполнения** (плюс дерево и исходный XML/JSON) для SQL Server и PostgreSQL с отдельными кнопками оценочного и фактического плана.
- **Редактор данных (Data Grid)**
  - Виртуализированная таблица с пагинацией, сортировкой, многоуровневыми фильтрами, инлайн-редактированием, явным различием `NULL` и пустой строки `""`, модальным редактором длинного текста/JSON, предпросмотром SQL и атомарным применением правок в транзакции.
- **Конструктор таблиц и ER-диаграммы**
  - Визуальное создание и изменение таблиц (колонки, внешние ключи, индексы, `CHECK`-ограничения, комментарии) с обязательным предпросмотром SQL-миграции перед применением.
  - Интерактивные ER-диаграммы: автораскладка (`LR` / `TB`), inline-символы кардинальности (crow's foot `1:1` / `1:N`), создание внешних ключей перетаскиванием между колонками, отложенные правки, сохранение/загрузка `.json` и экспорт в **PNG**, **SVG** и **SQL DDL**.
- **Потоковый экспорт, импорт и `.sql`-дампы**
  - Экспорт таблицы, всей схемы или результата запроса в **SQL** (с топологической сортировкой по FK), **CSV** (UTF-8 с BOM по умолчанию для русского Excel), **JSON / NDJSON** и **XLSX**.
  - 4-шаговый мастер импорта CSV (UTF-8 / Windows-1251), JSON и XLSX с предпросмотром, автоопределением типов и транзакционной пакетной вставкой.
  - Пошаговое выполнение внешних `.sql`-скриптов и дампов (с поддержкой `GO` и `$$`).
- **Администрирование учебного сервера**
  - Поиск, выпадающий поповер фильтров (тип, владелец, доступ, атрибуты, членство), натуральная сортировка (`24.101-01` .. `24.101-10`) и массовые операции с защитным подтверждением.
  - Мастер **«Автонастройка прав студентов»** и безопасное разделение прав `CREATE ANY DATABASE` / `CREATEDB` и роли `dbcreator`.
  - **Массовое создание группы учётных записей** (поддерживаются точки в названии группы, например `24.101-01`..`24.101-25`) с выгрузкой ведомости в **XLSX / CSV / TXT**, печатью карточек и копированием в Excel.
  - Единичный и массовый **сброс пароля** (по умолчанию на `Passw0rd`) и самостоятельная **смена пароля студентом** прямо из шапки приложения.
  - **Монитор активности** с автообновлением, отменой запросов и завершением сессий.

---

## Быстрый старт

> Все команды для Windows ниже приведены **построчно для PowerShell 5.1** (без оператора `&&`).

### Вариант 1 — Docker Compose (Web-режим)

1. Скопируйте `.env.example` в `.env` (чтобы переключиться между локальной сборкой и готовым образом `ghcr.io/alexvoin04`, задать порт или путь к `presets.json`):

```powershell
Copy-Item .env.example .env
```

2. При необходимости скопируйте `presets.example.json` в `presets.json`, укажите учебные серверы и пропишите `PRESETS_HOST_PATH=./presets.json` в `.env` (см. подробности в [BUILD.md](BUILD.md)).
3. Запустите контейнер (локальная сборка по умолчанию при пустом `SCHEMAFORGE_REGISTRY`):

```powershell
docker compose up -d --build --force-recreate
```

Либо запустите готовый образ из GHCR без исходников (через `docker-compose.ghcr.yml`):

```powershell
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d
```

4. Откройте в браузере **`http://localhost:8080`** (не открывайте `http://0.0.0.0:8080` — это адрес прослушивания внутри контейнера).

Для ограничения списка разрешённых серверов БД в локальной сети задайте переменные в `.env` / `docker-compose.yml`:
- `PRESETS_HOST_PATH` — путь на хосте к `presets.json` (монтируется в `/app/presets.json:ro`; с опцией `"lockCustomHosts": true` запрещает произвольные хосты);
- `ALLOWED_DB_HOSTS` — белый список IP, подсетей CIDR и хостов (например, `10.20.0.10,10.20.0.0/24`).

Чтобы одновременно поднять локальные тестовые контейнеры PostgreSQL 16 (`postgres-dev`) и SQL Server 2022 (`mssql-dev`):

```powershell
docker compose --profile dev up -d postgres-dev mssql-dev
```

### Вариант 2 — Windows Desktop (`.exe` без прав администратора)

**Portable `.exe`** (обязательно с флагом `--features tauri/custom-protocol`, чтобы встроенный фронтенд загружался локально, а не с `localhost:5173`):

```powershell
cd frontend
npm ci
npm run build
cd ..
cargo build --release -p schemaforge-desktop --bin schemaforge --features tauri/custom-protocol
.\target\release\schemaforge.exe
```

**Per-user NSIS-установщик** (ставится в `%LOCALAPPDATA%\SchemaForge` без UAC и прав администратора):

```powershell
cd crates\desktop
cargo tauri build
```

Готовый установщик: `target\release\bundle\nsis\SchemaForge_0.2.2_x64-setup.exe`.

> **Управление списком серверов из интерфейса:** на экране подключения можно добавлять, редактировать, удалять, импортировать и экспортировать конфигурации серверов (`presets.json`). В Desktop-версии `presets.json` создаётся автоматически рядом с `schemaforge.exe` (или в `%LOCALAPPDATA%\SchemaForge\user-presets.json`, если папка защищена от записи). Пароли никогда не сохраняются в конфигурации.

---

## Документация проекта

| Документ | Назначение |
| --- | --- |
| **[docs/USER_GUIDE.md](docs/USER_GUIDE.md)** | Подробное руководство пользователя по интерфейсу (для студентов и преподавателей) |
| **[BUILD.md](BUILD.md)** | Полная инструкция по сборке (Windows / Docker), настройке `presets.json`, `ALLOWED_DB_HOSTS` и Troubleshooting |
| **[ARCHITECTURE.md](ARCHITECTURE.md)** | Архитектура проекта, API-контракты и модель безопасности |
| **[PROGRESS.md](PROGRESS.md)** | Журнал этапов разработки и выполненных проверок |
| **[CHANGELOG.md](CHANGELOG.md)** | История изменений и выпусков по версиям (Keep a Changelog) |
