// A8.net 掲載サイト 009（ZeroLeak Tools）用の静的リンク設定。/guides/ 内でのみ使用する。
// 2027-01-01 に掲載サイト 009 向けに発行された広告コード。
// 他の掲載サイト向けコードは使用しない。サイトのプライバシー方針とCSPに従い、計測用画像・スクリプトは追加しない。

// freee会計（s00000017718057）
export const FREEE_ACCOUNTING_URL = 'https://px.a8.net/svt/ejp?a8mat=4BJ0PG+55RFOY+3SPO+9FDI8Y';

// マネーフォワード クラウド確定申告・個人事業主向け（s00000017718074）
export const MONEYFORWARD_TAX_RETURN_URL = 'https://px.a8.net/svt/ejp?a8mat=4BJ0PG+59C1BM+3SPO+C8KZDE';

// 弥生シリーズ・個人事業主向けクラウド確定申告ソフト（s00000014765001）
export const YAYOI_TAX_URL = 'https://px.a8.net/svt/ejp?a8mat=4BJ0PG+5EOXRM+35XE+6DZBM';

export function isA8AffiliateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'px.a8.net' && parsed.searchParams.has('a8mat');
  } catch {
    return false;
  }
}

export function accountingLinkRel(url: string): string {
  return isA8AffiliateUrl(url) ? 'nofollow sponsored noopener' : 'noopener noreferrer';
}
