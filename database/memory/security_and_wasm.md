# セキュリティ・WASM/ブラウザ処理・検証の定石

対象: Zero-Network Policy / CSP / PDF・画像・音声・差分処理 / Dev隔離 / ビルド検証 (`DOC-01〜06`, `exp-zl-001〜017`)
運用ルール: **追記禁止・上書き圧縮（最大80行以内）**

## Zero-Network Policy・CSP・法務免責
- **サーバー送信 0 バイト**: 全ツールはブラウザ内 JS / WASM / Web Worker のみで処理し、外部 API・GTM・サードパーティ CDN（HuggingFace 等の巨大モデル含む）に接続しない。`connect-src` は自ドメイン＋`blob:`/`data:`＋広告（AdSense/DoubleClick）のみとし、表記は「外部通信ゼロ」ではなく「ファイル・入力内容の送信 0 バイト」。
- **検証バナーと免責**: ファーストビューに F12 Network タブ検証バナーを常設。全サイトで `/legal/`（完全免責・利用規約・プライバシーポリシー・正当な権限者前提）を必置。
- **誠実性（過剰表示の排除）**: 実装が伴わない機能名を名乗らない（例: VAD 分割＋手入力を「文字起こし」と謳った `/local-whisper/` は廃止し、`tools.ts`・フッター・sitemap・検証スクリプトまで網羅除去した）。

## ブラウザ完結バイナリ・セキュリティ処理
- **PDF 解除・黒塗り**: パスワード解除は `pdfjs-dist`（復号・300DPI Canvas）＋ `pdf-lib` で再構築。黒塗りは注釈や矩形重ね（Ctrl+A で抜ける）を禁止し、座標突合後に 200〜300DPI Canvas で `#000000` 画素破壊してテキスト層を持たない画像 PDF として再結合する。
- **EXIF ロスレス消去 & ZIP**: JPEG(`APP1-15/COM`)/PNG(`eXIf/tEXt/iTXt/zTXt/tIME`)/WebP(`EXIF/XMP`) は `Uint8Array/DataView` でチャンク解析・除去（Canvas 再圧縮禁止）。複数画像は STORE 方式＋CRC32 の純粋 TS 製 ZIP で出力。
- **Canvas モザイク & 透かし**: マスク領域は正規化座標（`0.0〜1.0`）で保持し複数枚へ一括適用、オフスクリーン Canvas で画素直接書換（TouchEvent 登録＋`preventDefault()` 必須）。身分証透かしは千鳥配置＋画像解像度連動フォントスケーリング。
- **HAR/.env マスク & 契約書 Diff & AI 仮名化**: HAR/JSON/`.env` は構文を壊さず機密値のみ置換。契約書 Diff は純粋 TS の Myers Diff で文字単位インライン比較。プロンプト匿名化は `{{COMPANY_A}}` 等の連番トークンで往復デトークン化する。

## Dev 隔離・Windows 環境・検証コマンド
- **開発資産の本番混入防止**: 検証 HTML 等は `public/` ではなく `dev/` に隔離し、`npm run serve:dev`（`scripts/dev_serve.mjs`）で参照して `dist/` 汚染を防ぐ。メタデータ正本は `src/data/tools.ts`。
- **インフラ 0 円・WebP 最適化**: Cloudflare Pages 静的配信＋Astro `<Image />` でビルド時 WebP 圧縮＋ロード失敗時の絵文字フォールバックを用意（Lighthouse 95〜100）。
- **Windows / 検証**: PowerShell で複雑な `node -e` / `python -c` ワンライナー禁止（`scripts/temp_*.mjs` 等のファイル化→実行→削除）。スマホ幅は `--window-size` ではなく CDP `Emulation.setDeviceMetricsOverride`（375px/412px）で `scrollWidth <= innerWidth` を検証。改修後は `npm run build` と `node --experimental-strip-types scripts/verify_operations.mjs` を必ず通す。
