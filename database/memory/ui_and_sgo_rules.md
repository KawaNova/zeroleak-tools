# UI/UX・モバイル予算・配色・SGO/GEO の定石

対象: モバイル UX / 認知負荷削減 / 配色 / タイポグラフィ / SGO・SEO / 新ツール作成 (`AGENTS.md` §4〜12, `DOC-05`, `exp-zl-004,009,011,014`)
運用ルール: **追記禁止・上書き圧縮（最大80行以内）**

## ファーストビュー・モバイル予算・認知負荷削減
- **Above the Fold (375x667)**: スマホで開いた瞬間にスクロールなしでファイル選択/ドロップゾーンまたは入力エリアを見せる。`h1` 最大2行、リード文最大2行（60字以内）、マスコット画像は `w-14 sm:w-28`。
- **縦スクロール予算**: トップページ総量はスマホで **2,000px 以内**。横はみ出し 0px（`hasHorizontalOverflow: false`）。「何をしたいですか？」チップと3大カテゴリカードの二重配置を禁止し、スマホでは3連タブ/タイルへ凝縮。一覧は高さ 64〜72px の薄型リスト行＋1行タグライン（35字以内・結論/便益のみ）。
- **主張1回＆ツール下隔離**: 「0バイト」（ページ内 `<= 12` 回）・「完全ローカル」（`<= 6` 回）の過剰反復を禁止し、`ToolShell.astro` を使用。3コマ図解（①ふつう ②事故 ③ZeroLeakなら）で3秒理解させ、詳細解説・法的免責・FAQ・関連ツールは必ず操作エリアの下（および `<details>` アコーディオン内）に配置する。

## 配色・タイポグラフィ・操作性 (WCAG AA)
- **3系統カラーパレット**: `violet`/`indigo`/`amber`/ネオン多色を禁止。基本色 `slate-900 / slate-50`＋`emerald-700`、本人確認=`blue-700/blue-50`、PDF/法務=`slate-800/slate-100`、IT=`cyan-700/cyan-50`。
- **Tailwind v3 & ダイアログ禁止**: `tailwindcss@^3` 構成のため Tailwind v4 専用ユーティリティ（`shadow-xs`/`2xs`, `rounded-xs`, `border-3`, `h-18`）およびブラウザ標準のブロッキングダイアログ（`alert`/`confirm`/`prompt`）を禁止し、インライン通知（`role="alert"`/`status"`）を使う（`verify_operations.mjs` Test 16.5 で強制）。
- **ジャンプ率とコントラスト**: 省スペース目的で見出しを縮小しない（行高 `leading-tight` や余白で詰める）。スマホ基準: `h1` 20〜24px、`h2` 17〜19px、`h3` 14〜16px（`h2` より小）、本文 13〜14px、メタ 10〜12px。本文は `text-slate-700` 以上、見出しは `text-slate-900`（`text-slate-400` 等の薄字禁止）。375px 幅タブは `whitespace-nowrap`＋短縮ラベルで1行化する。
- **最小タップ領域**: モバイルの主要ボタン・開閉部・タブは **44×44px** 以上を確保。

## コピー・SGO/GEO・新規ツールチェックリスト
- **物理的事実の記述**: 「安心・安全」等の抽象定型句を排し、「クラウド送信 0 バイト（PC メモリ完結）」「F12 Network で確認可」「墨消しでコピペ抜けゼロ」等の構造・検証可能事実を書く。
- **SGO / GEO・JSON-LD・PWA・クロール衛生**: JSON-LD はページ種別で出し分ける（ツール=`ToolShell.astro` 自動生成の `BreadcrumbList`+`HowTo`+`FAQPage`、トップ=`CollectionPage`+`ItemList`、ハブ=`BreadcrumbList`+`CollectionPage`+`FAQPage`、`404`=出力なし）。廃止ツールルートは `public/_redirects` で 301（`/local-whisper` 等）、サンプル素材は `robots.txt` で `Disallow: /sample_` とする。`public/ogp.png`（1200×630）・PWA PNG アイコン（180/192/512px）・主要ツール `shortcuts`・`llms.txt`・BtoB 向けセキュリティ仕様書出力（`body.printing-security-spec` スコープ印刷）を維持する。
- **新規/改修 6 点確認 ([docs/TOOLS.md](docs/TOOLS.md)) & 体験型 `/guides/`**: ①複合キーワードのタイトル/H1 ②`HowTo`/`FAQPage` JSON-LD ③ワンクリック検証サンプル（`ToolShell` `slot="sample-button"`）④`SecuritySpecModal` ⑤`tools.ts`・`RelatedTools`・フッター回遊統合 ⑥`scripts/verify_operations.mjs` 登録。`/guides/` は `GuideLayout.astro` と `src/data/guides.ts` を使い、SERP 実査済みのツール連動テーマ（`RedactionDemo` 体験埋め込み・行政一次出典・非法的助言免責・プローブ中 `/pdf-unlock/` 保護）で展開し、`cdp_mobile_capture.mjs` 対象ルートへ追加する。
