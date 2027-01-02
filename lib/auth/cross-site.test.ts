import { test } from "node:test";
import assert from "node:assert/strict";
import { isCrossSiteWrite } from "@/lib/auth/cross-site";

test("このアプリの画面からの変更は通す", () => {
  assert.equal(isCrossSiteWrite("POST", "same-origin"), false);
  assert.equal(isCrossSiteWrite("DELETE", "none"), false);
});

test("ほかのサイトからの変更は断る", () => {
  assert.equal(isCrossSiteWrite("POST", "cross-site"), true);
  assert.equal(isCrossSiteWrite("DELETE", "same-site"), true);
  assert.equal(isCrossSiteWrite("patch", "Cross-Site"), true);
});

// 外から飛んでくるGoogleログインの戻りなど、読むだけの要求は止めない
test("読むだけの要求と、印の無い要求は通す", () => {
  assert.equal(isCrossSiteWrite("GET", "cross-site"), false);
  assert.equal(isCrossSiteWrite("POST", null), false);
});
