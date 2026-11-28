#!/usr/bin/env python3
"""3-layer memory manager and health auditor for 003-zeroleak-tools.

Provides:
- --archive-expired : Move >72h files/dirs from workspace/runs/ to workspace/archive/
- --audit           : Verify line caps, pointer sync, overdue logs, and episode statuses
- --add-episode     : Append a structured Note article episode to database/episodes.json
- --status          : Print concise summary of memory layers
"""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import sys
import time

ROOT_DIR = Path(__file__).resolve().parent.parent
DATABASE_DIR = ROOT_DIR / "database"
MEMORY_DIR = DATABASE_DIR / "memory"
RUNS_DIR = ROOT_DIR / "workspace" / "runs"
ARCHIVE_DIR = ROOT_DIR / "workspace" / "archive"
EPISODES_FILE = DATABASE_DIR / "episodes.json"
AGENTS_MD = ROOT_DIR / "AGENTS.md"
CLAUDE_MD = ROOT_DIR / "CLAUDE.md"

RETENTION_SECONDS = 72 * 3600
MAX_AGENTS_LINES = 100
MAX_MEMORY_LINES = 80
IGNORED_NAMES = {".gitkeep", ".gitignore", "_tmp"}


def _iter_run_entries() -> list[Path]:
    if not RUNS_DIR.exists():
        return []
    return sorted(
        p for p in RUNS_DIR.iterdir()
        if (p.is_file() or p.is_dir()) and p.name not in IGNORED_NAMES
    )


def _entry_mtime(path: Path) -> float:
    mtime = path.stat().st_mtime
    if path.is_dir():
        for child in path.rglob("*"):
            if child.is_file():
                mtime = max(mtime, child.stat().st_mtime)
    return mtime


def _find_expired_runs(now: float | None = None) -> list[Path]:
    current = now if now is not None else time.time()
    return [
        p for p in _iter_run_entries()
        if (current - _entry_mtime(p)) >= RETENTION_SECONDS
    ]


def _unique_archive_dest(src: Path) -> Path:
    dest = ARCHIVE_DIR / src.name
    if not dest.exists():
        return dest
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    if src.is_dir():
        return ARCHIVE_DIR / f"{src.name}_{stamp}"
    return ARCHIVE_DIR / f"{src.stem}_{stamp}{src.suffix}"


def archive_expired_runs(dry_run: bool = False) -> list[tuple[Path, Path]]:
    """Move entries older than 72 hours from workspace/runs/ to workspace/archive/."""
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    expired = _find_expired_runs()
    moved: list[tuple[Path, Path]] = []
    for src in expired:
        dest = _unique_archive_dest(src)
        if not dry_run:
            shutil.move(str(src), str(dest))
        moved.append((src, dest))
    return moved


def _count_lines(path: Path) -> int:
    with path.open("r", encoding="utf-8") as fh:
        return sum(1 for _ in fh)


def _load_episodes() -> list[dict]:
    if not EPISODES_FILE.exists():
        return []
    with EPISODES_FILE.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, list):
        raise ValueError(f"{EPISODES_FILE} must contain a JSON array")
    return data


