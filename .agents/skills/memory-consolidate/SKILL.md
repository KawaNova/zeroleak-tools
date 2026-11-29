---
name: memory-consolidate
description: Run weekly sleep consolidation for the 3-layer memory architecture: archive expired workspace/runs/ logs (>72h), distill recent git history into overwrite-compressed database/memory/*.md topics (<=80 lines each), update episode statuses, and audit AGENTS.md / CLAUDE.md health.
---

# Memory Consolidate Skill (週次睡眠メンテナンス)

## 目的
短期ログ (`workspace/runs/`) の肥大化と長期知見の散逸を防ぎ、どの AI ツール（Antigravity / Claude Code / Cursor / Codex）から起動しても常に最小トークンで最新・正確な知見を読み込める状態を維持する。

## 実行手順

1. **現状監査と短期ログ・メモの事前読込（退避前）**
   ```powershell
   python scripts/reflect.py --status --audit
   ```
   - **重要**: ここではまだ `--archive-expired` を実行しない（週次バッチで 4〜6 日前の `memo_*.md` が蒸留前に退避されるのを防ぐため）。
   - `workspace/runs/` 内の全ファイル・ディレクトリ（特に作業メモ `memo_*.md` や直近の実行ログ）を読み込み、未反映の調査結果・ボツ案・環境制約を抽出する。

2. **直近の差分確認・記事ネタ候補の自動発掘とステータス同期**
   - `git log -n 20 --stat` および前回整理以降に追加・更新された `docs/` 等を確認し、新しい実装・失敗談・回避策・ベンチマークを洗い出す。
   - `database/episodes.json` を利用する部署では、次の 2 点を行う:
     - **ステータス自動同期**: 記事下書き済み／公開済みのエントリがあればステータスを更新漏れなく同期する（`ready_for_note` → `drafted` / `published`、`draft` → `used` 等）。
     - **拾い漏れネタ候補の自動発掘**: 直近のコミット・検証に具体的な実測値や失敗→解決の教訓があり未登録のものは、重複を避けて `candidate` として登録する。
       ```powershell
       python scripts/reflect.py --add-episode --title "タイトル" --summary "概要" --lesson "教訓" --tags "tag1,tag2" --ep-status candidate
       ```

3. **トピック別記憶ファイルの上書き圧縮 (`database/memory/*.md`)**
   - **重要**: 末尾への追記は禁止。手順 1（`workspace/runs/memo_*.md`）と手順 2（`git log`・`episodes.json`）から再利用可能な知見・制約を抽出し、古い仮説や廃止手法は削って**上書き圧縮**する。
   - 各ファイルは厳密に **80行以内** に収める。
   - 汎用化しすぎるトピックが出たら `AGENTS.md` の `## 2. 長期記憶インデックス` へ1行追加しつつ新トピックファイルを切る。

4. **憲法・地雷リストの鮮度点検 (`AGENTS.md` / `CLAUDE.md`)**
   - `AGENTS.md` は **100行以内** を厳守する。
   - 全般共通の致命的な罠が増えた場合のみ `## 1. 絶対地雷 TOP 5` を入れ替える（5項目固定）。
   - `CLAUDE.md` は `@AGENTS.md` ポインタのみ維持する。

5. **72時間超過ログの退避・厳格監査・限定コミット＆安全プッシュ**
   ```powershell
   python scripts/reflect.py --archive-expired
   python scripts/reflect.py --audit --strict
   ```
   - すべての `[OK]`（終了コード `0`）を確認する。
   - 作業中の未追跡・他ファイルを巻き込まないため **`git add -A` は禁止**。記憶関連ファイル（`AGENTS.md`・`CLAUDE.md`・`database/memory/*.md`・`database/episodes.json` 等）のみ明示ステージングし、要旨1行を添えてコミット＆`origin` へプッシュする（全社バッチ時は `00-hq/ops/scripts/all_depts_memory_ops.py safe-commit-push` を使用する）。
