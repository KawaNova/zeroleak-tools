#!/usr/bin/env python3
"""3-layer memory manager and health auditor (v2.1).

Provides:
- --check-clean     : 3-condition guard (git op / memory edits / staged index) -> exit 2 if busy
- --pre-commit      : 2-condition guard before commit (git op / staged index) -> exit 2 if busy
- --inspect-runs    : Context-safe digest of workspace/runs/ (memo_*.md first, 24KB cap, binary-safe)
- --recent-commits  : Idempotent git log since last `Memory-Consolidated: true` commit (14d fallback)
- --archive-expired : Move >72h files from workspace/runs/ to workspace/archive/
- --audit           : Verify line caps, topic count (<=8), index links, [LOCKED] lines, and episodes
- --allow-unlock    : Permit intentional [LOCKED] line edits/deletions during --audit
- --add-episode     : Append a structured Note article episode to database/episodes.json
- --status          : Print concise summary of memory layers
"""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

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
MAX_MEMORY_TOPIC_FILES = 8
MAX_LOCKED_INFO_THRESHOLD = 40
IGNORED_NAMES = {".gitkeep", ".gitignore", "_tmp"}

INSPECT_TOTAL_BUDGET_BYTES = 24 * 1024
MEMO_MAX_BYTES = 16 * 1024
MEMO_MAX_LINES = 300
MEMO_HEAD_TAIL_LINES = 100
RAW_LOG_FULL_MAX_BYTES = 8 * 1024
RAW_LOG_TAIL_LINES = 30
RAW_LOG_MAX_ERROR_LINES = 20
JSON_SUMMARY_KEYS = (
    "summary",
    "error",
    "errors",
    "warning",
    "warnings",
    "metrics",
    "status",
    "result",
    "results",
    "stats",
)

RECENT_COMMITS_MAX = 50
RECENT_COMMITS_FALLBACK_DAYS = 14
CONSOLIDATION_TRAILER = "Memory-Consolidated: true"

GUARD_TARGET_PATHS = (
    "AGENTS.md",
    "CLAUDE.md",
    "database/memory",
    "database/episodes.json",
)
GIT_IN_PROGRESS_MARKERS = (
    "MERGE_HEAD",
    "REBASE_HEAD",
    "rebase-merge",
    "rebase-apply",
    "CHERRY_PICK_HEAD",
    "index.lock",
)
BINARY_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico",
    ".pdf", ".mp4", ".mov", ".avi", ".mp3", ".wav",
    ".zip", ".gz", ".tar", ".7z",
    ".apk", ".aab", ".exe", ".dll", ".pyd", ".pyc",
    ".woff", ".woff2", ".ttf", ".otf",
    ".bin", ".grib2", ".grb2",
}
LOG_ERROR_RE = re.compile(r"(?i)\b(ERROR|WARN|WARNING|Traceback|Exception|FAILED|CRITICAL)\b")
# Protect only lines where [LOCKED] / **[LOCKED]** is at line start or right after a bullet (-/*).
# Mid-sentence mentions (e.g. "説明: `[LOCKED]` とは") must NOT count as locked rules.
_LOCKED_LINE_RE = re.compile(
    r"^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?\[LOCKED\](?:\*\*)?(?:[ \t:]|$)"
)


def _paths_for(root_dir: Path | None = None) -> dict[str, Path]:
    root = (root_dir or ROOT_DIR).resolve()
    db_dir = root / "database"
    ws_dir = root / "workspace"
    return {
        "root": root,
        "database": db_dir,
        "memory": db_dir / "memory",
        "runs": ws_dir / "runs",
        "archive": ws_dir / "archive",
        "episodes": db_dir / "episodes.json",
        "agents": root / "AGENTS.md",
        "claude": root / "CLAUDE.md",
    }


