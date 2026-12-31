// A8.net 掲載サイト 009（ZeroLeak Tools）用の静的リンク設定。/guides/ 内でのみ使用する。
// TODO: A8管理画面で掲載サイト 009 を選択して発行したリンクに、各URLを差し替える。
// 現在は 009 用の広告コードが未設定のため、各サービスの公式ページへの直接リンク。
// 他の掲載サイト向けコードは使用しない。計測用画像・スクリプトは追加しない。

// TODO(A8 009): freee会計
export const FREEE_ACCOUNTING_URL = 'https://www.freee.co.jp/accounting/';

// TODO(A8 009): マネーフォワード クラウド（確定申告に該当する案件）
export const MONEYFORWARD_TAX_RETURN_URL = 'https://biz.moneyforward.com/tax_return/';

// TODO(A8 009): 弥生シリーズ（やよいの青色/白色申告オンライン）
export const YAYOI_TAX_URL = 'https://www.yayoi-kk.co.jp/';

export function isA8AffiliateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'px.a8.net' && parsed.searchParams.has('a8mat');
  } catch {
    return false;
  }
}

export function accountingLinkRel(url: string): string {
  return isA8AffiliateUrl(url) ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
}
