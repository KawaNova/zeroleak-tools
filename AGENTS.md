# ZeroLeak Tools 共通運用憲法 (AGENTS.md)

当リポジトリ（`web/003-zeroleak-tools`）の全 AI エージェント（Antigravity / Claude Code / Cursor / Codex）共通の起動正本。

## 0. 全社タスク管理・完了規律 (DEPT_MECHANISMS.md 準拠)
- **指示の確認**: 人間から「HQ_PLANを見て」と合図があったら直下の `HQ_PLAN.md` の完了定義に従う。
- **未完了の管理**: 未完了タスクは直下の `TODO.md`（1枚のみ）で管理し、完了定義を満たしたら該当行を**即座に削除**（`[x]` を残さない）。
- **実績の記録**: 完了履歴は `git log` に一任（完了台帳を作らない）。HQ への相談は `TODO.md` の `## HQに見てほしい` に書く。全社記憶標準: `other-dev/00-hq/docs/MEMORY_STANDARD.md`。

## 1. 絶対地雷 TOP 5
1. **外部データ送信 0 バイト & ツール/404 広告禁止厳守**: 入力ファイル・内容はブラウザ内 JS/WASM/Worker のみで完結させ、外部 API・GTM・外部 CDN を絶対に使わない。**全10ツール実行ページと `/404/`（`noindex`）は `adsbygoogle.js` を含め外部通信 0 件（`frame-src 'none'`）**とし、`public/_headers` の各ツールルートには必ず **`! Content-Security-Policy` デタッチ**を前置する（AdSense 例外はトップ・ハブ・案内ページのみ）。
2. **「見た目だけ黒塗り」禁止**: PDF 注釈や矩形重ねだけの擬似マスクは Ctrl+A で抜かれる。Canvas 画素破壊（200〜300DPI ラスタライズ・フラット画像化）で不可逆処理する。
3. **過剰表示・開発資産混入禁止**: 実装と乖離した機能名（「文字起こし」等）は載せない。検証用 HTML は `public/` ではなく `dev/` に隔離する。
4. **Windows ワンライナー＆簡易幅テスト禁止**: PowerShell で複雑な `node -e` / `python -c` を打たない（一時スクリプト使用）。スマホ確認は `--window-size` ではなく CDP `setDeviceMetricsOverride` で 375px/412px を検証。
5. **ファーストビュー圧迫と薄字禁止**: スマホ 375px でスクロールせずドロップゾーンが見え、h1/リード各2行、横はみ出し 0px、トップ縦 2,000px 以内、本文 `text-slate-700` 以上を守る。

## 2. 長期記憶インデックス (`database/memory/` — 各80行以内・上書き圧縮)

開始時は本ファイルのみ読み、作業に関係するトピックだけをオンデマンドで開く。週1回 `.agents/skills/memory-consolidate/SKILL.md` と `scripts/reflect.py --archive-expired --audit --strict` を回す。

| ファイル | 主な対象テーマ | 参照タイミング |
| :--- | :--- | :--- |
| [security_and_wasm.md](database/memory/security_and_wasm.md) | Zero-Network/CSP・WASM/PDF/画像処理・Dev隔離・検証 | 機能実装・セキュリティ修正・ビルド時 |
| [ui_and_sgo_rules.md](database/memory/ui_and_sgo_rules.md) | モバイル予算・3コマ図解・配色・タイポ・SGO・新ツール | UI 改修・SEO/コピー・新規ツール追加時 |

- **記事ネタ分離**: `database/episodes.json` は note 執筆ネタ専用（実装時は読まない）。
- **やり取り中の知見外部化**: コミット時に原因・回避制約を1行含め、非コード知見・ボツ案は `workspace/runs/memo_YYYYMMDD_<slug>.md` へ退避するか `database/memory/*.md` 更新を提案する（区切りで `episodes.json` への記事ネタ登録も提案）。
- **週次自動定着**: 毎週日曜 22:15（`Asia/Tokyo`）の **`Weekly Memory Consolidate (All Depts)`** が `--check-clean`・`--inspect-runs`・`--recent-commits` で蒸留し、`[LOCKED]` 保護（最大8ファイル）＆`--audit --strict`（`Memory-Consolidated: true` 付与）で限定コミット＆プッシュする。

## 3. 主要コマンド・ツール構成・コミット規律
- 新規/既存ツール改修時は必ず [docs/TOOLS.md](docs/TOOLS.md)（全10ツール構成・6点チェックリスト）を読む。
- 開発プレビュー: `npm run serve:dev`（`scripts/dev_serve.mjs`）
- 改修後の必須検証: `npm run build`、`npm run test:ops`（16スイート PASSED）および機能・UIスクリプト改修時の `npm run test:e2e`（実ブラウザ 12 シナリオ PASSED）
- 完了後: `TODO.md` から該当行を削除し、Conventional Commits（`feat(...)` / `fix(...)` / `refactor(...)`）でコミット（push は指示時）。