def _run_git(args: list[str], root_dir: Path | None = None) -> subprocess.CompletedProcess[str]:
    cwd = (root_dir or ROOT_DIR).resolve()
    return subprocess.run(
        ["git", "-c", "core.quotepath=false", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )


def _resolve_git_dir(root_dir: Path | None = None) -> Path | None:
    root = (root_dir or ROOT_DIR).resolve()
    res = _run_git(["rev-parse", "--git-dir"], root)
    if res.returncode != 0:
        return None
    raw = res.stdout.strip()
    if not raw:
        return None
    git_path = Path(raw)
    if not git_path.is_absolute():
        git_path = (root / git_path).resolve()
    return git_path


def check_clean(pre_commit: bool = False, root_dir: Path | None = None) -> tuple[bool, list[str]]:
    """Verify safe working tree state before consolidation or commit.

    Conditions checked:
    1. No git operation in progress inside `git rev-parse --git-dir`
    2. (Unless pre_commit=True) No uncommitted edits in GUARD_TARGET_PATHS
    3. No staged changes in index (`git diff --cached --name-only`)
    """
    root = (root_dir or ROOT_DIR).resolve()
    reasons: list[str] = []

    git_dir = _resolve_git_dir(root)
    if git_dir is None:
        reasons.append("not a git repository (git rev-parse --git-dir failed)")
        return False, reasons

    active_markers = [m for m in GIT_IN_PROGRESS_MARKERS if (git_dir / m).exists()]
    if active_markers:
        reasons.append(f"git operation in progress ({', '.join(active_markers)})")

    if not pre_commit:
        st = _run_git(["status", "--porcelain", "--", *GUARD_TARGET_PATHS], root)
        if st.returncode != 0:
            reasons.append(f"git status failed: {st.stderr.strip()}")
        else:
            dirty_lines = [ln.strip() for ln in st.stdout.splitlines() if ln.strip()]
            if dirty_lines:
                preview = "; ".join(dirty_lines[:5])
                extra = f" (+{len(dirty_lines) - 5} more)" if len(dirty_lines) > 5 else ""
                reasons.append(f"uncommitted changes in memory targets: {preview}{extra}")

    staged = _run_git(["diff", "--cached", "--name-only"], root)
    if staged.returncode != 0:
        reasons.append(f"git diff --cached failed: {staged.stderr.strip()}")
    else:
        staged_files = [ln.strip() for ln in staged.stdout.splitlines() if ln.strip()]
        if staged_files:
            preview = ", ".join(staged_files[:5])
            extra = f" (+{len(staged_files) - 5} more)" if len(staged_files) > 5 else ""
            reasons.append(f"staged changes present in index: {preview}{extra}")

    return len(reasons) == 0, reasons


def get_recent_commits(
    max_count: int = RECENT_COMMITS_MAX,
    fallback_days: int = RECENT_COMMITS_FALLBACK_DAYS,
    root_dir: Path | None = None,
) -> tuple[list[str], int]:
    """Fetch commits since the last Memory-Consolidated trailer (or fallback window)."""
    root = (root_dir or ROOT_DIR).resolve()
    head_check = _run_git(["rev-parse", "--verify", "HEAD"], root)
    if head_check.returncode != 0:
        return ["[INFO] No commits in repository yet."], 0

    find_res = _run_git(
        [
            "log",
            "--extended-regexp",
            f"--grep=^{CONSOLIDATION_TRAILER}$",
            "-n",
            "1",
            "--format=%H",
        ],
        root,
    )
    last_hash = find_res.stdout.strip() if find_res.returncode == 0 else ""

    use_range = False
    if last_hash:
        anc = _run_git(["merge-base", "--is-ancestor", last_hash, "HEAD"], root)
        use_range = anc.returncode == 0

    lines: list[str] = ["=== Recent Commits for Distillation ==="]
    if use_range:
        cnt_res = _run_git(["rev-list", "--count", f"{last_hash}..HEAD"], root)
        total = int(cnt_res.stdout.strip()) if cnt_res.returncode == 0 and cnt_res.stdout.strip().isdigit() else 0
        short_hash = last_hash[:8]
        if total == 0:
            lines.append(f"[INFO] No new commits since last consolidation ({short_hash}).")
            return lines, 0
        lines.append(f"[INFO] Range: {short_hash}..HEAD (total={total}, limit={max_count})")
        if total > max_count:
            lines.append(f"[WARN] {total} commits since {short_hash}; showing latest {max_count}.")
        log_res = _run_git(
            ["log", f"{last_hash}..HEAD", f"--max-count={max_count}", "--stat", "--format=medium"],
            root,
        )
    else:
        lines.append(
            f'[INFO] No ancestor "{CONSOLIDATION_TRAILER}" commit found; falling back to --since="{fallback_days} days ago".'
        )
        log_res = _run_git(
            ["log", f"--since={fallback_days} days ago", f"--max-count={max_count}", "--stat", "--format=medium"],
            root,
        )

    if log_res.returncode != 0:
        lines.append(f"[WARN] git log failed: {log_res.stderr.strip()}")
        return lines, 1

    body = log_res.stdout.rstrip()
    if body:
        lines.append(body)
    else:
        lines.append("(no commits in fallback window)")
    return lines, 0


def _iter_run_entries(runs_dir: Path | None = None) -> list[Path]:
    """Return top-level files and subdirectories under workspace/runs/ excluding IGNORED_NAMES."""
    target = runs_dir or RUNS_DIR
    if not target.exists():
        return []
    return sorted(
        p for p in target.iterdir()
        if (p.is_file() or p.is_dir()) and p.name not in IGNORED_NAMES
    )


def _iter_run_files(runs_dir: Path | None = None) -> list[Path]:
    """Return all files in workspace/runs/ (including inside non-ignored subdirectories)."""
    target = runs_dir or RUNS_DIR
    files: list[Path] = []
    for entry in _iter_run_entries(target):
        if entry.is_file():
            files.append(entry)
        elif entry.is_dir():
            for child in sorted(entry.rglob("*")):
                if child.is_file() and not any(part in IGNORED_NAMES for part in child.relative_to(target).parts):
                    files.append(child)
    return sorted(files)


def _entry_mtime(path: Path) -> float:
    mtime = path.stat().st_mtime
    if path.is_dir():
        for child in path.rglob("*"):
            if child.is_file():
                mtime = max(mtime, child.stat().st_mtime)
    return mtime


def _is_binary_file(path: Path) -> bool:
    if path.suffix.lower() in BINARY_EXTENSIONS:
        return True
    try:
        with path.open("rb") as fh:
            sample = fh.read(8192)
    except OSError:
        return True
    if not sample:
        return False
    if b"\x00" in sample:
        return True
    ctrl = sum(1 for b in sample if b < 32 and b not in (9, 10, 11, 12, 13))
    if ctrl / len(sample) > 0.30:
        return True
    # Check UTF-8 validity, trimming up to 3 trailing incomplete multi-byte bytes
    for trim in range(4):
        chunk = sample if trim == 0 else sample[:-trim]
        if not chunk:
            break
        try:
            chunk.decode("utf-8", errors="strict")
            return False
        except UnicodeDecodeError:
            continue
    return True


def _clip_utf8_text(text: str, max_bytes: int, marker: str = "\n... [TRUNCATED: 24KB budget] ...") -> str:
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    marker_bytes = len(marker.encode("utf-8"))
    keep = max(0, max_bytes - marker_bytes)
    clipped = encoded[:keep].decode("utf-8", errors="ignore")
    return clipped + marker


def _format_memo_section(path: Path, size: int, mtime_iso: str, label: str | None = None) -> str:
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    name = label or path.name
    header = f"--- [MEMO] {name} ({size} bytes, mtime={mtime_iso}) ---"
    if size > MEMO_MAX_BYTES or len(lines) > MEMO_MAX_LINES:
        head = lines[:MEMO_HEAD_TAIL_LINES]
        tail = lines[-MEMO_HEAD_TAIL_LINES:]
        warn = f"... [WARN: memo truncated ({len(lines)} lines, {size} bytes); showing head {MEMO_HEAD_TAIL_LINES} + tail {MEMO_HEAD_TAIL_LINES}] ..."
        body = "\n".join([*head, warn, *tail])
    else:
        body = text.rstrip()
    return f"{header}\n{body}"


def _format_non_memo_section(path: Path, size: int, mtime_iso: str, label: str | None = None) -> str:
    name = label or path.name
    header = f"--- [LOG] {name} ({size} bytes, mtime={mtime_iso}) ---"
    if size <= RAW_LOG_FULL_MAX_BYTES:
        text = path.read_text(encoding="utf-8", errors="replace").rstrip()
        return f"{header}\n{text}"

    if path.suffix.lower() == ".json":
        try:
            data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
            parts: list[str] = [header]
            if isinstance(data, dict):
                keys = list(data.keys())
                parts.append(f"JSON object: {len(keys)} key(s): {', '.join(map(str, keys[:30]))}")
                for key in JSON_SUMMARY_KEYS:
                    if key in data:
                        snippet = json.dumps(data[key], ensure_ascii=False, indent=2)
                        if len(snippet) > 2048:
                            snippet = snippet[:2048] + "\n... [truncated]"
                        parts.append(f"[{key}]: {snippet}")
            elif isinstance(data, list):
                parts.append(f"JSON array: {len(data)} item(s)")
                if data:
                    sample = json.dumps(data[:2], ensure_ascii=False, indent=2)
                    if len(sample) > 2048:
                        sample = sample[:2048] + "\n... [truncated]"
                    parts.append(f"sample[0..1]: {sample}")
            else:
                parts.append(f"JSON {type(data).__name__}: {str(data)[:512]}")
            return "\n".join(parts)
        except Exception:  # noqa: BLE001
            pass

    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    err_lines = [f"L{idx + 1}: {ln}" for idx, ln in enumerate(lines) if LOG_ERROR_RE.search(ln)]
    parts = [header, f"Total lines: {len(lines)} (> 8KB raw log; excerpt mode)"]
    if err_lines:
        parts.append(f"Error/Warn matches ({min(len(err_lines), RAW_LOG_MAX_ERROR_LINES)}/{len(err_lines)}):")
        parts.extend(err_lines[:RAW_LOG_MAX_ERROR_LINES])
    parts.append(f"Tail (last {min(len(lines), RAW_LOG_TAIL_LINES)} lines):")
    parts.extend(lines[-RAW_LOG_TAIL_LINES:])
    return "\n".join(parts)


def inspect_runs(total_budget: int = INSPECT_TOTAL_BUDGET_BYTES, runs_dir: Path | None = None) -> list[str]:
    """Return a context-safe digest of workspace/runs/ with memo_*.md prioritized."""
    base_dir = runs_dir or RUNS_DIR
    files = _iter_run_files(base_dir)
    if not files:
        return ["=== workspace/runs/ Digest ===", "(no run files or memos found)"]

    memos = [p for p in files if p.name.startswith("memo_") and p.suffix.lower() == ".md"]
    others = [p for p in files if p not in memos]
    memos.sort(key=lambda p: (-p.stat().st_mtime, p.relative_to(base_dir).as_posix()))
    others.sort(key=lambda p: (-p.stat().st_mtime, p.relative_to(base_dir).as_posix()))
    ordered = [*memos, *others]

    out: list[str] = [
        f"=== workspace/runs/ Digest (memos={len(memos)}, logs={len(others)}, budget={total_budget // 1024}KB) ==="
    ]
    used_bytes = len((out[0] + "\n").encode("utf-8"))

    for idx, path in enumerate(ordered):
        rel_label = path.relative_to(base_dir).as_posix()
        st = path.stat()
        size = st.st_size
        mtime_iso = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).astimezone().isoformat(timespec="seconds")

        if _is_binary_file(path):
            section = f"--- [BINARY] {rel_label} ({size} bytes, mtime={mtime_iso}) — skipped"
            sec_bytes = len((section + "\n").encode("utf-8"))
            if used_bytes + sec_bytes <= total_budget or idx == 0:
                out.append(section)
                used_bytes += sec_bytes
            else:
                out.append(f"[OMITTED: budget reached] {rel_label} ({size} bytes, binary)")
            continue

        is_memo = path in memos
        section = (
            _format_memo_section(path, size, mtime_iso, label=rel_label)
            if is_memo
            else _format_non_memo_section(path, size, mtime_iso, label=rel_label)
        )
        sec_bytes = len((section + "\n").encode("utf-8"))
        remaining = total_budget - used_bytes

        if sec_bytes <= remaining:
            out.append(section)
            used_bytes += sec_bytes
        elif remaining >= 256:
            clipped = _clip_utf8_text(section, remaining - 1)
            out.append(clipped)
            used_bytes += len((clipped + "\n").encode("utf-8"))
        else:
            out.append(f"[OMITTED: 24KB budget reached] {rel_label} ({size} bytes, mtime={mtime_iso})")

    return out


