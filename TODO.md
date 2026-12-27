# やること

終わったら、その行は消す。チェックを付けたまま残さない。

## まだ
- `/en/` 最小1本テスト（`/en/pdf-redaction/` または `/en/log-masking/`）の実施検討（`/guides/` 初期反応確認後）

## HQに見てほしい
- 【2026-12-27 全ページ AdSense 撤去完了】
  - `adsbygoogle.js` および `public/ads.txt` を全ページから撤去し、厳格 self-only CSP（`frame-src 'none'`）へ統一済み。`legal.astro`・`about.astro`・`llms.txt`・`SecuritySpecModal.astro`・各ハブ・`verify_operations.mjs`・`e2e_browser_audit.mjs`・`cdp_mobile_capture.mjs` を整合更新し、全21ページで第三者広告・外部通信 0 件を確認（`test:ops` 16/16・`test:e2e` 13/13・CDP 20ルート 375px/412px 全通過）。
- 【2026-12-27 `/guides/` 優先3記事 公開報告（`kind: page` プローブ測定登録依頼）】
  - 公開日: `2026-12-27`（`/pdf-unlock/` 本体は `probe-2026-12-002` 保護のため未変更・内部リンクのみ接続）
  1. `/guides/pdf-redaction-copy-paste-leak/`（`RedactionDemo` 記事内体験埋め込み＋PDF編集ソフト静的比較）
     - 狙う検索語（4語）: `pdf 黒塗り コピペ できてしまう` / `pdf 黒塗り コピペ 対策` / `pdf 墨消し コピペ できない 方法` / `pdf 黒塗り 復元 防止`
  2. `/guides/kakutei-shinkoku-pdf-password-unlock/`（`/pdf-unlock/` 連動＋クラウド会計ソフト静的比較）
     - 狙う検索語（4語）: `確定申告 PDF パスワード 解除` / `e-Tax PDF パスワード 解除` / `確定申告 添付書類 PDF 暗号化 エラー` / `源泉徴収票 PDF パスワード 確定申告`
  3. `/guides/mynumber-copy-masking-submit/`（非法的助言免責＋個人情報保護委員会/国税庁一次出典＋`/local-mosaic/`・`/id-watermark/` 連動）
     - 狙う検索語（4語）: `マイナンバー コピー 黒塗り 提出` / `マイナンバーカード 裏面 コピー 黒塗り` / `マイナンバー マスキング 提出 方法` / `住民票 マイナンバー 黒塗り 提出`
- 【2026-12-27 `/guides/` 残2記事 公開報告（計5記事完了・`kind: page` プローブ測定登録依頼）】
  - 公開日: `2026-12-27`（これで承認5記事すべて公開完了、全23ページ広告0件・厳格CSP・`test:ops` 16/16・`test:e2e` 13/13・CDP 22ルート全通過）
  4. `/guides/har-file-privacy-masking-share/`（`/log-masking/` 連動＋開発環境セキュリティ延長導線）
     - 狙う検索語（4語）: `HARファイル 個人情報 削除 共有` / `HARファイル マスク 方法` / `HARファイル Cookie 削除 ツール` / `HAR 情報漏洩 対策`
  5. `/guides/screenshot-mosaic-irreversible-guide/`（`RedactionDemo` 体験埋め込み＋`/local-mosaic/`・`/exif-remover/` 連動）
     - 狙う検索語（4語）: `スクショ モザイク 復元 されない 方法` / `画像 黒塗り 透けない 方法` / `スクリーンショット 個人情報 隠し方 安全` / `モザイク 復元 対策 黒塗り`
