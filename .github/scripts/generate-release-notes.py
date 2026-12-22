#!/usr/bin/env python3
"""Generate Russian Markdown release notes for SchemaForge GitHub Releases.

Uses only the Python 3 standard library.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

CONVENTIONAL_RE = re.compile(
    r"^(?P<type>[a-zA-Z]+)(?:\((?P<scope>[^)]+)\))?(?P<breaking>!)?:\s*(?P<desc>.+)$"
)

CATEGORIES: list[tuple[str, str]] = [
    ("feat", "Новые возможности"),
    ("fix", "Исправления"),
    ("improve", "Улучшения"),
    ("docs", "Документация"),
    ("maint", "Сборка и обслуживание"),
    ("other", "Прочие изменения"),
]

TYPE_TO_CATEGORY: dict[str, str] = {
    "feat": "feat",
    "fix": "fix",
    "perf": "improve",
    "refactor": "improve",
    "docs": "docs",
    "ci": "maint",
    "build": "maint",
    "chore": "maint",
    "test": "maint",
}


def run_git(args: list[str]) -> tuple[int, str]:
    proc = subprocess.run(
        ["git", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.returncode, proc.stdout.strip()


def resolve_current_ref(tag: str) -> str:
    code, _ = run_git(["rev-parse", "--verify", "--quiet", f"refs/tags/{tag}"])
    return f"refs/tags/{tag}" if code == 0 else "HEAD"


def find_previous_tag(current_tag: str, current_ref: str) -> str | None:
    code, out = run_git(
        [
            "describe",
            "--tags",
            "--abbrev=0",
            "--match",
            "v*",
            "--exclude",
            current_tag,
            current_ref,
        ]
    )
    if code == 0 and out and out != current_tag:
        return out

    code, out = run_git(
        ["tag", "--list", "v*", "--merged", current_ref, "--sort=-v:refname"]
    )
    if code == 0 and out:
        for candidate in out.splitlines():
            candidate = candidate.strip()
            if candidate and candidate != current_tag:
                return candidate
    return None


def collect_commits(prev_tag: str | None, current_ref: str) -> list[tuple[str, str]]:
    rev_range = f"{prev_tag}..{current_ref}" if prev_tag else current_ref
    code, out = run_git(["log", "--no-merges", "--format=%h%x1f%s", rev_range])
    if code != 0 or not out:
        return []

    commits: list[tuple[str, str]] = []
    for line in out.splitlines():
        if "\x1f" not in line:
            continue
        short_sha, subject = line.split("\x1f", 1)
        subject = subject.strip()
        if not subject:
            continue
        commits.append((short_sha.strip(), subject))
    return commits


def categorize_commits(
    commits: list[tuple[str, str]],
) -> dict[str, list[str]]:
    grouped: dict[str, list[str]] = {key: [] for key, _ in CATEGORIES}

    for short_sha, subject in commits:
        match = CONVENTIONAL_RE.match(subject)
        if match:
            ctype = match.group("type").lower()
            scope = match.group("scope")
            breaking = bool(match.group("breaking"))
            desc = match.group("desc").strip()
            category = TYPE_TO_CATEGORY.get(ctype, "other")
            prefix = "⚠️ " if breaking else ""
            if scope:
                entry = f"- {prefix}**{scope}:** {desc} (`{short_sha}`)"
            else:
                entry = f"- {prefix}{desc} (`{short_sha}`)"
        else:
            category = "other"
            entry = f"- {subject} (`{short_sha}`)"
        grouped[category].append(entry)

    return grouped


def format_size_mb(file_path: Path) -> str:
    if not file_path.is_file():
        return "—"
    size_bytes = file_path.stat().st_size
    size_mb = size_bytes / (1024 * 1024)
    if size_mb < 0.01:
        return f"< 0.01 МБ ({size_bytes} Б)"
    return f"{size_mb:.2f} МБ"


def build_release_notes(
    tag: str,
    version: str,
    is_prerelease: bool,
    repo: str,
    image_name: str,
    digest: str,
    assets_dir: Path,
) -> str:
    current_ref = resolve_current_ref(tag)
    prev_tag = find_previous_tag(tag, current_ref)
    commits = collect_commits(prev_tag, current_ref)
    grouped = categorize_commits(commits)

    lines: list[str] = []
    lines.append(f"# SchemaForge {tag}")
    lines.append("")

    if prev_tag is None:
        release_kind = (
            "первый пререлизный выпуск"
            if is_prerelease
            else "первый выпуск"
        )
        lines.append(
            f"Представляем **{release_kind} SchemaForge** — кросс-СУБД клиента "
            "(PostgreSQL и Microsoft SQL Server) на чистом Rust + React/TypeScript "
            "для учебных заведений, не требующего установки ODBC, `libpq` или OpenSSL."
        )
        lines.append("")
        lines.append("### Ключевые возможности")
        lines.append(
            "- **Два формата поставки из одной кодовой базы:** автономный Windows Desktop "
            "(portable `.exe` и per-user NSIS-установщик без прав администратора и UAC) "
            "и Web-сервис в Docker-контейнере."
        )
        lines.append(
            "- **Интерфейс Classic Workbench:** тёмная и светлая темы, русский и английский "
            "интерфейс (RU / EN), строгая изоляция вкладок по подключению и базе данных."
        )
        lines.append(
            "- **Обозреватель объектов и SQL IDE:** ленивое дерево объектов, локальный "
            "Monaco-редактор (без CDN), открытие/сохранение `.sql`, отмена запросов, "
            "визуальная схема плана выполнения (`EXPLAIN` / `SHOWPLAN_XML`)."
        )
        lines.append(
            "- **Редактор данных (Data Grid), конструктор таблиц и ER-диаграммы:** "
            "виртуализированная таблица, инлайн-редактирование в транзакции, DDL Diff-движок, "
            "интерактивные ER-диаграммы с экспортом в PNG, SVG и SQL DDL."
        )
        lines.append(
            "- **Потоковый экспорт/импорт и администрирование:** выгрузка и загрузка "
            "`SQL`, `CSV` (UTF-8 BOM / Windows-1251), `JSON/NDJSON`, `XLSX`; управление "
            "базами данных, ролями, правами, массовое создание учётных записей группы и монитор активности."
        )
        lines.append("")

    lines.append("## Изменения")
    lines.append("")
    has_any_commit = any(grouped[key] for key, _ in CATEGORIES)
    if has_any_commit:
        for key, title in CATEGORIES:
            items = grouped[key]
            if not items:
                continue
            lines.append(f"### {title}")
            lines.extend(items)
            lines.append("")
    else:
        lines.append("- Изменения коммитов относительно предыдущей версии не обнаружены.")
        lines.append("")

    if prev_tag is not None:
        lines.append(
            f"**Полный список изменений:** "
            f"[`{prev_tag}...{tag}`](https://github.com/{repo}/compare/{prev_tag}...{tag})"
        )
        lines.append("")

    portable_name = f"SchemaForge-{version}-windows-x64-portable.zip"
    setup_name = f"SchemaForge-{version}-windows-x64-setup.exe"
    sums_name = "SHA256SUMS.txt"

    lines.append("## Файлы релиза (Windows x64)")
    lines.append("")
    lines.append("| Файл | Описание | Размер |")
    lines.append("| --- | --- | ---: |")
    lines.append(
        f"| `{portable_name}` | Portable-архив (без установки и прав администратора) "
        f"| {format_size_mb(assets_dir / portable_name)} |"
    )
    lines.append(
        f"| `{setup_name}` | NSIS-установщик (`currentUser`, ставится в `%LOCALAPPDATA%` без UAC) "
        f"| {format_size_mb(assets_dir / setup_name)} |"
    )
    lines.append(
        f"| `{sums_name}` | Контрольные суммы SHA-256 для проверки целостности файлов "
        f"| {format_size_mb(assets_dir / sums_name)} |"
    )
    lines.append("")

    lines.append("## Docker-образ (GHCR)")
    lines.append("")
    lines.append("```bash")
    lines.append(f"docker pull {image_name}:{version}")
    if not is_prerelease:
        lines.append(f"docker pull {image_name}:latest")
    lines.append("```")
    lines.append("")
    if digest:
        lines.append(f"**Digest (`linux/amd64`):** `{digest}`")
        lines.append("")

    lines.append("Пример запуска контейнера с `presets.json` и белым списком хостов БД:")
    lines.append("")
    lines.append("```bash")
    lines.append(
        "docker run -d --name schemaforge -p 8080:8080 \\\n"
        '  -e ALLOWED_DB_HOSTS="10.20.0.10,10.20.0.0/24" \\\n'
        '  -e PRESETS_PATH="/app/presets.json" \\\n'
        '  -v "$(pwd)/presets.json:/app/presets.json:ro" \\\n'
        f"  {image_name}:{version}"
    )
    lines.append("```")
    lines.append("")
    lines.append(
        "> **Важно:** после запуска открывайте в браузере **`http://localhost:8080`** "
        "(или `http://<IP-сервера>:8080`), а **не** `http://0.0.0.0:8080` "
        "(это адрес прослушивания внутри контейнера)."
    )
    lines.append("")

    lines.append("## Примечания по установке")
    lines.append("")
    lines.append(
        "- **Системные требования (Windows):** Windows 10 / 11 (x64) со встроенным "
        "**Microsoft Edge WebView2 Runtime**. Права администратора и UAC не требуются."
    )
    lines.append(
        "- **Настройка пресетов серверов:** при необходимости скопируйте `presets.example.json` "
        "в `presets.json` и положите рядом с `schemaforge.exe` — список учебных серверов "
        "подхватится автоматически. Пароли никогда не сохраняются на диск."
    )
    lines.append(
        "- **Предупреждение Windows Defender SmartScreen:** сборка не подписана платной "
        "цифровой подписью кода (Code Signing Certificate), поэтому при первом запуске Windows "
        "может показать экран «Система защитила ваш компьютер». Нажмите **«Подробнее» → "
        "«Выполнить в любом случае»** и при желании сверьте хэш с `SHA256SUMS.txt`."
    )
    lines.append(
        f"- **Документация:** "
        f"[Руководство пользователя (`docs/USER_GUIDE.md`)](https://github.com/{repo}/blob/{tag}/docs/USER_GUIDE.md) · "
        f"[Сборка и развёртывание (`BUILD.md`)](https://github.com/{repo}/blob/{tag}/BUILD.md)"
    )
    lines.append("")

    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate Russian Markdown release notes for SchemaForge."
    )
    parser.add_argument("--tag", required=True, help="Release tag, e.g. v0.1.0")
    parser.add_argument("--version", required=True, help="Semver without leading v")
    parser.add_argument(
        "--is-prerelease",
        default="false",
        choices=["true", "false"],
        help="Whether this release is a prerelease",
    )
    parser.add_argument(
        "--repo", required=True, help="GitHub repository in owner/repo format"
    )
    parser.add_argument(
        "--image", required=True, help="Lowercase GHCR image name, e.g. ghcr.io/owner/repo"
    )
    parser.add_argument("--digest", default="", help="Published Docker image digest")
    parser.add_argument(
        "--assets-dir",
        type=Path,
        default=Path("release-assets"),
        help="Directory containing Windows release assets",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("release-notes.md"),
        help="Output Markdown file path",
    )
    args = parser.parse_args()

    content = build_release_notes(
        tag=args.tag,
        version=args.version,
        is_prerelease=(args.is_prerelease == "true"),
        repo=args.repo,
        image_name=args.image,
        digest=args.digest.strip(),
        assets_dir=args.assets_dir,
    )
    args.output.write_text(content, encoding="utf-8", newline="\n")
    print(f"Release notes written to {args.output} ({len(content)} chars).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