def _find_expired_runs(now: float | None = None, runs_dir: Path | None = None) -> list[Path]:
    current = now if now is not None else time.time()
    return [
        p for p in _iter_run_entries(runs_dir)
        if (current - _entry_mtime(p)) >= RETENTION_SECONDS
    ]


def _unique_archive_dest(src: Path, archive_dir: Path | None = None) -> Path:
    target_archive = archive_dir or ARCHIVE_DIR
    dest = target_archive / src.name
    if not dest.exists():
        return dest
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    if src.is_dir():
        return target_archive / f"{src.name}_{stamp}"
    return target_archive / f"{src.stem}_{stamp}{src.suffix}"


def archive_expired_runs(dry_run: bool = False, root_dir: Path | None = None) -> list[tuple[Path, Path]]:
    """Move files older than 72 hours from workspace/runs/ to workspace/archive/."""
    paths = _paths_for(root_dir)
    paths["archive"].mkdir(parents=True, exist_ok=True)
    expired = _find_expired_runs(runs_dir=paths["runs"])
    moved: list[tuple[Path, Path]] = []
    for src in expired:
        dest = _unique_archive_dest(src, archive_dir=paths["archive"])
        if not dry_run:
            shutil.move(str(src), str(dest))
        moved.append((src, dest))
    return moved


