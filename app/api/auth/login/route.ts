import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { createSessionToken, SESSION_COOKIE, SESSION_MAX_AGE } from "@/lib/auth/session";
import { isSecureRequest } from "@/lib/auth/request-url";
import {
  clearAttempts,
  delayFor,
  failureCount,
  getClientIp,
  isRateLimited,
  recordFailure,
} from "@/lib/auth/rate-limit";

/** 接続元だけで数える失敗の上限(15分あたり)。IP+メールアドレスの枠(10回)は
 *  アドレスを変えれば数え直しになるので、接続元ごとの合計でも止める */
const IP_MAX_ATTEMPTS = 50;

/** メールアドレス単位で、返事を遅らせ始める失敗回数(15分あたり)。ここは断らずに
 *  待たせるだけにする —— 断ると、本人もその間はパスワードで入れなくなる */
const ACCOUNT_DELAY_AFTER = 10;

/** 照合するアドレスが無いときにも同じ重さの計算をさせるための、使わないパスワード */
const DUMMY_PASSWORD = "travel-log-no-such-user";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function POST(request: Request) {
  const { email, password } = await request.json();

  if (typeof email !== "string" || typeof password !== "string") {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }

  // 試行回数は3つの枠で数える(総当たり対策)。認証情報を検証する前に見ることで、
  // 止めている間はDBへの問い合わせ自体を避ける。
  // - IP+メールアドレス: 上限で断る
  // - IPだけ: 上限で断る。接続元が分からない(プロキシを通らない)ときは数えない
  //   —— 全員が同じ枠に入り、誰か1人の失敗で全員が締め出される
  // - メールアドレスだけ: 断らずに返事を遅らせる。接続元を変えながら1つのアカウントを
  //   試されても1回ごとに待たせ、本人は待てば入れる
  const ip = getClientIp(request);
  const rateLimitKey = `${ip}:${email.toLowerCase()}`;
  const ipKey = ip === "unknown" ? null : `ip:${ip}`;
  const accountKey = `account:${email.toLowerCase()}`;
  if (isRateLimited(rateLimitKey) || (ipKey && isRateLimited(ipKey, IP_MAX_ATTEMPTS))) {
    return NextResponse.json(
      { error: "試行回数が多すぎます。しばらく待ってから再度お試しください。" },
      { status: 429 }
    );
  }
  const delay = delayFor(failureCount(accountKey), ACCOUNT_DELAY_AFTER);
  if (delay > 0) await sleep(delay);

  const { rows } = await query<{ id: string; has_google: boolean; ok: boolean }>(
    `select id, google_id is not null as has_google,
            coalesce(password_hash = crypt($2, password_hash), false) as ok
       from users where email = $1`,
    [email, password]
  );
  // アドレスが一致しないときも照合と同じ重さの計算を1回させ、返事の速さを揃える
  if (rows.length === 0) {
    await query("select crypt($1, gen_salt('bf', 12))", [DUMMY_PASSWORD]);
  }

  const user = rows[0]?.ok ? rows[0] : undefined;
  if (!user) {
    recordFailure(rateLimitKey);
    if (ipKey) recordFailure(ipKey);
    recordFailure(accountKey);
    return NextResponse.json(
      { error: "メールアドレスまたはパスワードが正しくありません。" },
      { status: 401 }
    );
  }
  clearAttempts(rateLimitKey);
  clearAttempts(accountKey);
  // Googleログインを設定済みのアカウントはパスワードログイン不可
  if (user.has_google) {
    return NextResponse.json(
      {
        error:
          "このアカウントはGoogleログインが設定されているため、パスワードではログインできません。「Googleでログイン」をご利用ください。",
      },
      { status: 403 }
    );
  }

  const token = await createSessionToken(user.id);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    maxAge: SESSION_MAX_AGE,
    path: "/",
  });
  return response;
}
