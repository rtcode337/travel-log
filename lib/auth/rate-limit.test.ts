import { test } from "node:test";
import assert from "node:assert/strict";
import { delayFor, failureCount, getClientIp, isRateLimited, recordFailure } from "@/lib/auth/rate-limit";

const req = (headers: Record<string, string>) => new Request("http://localhost/", { headers });

// 先頭はクライアントが書けるので、プロキシが足した末尾を使う
test("X-Forwarded-For の末尾を接続元とする", () => {
  assert.equal(getClientIp(req({ "x-forwarded-for": "1.2.3.4, 10.0.0.5" })), "10.0.0.5");
  assert.equal(getClientIp(req({})), "unknown");
});

test("上限に達するまでは通し、達したら止める", () => {
  const key = "test:limit@example.com";
  for (let i = 0; i < 4; i++) recordFailure(key);
  assert.equal(isRateLimited(key, 5), false);
  recordFailure(key);
  assert.equal(isRateLimited(key, 5), true);
});

// 断らずに待たせる枠。上限までは待たせず、超えるたびに倍にして頭打ちにする
test("遅らせる時間は上限を超えてから増え、頭打ちになる", () => {
  assert.equal(delayFor(9, 10), 0);
  assert.equal(delayFor(10, 10), 500);
  assert.equal(delayFor(11, 10), 1000);
  assert.equal(delayFor(40, 10), 10_000);
});

test("失敗の回数を数える", () => {
  const key = "test:count@example.com";
  assert.equal(failureCount(key), 0);
  recordFailure(key);
  recordFailure(key);
  assert.equal(failureCount(key), 2);
});