def add_episode(
    title: str,
    summary: str,
    lesson: str,
    tags: list[str],
    status: str = "ready_for_note",
) -> dict:
    """Append a structured Note episode entry to database/episodes.json."""
    episodes = _load_episodes()
    now_iso = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
    ep_id = datetime.now().strftime("ep-%Y%m%d-%H%M%S")
    existing_ids = {item.get("id") for item in episodes}
    suffix = 1
    candidate_id = ep_id
    while candidate_id in existing_ids:
        candidate_id = f"{ep_id}-{suffix}"
        suffix += 1

    entry = {
        "id": candidate_id,
        "created_at": now_iso,
        "title": title,
        "summary": summary,
        "lesson": lesson,
        "tags": tags,
        "status": status,
    }
    episodes.append(entry)
    EPISODES_FILE.parent.mkdir(parents=True, exist_ok=True)
    with EPISODES_FILE.open("w", encoding="utf-8") as fh:
        json.dump(episodes, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    return entry


def run_audit() -> tuple[list[str], int]:
    """Audit memory constraints and return formatted report lines plus warning count."""
    lines: list[str] = ["=== Memory Architecture Audit ==="]
    warnings = 0

    all_runs = _iter_run_entries()
    expired_runs = _find_expired_runs()
    if expired_runs:
        warnings += 1
        lines.append(
            f"[WARN] workspace/runs/: {len(expired_runs)}/{len(all_runs)} entries >= 72h overdue for archive"
        )
    else:
        lines.append(
            f"[OK]   workspace/runs/: 0/{len(all_runs)} overdue entries"
        )

    if AGENTS_MD.exists():
        agents_lines = _count_lines(AGENTS_MD)
        if agents_lines > MAX_AGENTS_LINES:
            warnings += 1
            lines.append(f"[WARN] AGENTS.md: {agents_lines} lines (> {MAX_AGENTS_LINES})")
        else:
            lines.append(f"[OK]   AGENTS.md: {agents_lines}/{MAX_AGENTS_LINES} lines")
    else:
        warnings += 1
        lines.append("[WARN] AGENTS.md: missing")

    if CLAUDE_MD.exists():
        claude_text = CLAUDE_MD.read_text(encoding="utf-8").strip()
        if "@AGENTS.md" in claude_text:
            lines.append("[OK]   CLAUDE.md: points to @AGENTS.md")
        else:
            warnings += 1
            lines.append("[WARN] CLAUDE.md: missing @AGENTS.md pointer")
    else:
        warnings += 1
        lines.append("[WARN] CLAUDE.md: missing")

    mem_files = sorted(MEMORY_DIR.glob("*.md")) if MEMORY_DIR.exists() else []
    if not mem_files:
        warnings += 1
        lines.append("[WARN] database/memory/: no topic markdown files found")
    for mem in mem_files:
        n_lines = _count_lines(mem)
        rel = mem.relative_to(ROOT_DIR).as_posix()
        if n_lines > MAX_MEMORY_LINES:
            warnings += 1
            lines.append(f"[WARN] {rel}: {n_lines} lines (> {MAX_MEMORY_LINES})")
        else:
            lines.append(f"[OK]   {rel}: {n_lines}/{MAX_MEMORY_LINES} lines")

    try:
        episodes = _load_episodes()
        counts = Counter(str(ep.get("status", "unknown")) for ep in episodes)
        breakdown = ", ".join(f"{k}={v}" for k, v in sorted(counts.items()))
        lines.append(f"[OK]   database/episodes.json: total={len(episodes)} ({breakdown})")
    except Exception as exc:  # noqa: BLE001
        warnings += 1
        lines.append(f"[WARN] database/episodes.json invalid: {exc}")

    lines.append(f"Summary: {warnings} warning(s)")
    return lines, warnings


def print_status() -> None:
    """Print concise layer metrics."""
    runs_count = len(_iter_run_entries())
    expired_count = len(_find_expired_runs())
    archive_count = (
        sum(1 for p in ARCHIVE_DIR.iterdir() if p.name not in IGNORED_NAMES)
        if ARCHIVE_DIR.exists()
        else 0
    )
    mem_files = sorted(MEMORY_DIR.glob("*.md")) if MEMORY_DIR.exists() else []
    episodes = _load_episodes()
    print(f"workspace/runs/    : {runs_count} entry(s) ({expired_count} >= 72h overdue)")
    print(f"workspace/archive/ : {archive_count} entry(s)")
    print(f"database/memory/   : {len(mem_files)} topic file(s)")
    print(f"database/episodes  : {len(episodes)} episode(s)")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="003-zeroleak-tools 3-layer memory manager")
    parser.add_argument("--archive-expired", action="store_true", help="Archive workspace/runs/ entries >= 72h old")
    parser.add_argument("--dry-run", action="store_true", help="Preview --archive-expired without moving files")
    parser.add_argument("--audit", action="store_true", help="Audit memory caps, pointers, overdue logs, and episodes")
    parser.add_argument("--strict", action="store_true", help="Exit with code 1 if --audit finds any warning")
    parser.add_argument("--status", action="store_true", help="Show current memory layer counts")
    parser.add_argument("--add-episode", action="store_true", help="Add a Note episode to database/episodes.json")
    parser.add_argument("--title", help="Episode title (required for --add-episode)")
    parser.add_argument("--summary", help="Episode summary (required for --add-episode)")
    parser.add_argument("--lesson", help="Episode key lesson (required for --add-episode)")
    parser.add_argument("--tags", default="", help="Comma-separated tags for --add-episode")
    parser.add_argument("--ep-status", default="ready_for_note", help="Status for --add-episode (default: ready_for_note)")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if not any([args.archive_expired, args.audit, args.status, args.add_episode]):
        parser.print_help()
        return 0

    if args.add_episode:
        if not (args.title and args.summary and args.lesson):
            parser.error("--add-episode requires --title, --summary, and --lesson")
        tags = [t.strip() for t in args.tags.split(",") if t.strip()]
        entry = add_episode(args.title, args.summary, args.lesson, tags, status=args.ep_status)
        print(f"Added episode: {entry['id']} ({entry['status']})")

    if args.archive_expired:
        moved = archive_expired_runs(dry_run=args.dry_run)
        prefix = "[DRY-RUN] Would move" if args.dry_run else "Moved"
        print(f"{prefix} {len(moved)} expired entry(s) from workspace/runs/ to workspace/archive/.")

    if args.status:
        print_status()

    if args.audit:
        report, warnings = run_audit()
        print("\n".join(report))
        if args.strict and warnings > 0:
            return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
