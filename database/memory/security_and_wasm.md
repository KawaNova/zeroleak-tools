# セキュリティ・WASM/ブラウザ処理・検証の定石

対象: Zero-Network Policy / CSP / PDF・画像・音声・差分処理 / Dev隔離 / ビルド検証 (`DOC-01〜06`, `exp-zl-001〜017`)
運用ルール: **追記禁止・上書き圧縮（最大80行以内）**

## Zero-Network Policy・CSP・法務免責
- **全ページ完全ゼロ通信（AdSense 全撤去済）**: 全ツールはブラウザ内 JS / WASM / Web Worker のみで処理し、外部 API・GTM・CDN・第三者広告に接続しない。2026-12-27 に `adsbygoogle.js` と `public/ads.txt` をトップ・ハブ・`/guides/`・`/legal/`・`/about/` 含む全ページから撤去済みであり、全ルートを厳格な self-only CSP（`frame-src 'none'`）で統一運用する。
- **Cloudflare Pages `_headers` の鉄則**: `/*` の CSP が子ルートへ継承・結合されるのを防ぐため、各ツールルート (`/<slug>/*`) に **`! Content-Security-Policy`** デタッチを必須前置し、`/sw.js` は `no-cache`、`/_astro/*` は `immutable` とする。
- **検証バナーと免責**: `PerformanceResourceTiming` で外部リクエスト 0 件を確認する実測ピルと F12 Network 検証案内・`/legal/`・`/about/`（404 からの導線含む）を常設。
- **誠実性（過剰表示の排除）**: 実装が伴わない機能名を名乗らない（例: VAD 分割＋手入力を「文字起こし」と謳った `/local-whisper/` は廃止し、`tools.ts`・フッター・sitemap・検証スクリプトまで網羅除去した）。

## ブラウザ完結バイナリ・セキュリティ処理
- **PDF 解除・黒塗り**: 両ツールとも `pdfjs-dist/legacy/build/pdf.mjs` ＋ `new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url)` で動的ワーカー解決（`/_astro/pdf.worker...` ハッシュ直書き禁止）。`fetch(dataUrl)` 禁止（`atob` デコード使用）、描画前白背景初期化、ページ毎 `canvas.width=0; canvas.height=0; page.cleanup()` ＋ 終了時 `pdfDoc.destroy()` 必須。黒塗りは 200〜300DPI Canvas で画素破壊する。
- **EXIF 消去・縦写真・HEIC**: JPEG(`APP1-15/COM`)/PNG(`eXIf/tEXt/iTXt/zTXt/tIME`)/WebP(`EXIF/XMP`) は `Uint8Array/DataView` でロスレス除去し、複数画像は STORE＋CRC32 ZIP 出力。`Orientation != 1` 検出時は横倒し注意警告＋`stripImageMetadataCanvas(bytes, format)` 再描画補正を提示し、ISO BMFF `ftyp` で HEIC を判別して変換案内を出す。
- **Office メタデータ消去**: `docProps/core.xml`・`app.xml`・`custom.xml` を完全消去し、Word/Excel/PPT のコメント・変更履歴内作成者名（`w:author` 等）は構造非破壊で `"Author"` へ匿名化、コメント本文や PPT 発表者ノートは検出警告＋対象範囲を明示する。
- **Canvas モザイク & 透かし**: マスク領域は正規化座標（`0.0〜1.0`）で保持し複数枚へ一括適用、オフスクリーン Canvas で画素直接書換（TouchEvent 登録＋`preventDefault()` 必須）。身分証透かしは千鳥配置＋画像解像度連動フォントスケーリング。
- **HAR/.env マスク & 契約書 Diff & AI 仮名化**: HAR/JSON/`.env` は構文維持で機密値置換。契約書 Diff の `backtrack` は `push`+`reverse()`（`unshift` 禁止）＋ `maxD` 上限ガードでフリーズ防止。AI 仮名化は `{{COMPANY_A}}` 等の連番トークンで往復復元。

## Dev 隔離・Windows 環境・検証コマンド
- **開発資産の本番混入防止**: 検証 HTML 等は `public/` ではなく `dev/` に隔離し、`npm run serve:dev`（`scripts/dev_serve.mjs`）で参照して `dist/` 汚染を防ぐ。メタデータ正本は `src/data/tools.ts`。
- **インフラ 0 円・WebP 最適化**: Cloudflare Pages 静的配信＋Astro `<Image />` でビルド時 WebP 圧縮＋ロード失敗時の絵文字フォールバックを用意（Lighthouse 95〜100）。
- **Windows / 検証**: PowerShell で複雑な `node -e` / `python -c` ワンライナー禁止（`scripts/temp_*.mjs` 等のファイル化→実行→削除）。スマホ幅は CDP `setDeviceMetricsOverride`（375px/412px）で検証。改修後は `npm run build`、`npm run test:ops`（16スイート）に加え、UI・サンプル処理変更時は実ブラウザ操作の `npm run test:e2e`（`scripts/e2e_browser_audit.mjs`）で非同期 `await` 漏れ・ランタイム例外ゼロを必ず確認する。
