/**
 * ほかのサイトのページから送られた変更の要求を見分ける。
 *
 * ブラウザは要求ごとに、どのページから送ったかを`Sec-Fetch-Site`に書く
 * (`same-origin` = このアプリの画面から、`none` = アドレス欄やブックマークから)。
 * このアプリの画面は自分のオリジンにしか変更を送らないので、それ以外から来た
 * GET・HEAD・OPTIONS以外の要求は断ってよい。ヘッダの無い要求(curlなど、ブラウザ以外)は
 * 見分けられないので通す —— ブラウザ以外はCookieを勝手に付けないので、ここの対象外。
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const OWN_SITES = new Set(["same-origin", "none"]);

/** 断るべき要求ならtrue */
export function isCrossSiteWrite(method: string, secFetchSite: string | null): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false;
  if (secFetchSite === null) return false;
  return !OWN_SITES.has(secFetchSite.toLowerCase());
}
