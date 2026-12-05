---
name: zeroleak-qa
description: >-
  Run build, all-suite operations check, zero-network cleanliness audit, and
  real-browser E2E + CDP 375px/412px mobile verification for ZeroLeak Tools.
  Use when the user asks for ZeroLeak検品, 公開前チェック, zeroleak-qa,
  ゼロ送信, 墨消し検査, EXIF検査, CDPモバイル確認, E2Eテスト, 404広告検査,
  verify_operations, e2e_browser_audit, or cleanliness_guard.
---

# ZeroLeak QA (web/003)

ZeroLeak Tools のビルド・全16スイート検査・実ブラウザ E2E・ゼロ送信監査・モバイル実機幅検証を通す手順。

1. ビルド: `npm run build`
2. 全16スイート機能・構造・衛生検査: `npm run test:ops`（`node --experimental-strip-types scripts/verify_operations.mjs`。全16スイート PASSED 必須：偽黒塗り・EXIF残存・`/404/` 広告除外・`_headers` `! Content-Security-Policy` デタッチ・JSON-LD・PWA・Tailwind v3/配色衛生）
3. 実ブラウザ操作 E2E 監査: `npm run test:e2e`（`node scripts/e2e_browser_audit.mjs`。全10ツール＋トップ＋404のクリック操作完走・外部通信 0件・JS例外 0件・`alert`/`confirm` 0件）
4. ゼロ送信・浄化監査: `node scripts/cleanliness_guard.mjs`（バイナリレベルのメタデータ・隠蔽テキスト残存ゼロ確認）
5. 実機幅モバイル視覚確認: `node scripts/cdp_mobile_capture.mjs`（CDP `setDeviceMetricsOverride` で 375px/412px を検証し、外部通信 0件・ドロップゾーン即視認・h1 20px/2行以内・横はみ出し 0px・トップ 2,000px 以内を確認）
6. 設計・隔離チェック: [docs/TOOLS.md](../../../docs/TOOLS.md)（6点チェックリスト）照合、`public/` に検証用 HTML を置かず `dev/` へ隔離されていることを確認

定石: [security_and_wasm.md](../../../database/memory/security_and_wasm.md) / [ui_and_sgo_rules.md](../../../database/memory/ui_and_sgo_rules.md)。
境界: 検査・修正まで。本番デプロイ判断は人間。
