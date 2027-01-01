export interface GuideMeta {
  slug: string;
  href: string;
  title: string;
  shortTitle: string;
  description: string;
  category: string;
  publishedAt: string;
  updatedAt: string;
  relatedTools: string[];
  badgeClass: string;
}

export const guides: GuideMeta[] = [
  {
    slug: 'pdf-redaction-copy-paste-leak',
    href: '/guides/pdf-redaction-copy-paste-leak/',
    title: 'PDFの黒塗りがコピペで抜ける原因と完全対策',
    shortTitle: 'PDF黒塗りコピペ漏れ対策',
    description:
      '図形や注釈で黒塗りしたPDFは「全選択→コピー」で下の文字が読めます。3秒体験デモで原因を確認し、復元不可能な墨消し方法と提出前の確認ポイントをまとめました。',
    category: 'PDF・墨消し',
    publishedAt: '2026-12-27',
    updatedAt: '2026-12-27',
    relatedTools: ['pdf-redaction', 'local-mosaic'],
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
  },
  {
    slug: 'kakutei-shinkoku-pdf-password-unlock',
    href: '/guides/kakutei-shinkoku-pdf-password-unlock/',
    title: '確定申告PDFのパスワード解除と安全な提出手順',
    shortTitle: '確定申告PDFパスワード解除',
    description:
      '確定申告（e-Tax）や住宅ローン審査で暗号化PDFがエラーになる理由と、源泉徴収票・控除証明書の既知パスワードを外部送信なしで解除する手順を解説します。',
    category: '確定申告・PDF',
    publishedAt: '2026-12-27',
    updatedAt: '2026-12-27',
    relatedTools: ['pdf-unlock', 'pdf-redaction'],
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  {
    slug: 'mynumber-copy-masking-submit',
    href: '/guides/mynumber-copy-masking-submit/',
    title: 'マイナンバー コピー黒塗り提出と安全な加工手順',
    shortTitle: 'マイナンバー黒塗り提出',
    description:
      '本人確認でマイナンバーカードの裏面コピーが不要なケース、提出先別に黒塗りが必要な箇所、復元されない安全なマスキング加工手順を官公庁ガイドラインに基づき整理します。',
    category: 'マイナンバー・本人確認',
    publishedAt: '2026-12-27',
    updatedAt: '2026-12-27',
    relatedTools: ['local-mosaic', 'id-watermark'],
    badgeClass: 'bg-emerald-50 text-emerald-900 border-emerald-200',
  },
  {
    slug: 'har-file-privacy-masking-share',
    href: '/guides/har-file-privacy-masking-share/',
    title: 'HARファイルの個人情報削除と安全な共有手順',
    shortTitle: 'HARファイル個人情報削除',
    description:
      '障害調査で書き出したHARファイルにはCookie・Bearerトークン・顧客情報が含まれます。JSON構造を壊さず外部送信なしでマスクし、安全に共有する手順を解説します。',
    category: '開発・ログ保護',
    publishedAt: '2026-12-27',
    updatedAt: '2026-12-27',
    relatedTools: ['log-masking', 'ai-prompt-sanitizer'],
    badgeClass: 'bg-cyan-50 text-cyan-800 border-cyan-200',
  },
  {
    slug: 'screenshot-mosaic-irreversible-guide',
    href: '/guides/screenshot-mosaic-irreversible-guide/',
    title: 'スクショのモザイクが復元されない安全な加工方法',
    shortTitle: 'スクショ復元不能モザイク',
    description:
      '弱いぼかしや半透明ペンで隠したスクリーンショットは復元・透視される恐れがあります。3秒体験デモで仕組みを確認し、完全黒塗りと画素破壊による安全な加工手順をまとめます。',
    category: '画像・モザイク',
    publishedAt: '2026-12-27',
    updatedAt: '2026-12-27',
    relatedTools: ['local-mosaic', 'exif-remover'],
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
];

export const guideBySlug = (slug: string) => guides.find((g) => g.slug === slug);
