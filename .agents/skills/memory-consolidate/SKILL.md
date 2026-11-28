---
name: memory-consolidate
description: Run weekly sleep consolidation for the 3-layer memory architecture: archive expired workspace/runs/ logs (>72h), distill recent git history into overwrite-compressed database/memory/*.md topics (<=80 lines each), update episode statuses, and audit AGENTS.md / CLAUDE.md health.
---

# Memory Consolidate Skill (週次睡眠メンテナンス)

## 目的
短期ログ (`workspace/runs/`) の肥大化と長期知見の散逸を防ぎ、どの AI ツール（Antigravity / Claude Code / Cursor / Codex）から起動しても常に最小トークンで最新・正確な知見を読み込める状態を維持する。

## 実行手順

1. **72時間超過ログの退避と現状監査**
   ```powershell
   python scripts/reflect.py --archive-expired --audit --status
   ```
   - `workspace/runs/` にある 72時間以上前のファイル・ディレクトリが `workspace/archive/` へ非破壊移動されたこと、`AGENTS.md`・`database/memory/*.md`・`CLAUDE.md` の状態を確認する。

2. **直近の差分・エピソードを確認**
   - `git log -n 20 --stat` で、前回の記憶整理以降に増えた実装・失敗談・回避策を洗い出す。
   - `database/episodes.json` がある場合は、記事化済み (`draft` → `used` 等) のステータス更新漏れがあれば整理する。

3. **トピック別記憶ファイルの上書き圧縮 (`database/memory/*.md`)**
   - **重要**: 末尾への追記は禁止。古い仮説や廃止手法は削り、**上書き圧縮**する。
   - 各ファイルは厳密に **80行以内** に収める。
   - 汎用化しすぎるトピックが出たら `AGENTS.md` の `## 2. 長期記憶インデックス` へ1行追加しつつ新トピックファイルを切る。

4. **憲法・地雷リストの鮮度点検 (`AGENTS.md` / `CLAUDE.md`)**
   - `AGENTS.md` は **100行以内** を厳守する。
   - 全般共通の致命的な罠が増えた場合のみ `## 1. 絶対地雷 TOP 5` を入れ替える（5項目固定）。
   - `CLAUDE.md` は `@AGENTS.md` ポインタのみ維持する。

5. **厳格監査とコミット**
   ```powershell
   python scripts/reflect.py --audit --strict
   ```
   - すべての `[OK]` を確認したら変更をコミットする（push は人間の指示があるときだけ）。