def _count_lines(path: Path) -> int:
    with path.open("r", encoding="utf-8", errors="replace") as fh:
        return sum(1 for _ in fh)


def _load_episodes(episodes_file: Path | None = None) -> list[dict]:
    target = episodes_file or EPISODES_FILE
    if not target.exists():
        return []
    with target.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, list):
        raise ValueError(f"{target} must contain a JSON array")
    return data


def add_episode(
    title: str,
    summary: str,
    lesson: str,
    tags: list[str],
    status: str = "ready_for_note",
    root_dir: Path | None = None,
) -> dict:
    """Append a structured Note episode entry to database/episodes.json."""
    ep_file = _paths_for(root_dir)["episodes"]
    episodes = _load_episodes(ep_file)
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
    ep_file.parent.mkdir(parents=True, exist_ok=True)
    with ep_file.open("w", encoding="utf-8") as fh:
        json.dump(episodes, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    return entry


def _extract_locked_lines(text: str) -> Counter[str]:
    """Count protected [LOCKED] lines (order-independent; CRLF/outer whitespace normalized).

    A line is protected only when `[LOCKED]` / `**[LOCKED]**` appears at the line start
    or immediately after a bullet marker (`-` / `*`). Mid-sentence mentions are ignored.
    """
    return Counter(
        line.strip()
        for line in text.splitlines()
        if _LOCKED_LINE_RE.match(line)
    )


def _audit_locked_protection(
    root: Path,
    mem_files: list[Path],
    allow_unlock: bool,
) -> tuple[list[str], int]:
    """Verify [LOCKED] lines against HEAD (skipping brand-new files not in HEAD)."""
    lines: list[str] = []
    warnings = 0

    head_ok = _run_git(["rev-parse", "--verify", "HEAD"], root).returncode == 0
    head_rels: set[str] = set()
    if head_ok:
        ls_res = _run_git(["ls-tree", "-r", "--name-only", "HEAD", "--", "database/memory"], root)
        if ls_res.returncode == 0:
            head_rels = {
                ln.strip() for ln in ls_res.stdout.splitlines()
                if ln.strip().endswith(".md")
            }

    curr_by_rel = {mem.relative_to(root).as_posix(): mem for mem in mem_files}

    for rel in sorted(curr_by_rel.keys() | head_rels):
        if rel not in head_rels:
            # Brand-new topic file not yet in HEAD
            if rel in curr_by_rel:
                curr_locked = _extract_locked_lines(
                    curr_by_rel[rel].read_text(encoding="utf-8", errors="replace")
                )
                if sum(curr_locked.values()) > MAX_LOCKED_INFO_THRESHOLD:
                    lines.append(
                        f"[INFO] {rel}: {sum(curr_locked.values())} [LOCKED] lines (> {MAX_LOCKED_INFO_THRESHOLD}); avoid over-locking"
                    )
            continue

        show_res = _run_git(["show", f"HEAD:{rel}"], root)
        if show_res.returncode != 0:
            continue
        head_locked = _extract_locked_lines(show_res.stdout)

        if rel not in curr_by_rel:
            if head_locked and not allow_unlock:
                warnings += 1
                lines.append(
                    f"[WARN] {rel}: deleted file contained {sum(head_locked.values())} [LOCKED] line(s) (pass --allow-unlock if intentional)"
                )
            continue

        curr_text = curr_by_rel[rel].read_text(encoding="utf-8", errors="replace")
        curr_locked = _extract_locked_lines(curr_text)
        missing = head_locked - curr_locked
        if missing and not allow_unlock:
            warnings += 1
            lines.append(
                f"[WARN] {rel}: {sum(missing.values())} [LOCKED] line(s) missing or modified (pass --allow-unlock if intentional)"
            )
        if sum(curr_locked.values()) > MAX_LOCKED_INFO_THRESHOLD:
            lines.append(
                f"[INFO] {rel}: {sum(curr_locked.values())} [LOCKED] lines (> {MAX_LOCKED_INFO_THRESHOLD}); avoid over-locking"
            )

    return lines, warnings


def run_audit(allow_unlock: bool = False, root_dir: Path | None = None) -> tuple[list[str], int]:
    """Audit memory constraints and return formatted report lines plus warning count."""
    paths = _paths_for(root_dir)
    root = paths["root"]
    lines: list[str] = ["=== Memory Architecture Audit ==="]
    warnings = 0

    all_runs = _iter_run_entries(paths["runs"])
    expired_runs = _find_expired_runs(runs_dir=paths["runs"])
    if expired_runs:
        warnings += 1
        lines.append(
            f"[WARN] workspace/runs/: {len(expired_runs)}/{len(all_runs)} entries >= 72h overdue for archive"
        )
    else:
        lines.append(
            f"[OK]   workspace/runs/: 0/{len(all_runs)} overdue entries"
        )

    agents_text = ""
    if paths["agents"].exists():
        agents_text = paths["agents"].read_text(encoding="utf-8", errors="replace")
        agents_lines = _count_lines(paths["agents"])
        if agents_lines > MAX_AGENTS_LINES:
            warnings += 1
            lines.append(f"[WARN] AGENTS.md: {agents_lines} lines (> {MAX_AGENTS_LINES})")
        else:
            lines.append(f"[OK]   AGENTS.md: {agents_lines}/{MAX_AGENTS_LINES} lines")
    else:
        warnings += 1
        lines.append("[WARN] AGENTS.md: missing")

    if paths["claude"].exists():
        claude_text = paths["claude"].read_text(encoding="utf-8", errors="replace").strip()
        if "@AGENTS.md" in claude_text:
            lines.append("[OK]   CLAUDE.md: points to @AGENTS.md")
        else:
            warnings += 1
            lines.append("[WARN] CLAUDE.md: missing @AGENTS.md pointer")
    else:
        warnings += 1
        lines.append("[WARN] CLAUDE.md: missing")

    mem_files = sorted(paths["memory"].glob("*.md")) if paths["memory"].exists() else []
    if not mem_files:
        warnings += 1
        lines.append("[WARN] database/memory/: no topic markdown files found")
    elif len(mem_files) > MAX_MEMORY_TOPIC_FILES:
        warnings += 1
        lines.append(
            f"[WARN] database/memory/: {len(mem_files)} topic files (> {MAX_MEMORY_TOPIC_FILES}); consolidate topics"
        )
    else:
        lines.append(
            f"[OK]   database/memory/: {len(mem_files)}/{MAX_MEMORY_TOPIC_FILES} topic files"
        )

    for mem in mem_files:
        n_lines = _count_lines(mem)
        rel = mem.relative_to(root).as_posix()
        if n_lines > MAX_MEMORY_LINES:
            warnings += 1
            lines.append(f"[WARN] {rel}: {n_lines} lines (> {MAX_MEMORY_LINES})")
        else:
            lines.append(f"[OK]   {rel}: {n_lines}/{MAX_MEMORY_LINES} lines")

        if agents_text and f"database/memory/{mem.name}" not in agents_text:
            warnings += 1
            lines.append(f"[WARN] AGENTS.md: missing index link for database/memory/{mem.name}")

    locked_lines, locked_warnings = _audit_locked_protection(root, mem_files, allow_unlock)
    lines.extend(locked_lines)
    warnings += locked_warnings

    try:
        episodes = _load_episodes(paths["episodes"])
        counts = Counter(str(ep.get("status", "unknown")) for ep in episodes)
        breakdown = ", ".join(f"{k}={v}" for k, v in sorted(counts.items()))
        lines.append(f"[OK]   database/episodes.json: total={len(episodes)} ({breakdown})")
    except Exception as exc:  # noqa: BLE001
        warnings += 1
        lines.append(f"[WARN] database/episodes.json invalid: {exc}")

    lines.append(f"Summary: {warnings} warning(s)")
    return lines, warnings


def print_status(root_dir: Path | None = None) -> None:
    """Print concise layer metrics."""
    paths = _paths_for(root_dir)
    runs_count = len(_iter_run_entries(paths["runs"]))
    expired_count = len(_find_expired_runs(runs_dir=paths["runs"]))
    archive_count = (
        sum(1 for p in paths["archive"].iterdir() if (p.is_file() or p.is_dir()) and p.name not in IGNORED_NAMES)
        if paths["archive"].exists()
        else 0
    )
    mem_files = sorted(paths["memory"].glob("*.md")) if paths["memory"].exists() else []
    episodes = _load_episodes(paths["episodes"])
    print(f"workspace/runs/    : {runs_count} entry(s) ({expired_count} >= 72h overdue)")
    print(f"workspace/archive/ : {archive_count} entry(s)")
    print(f"database/memory/   : {len(mem_files)}/{MAX_MEMORY_TOPIC_FILES} topic file(s)")
    print(f"database/episodes  : {len(episodes)} episode(s)")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="01-ai-lab 3-layer memory manager (v2.1)")
    parser.add_argument("--check-clean", action="store_true", help="Run 3-condition concurrency guard (exit 2 if busy)")
    parser.add_argument("--pre-commit", action="store_true", help="Run 2-condition pre-commit guard (git op + staged index)")
    parser.add_argument("--inspect-runs", action="store_true", help="Print memo-first, 24KB-capped digest of workspace/runs/")
    parser.add_argument("--recent-commits", action="store_true", help="Show commits since last Memory-Consolidated commit")
    parser.add_argument("--archive-expired", action="store_true", help="Archive workspace/runs/ files >= 72h old")
    parser.add_argument("--dry-run", action="store_true", help="Preview --archive-expired without moving files")
    parser.add_argument("--audit", action="store_true", help="Audit caps, pointers, [LOCKED] lines, and episodes")
    parser.add_argument("--allow-unlock", action="store_true", help="Allow intentional [LOCKED] edits/deletions during --audit")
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

    has_action = any([
        args.check_clean,
        args.pre_commit,
        args.inspect_runs,
        args.recent_commits,
        args.archive_expired,
        args.audit,
        args.status,
        args.add_episode,
    ])
    if not has_action:
        parser.print_help()
        return 0

    if args.check_clean or args.pre_commit:
        ok, reasons = check_clean(pre_commit=args.pre_commit)
        mode = "pre-commit" if args.pre_commit else "pre-run"
        if not ok:
            print(f"[SKIP] Guard blocked ({mode}):")
            for reason in reasons:
                print(f"  - {reason}")
            return 2
        print(f"[OK]   Clean guard passed ({mode})")

    if args.add_episode:
        if not (args.title and args.summary and args.lesson):
            parser.error("--add-episode requires --title, --summary, and --lesson")
        tags = [t.strip() for t in args.tags.split(",") if t.strip()]
        entry = add_episode(args.title, args.summary, args.lesson, tags, status=args.ep_status)
        print(f"Added episode: {entry['id']} ({entry['status']})")

    if args.inspect_runs:
        print("\n".join(inspect_runs()))

    if args.recent_commits:
        lines, rc = get_recent_commits()
        print("\n".join(lines))
        if rc != 0:
            return rc

    if args.archive_expired:
        moved = archive_expired_runs(dry_run=args.dry_run)
        prefix = "[DRY-RUN] Would move" if args.dry_run else "Moved"
        print(f"{prefix} {len(moved)} expired file(s) from workspace/runs/ to workspace/archive/.")

    if args.status:
        print_status()

    if args.audit:
        report, warnings = run_audit(allow_unlock=args.allow_unlock)
        print("\n".join(report))
        if args.strict and warnings > 0:
            return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
