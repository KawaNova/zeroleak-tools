---
name: memory-consolidate
description: Run weekly sleep consolidation for the 3-layer memory architecture: check concurrency guards, inspect runs safely, distill idempotent git history into overwrite-compressed database/memory/*.md topics (<=80 lines each) preserving [LOCKED] rules, update episode statuses, archive >72h logs, and audit AGENTS.md / CLAUDE.md health.
---

# Memory Consolidate Skill (週次睡眠メンテナンス v2.1)

## 目的
短期ログ (`workspace/runs/`) の肥大化と長期知見の散逸を防ぎ、どの AI ツール（Antigravity / Claude Code / Cursor / Codex）から起動しても常に最小トークンで最新・正確な知見を読み込める状態を維持する。

## 実行手順

0. **排他ガード（人間作業との競合防止）**
   ```powershell
   python scripts/reflect.py --check-clean
   ```
   - 終了コード **`2`（`[SKIP]`）** の場合（Git マージ/リベース進行中、記憶対象ファイルに未コミット変更あり、または Index に別ファイルがステージング済み）は、**一切の編集・退避・コミットを行わず即座に安全終了**し、スキップ理由のみ報告する。

1. **現状監査と短期ログ・メモの安全読込（退避前）**
   ```powershell
   python scripts/reflect.py --status --audit
   python scripts/reflect.py --inspect-runs
   ```
   - **重要**: ここではまだ `--archive-expired` を実行しない（週次バッチで 4〜6 日前の `memo_*.md` が蒸留前に退避されるのを防ぐため）。
   - `workspace/runs/` は生ファイルを直接全読込せず、必ず `--inspect-runs` の出力を使う（`memo_*.md` を最優先で全文表示し、8KB 超の生ログ・JSON は自動抜粋、バイナリはスキップ、合計 24KB 上限）。

2. **冪等な差分確認・記事ネタ候補の自動発掘とステータス同期**
   ```powershell
   python scripts/reflect.py --recent-commits
   ```
   - `Memory-Consolidated: true` トレイラーを起点とした `<last_hash>..HEAD`（本文＋`--stat`、上限 50 件／未検出時は 14 日間フォールバック）と、関連する `docs/` 等を確認する。
   - `database/episodes.json` を利用する部署では、次の 2 点を行う:
     - **ステータス自動同期**: 記事下書き済み／公開済みのエントリがあればステータスを更新漏れなく同期する（`ready_for_note` → `drafted` / `published`、`draft` → `used` 等）。
     - **拾い漏れネタ候補の自動発掘**: 直近のコミット・検証に具体的な実測値や失敗→解決の教訓があり未登録のものは、重複を避けて `candidate` として登録する。
       ```powershell
       python scripts/reflect.py --add-episode --title "タイトル" --summary "概要" --lesson "教訓" --tags "tag1,tag2" --ep-status candidate
       ```

3. **トピック別記憶ファイルの上書き圧縮 (`database/memory/*.md`)**
   - **重要**: 末尾への追記は禁止。手順 1（`--inspect-runs`）と手順 2（`--recent-commits`・`episodes.json`）から再利用可能な知見・制約を抽出し、古い仮説や廃止手法は削って**上書き圧縮**する。
   - **`[LOCKED]` 保護ルール**: `[LOCKED]` タグが付いた行・ルールは削除や意味改変をしてはならない（圧縮時は通常行から優先整理し、解除は人間の明示指示時のみ `--allow-unlock` で行う）。
   - 各ファイルは厳密に **80行以内**、トピックファイル数は **最大 8 ファイル（推奨 6 以内）** に収める。新トピックを追加した場合は `AGENTS.md` の `## 2. 長期記憶インデックス` へリンクを追記する。

4. **憲法・地雷リストの鮮度点検 (`AGENTS.md` / `CLAUDE.md`)**
   - `AGENTS.md` は **100行以内** を厳守する。
   - 全般共通の致命的な罠が増えた場合のみ `## 1. 絶対地雷 TOP 5` を入れ替える（5項目固定）。
   - `CLAUDE.md` は `@AGENTS.md` ポインタのみ維持する。

5. **72時間超過ログの退避・厳格監査・コミット前ガード・限定コミット＆安全プッシュ**
   ```powershell
   python scripts/reflect.py --archive-expired
   python scripts/reflect.py --audit --strict
   python scripts/reflect.py --pre-commit
   ```
   - `--audit --strict` が `[OK]`（終了コード `0`、`[LOCKED]` 保護・トピック上限・目次リンク含む）であること、および `--pre-commit`（Git 操作進行中＋ステージング汚染なし）が終了コード `0` であることを確認する（`--pre-commit` が `2` ならコミットせず中断）。
   - 作業中の未追跡・他ファイルを巻き込まないため **`git add -A` は禁止**。記憶関連ファイル（`AGENTS.md`・`CLAUDE.md`・`database/memory/*.md`・`database/episodes.json` 等）のみ明示ステージングし、本文末尾に単独行トレイラー **`Memory-Consolidated: true`** を付与してコミット＆`origin` へプッシュする（全社バッチ時は `00-hq/ops/scripts/all_depts_memory_ops.py safe-commit-push --consolidate` を使用する）。
