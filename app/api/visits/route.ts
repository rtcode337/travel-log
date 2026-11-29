import { NextResponse } from "next/server";
import { isTooLong, parseJsonBody, PHOTO_BODY_MAX_BYTES } from "@/lib/requestBody";
import { query } from "@/lib/db";
import { getCurrentUser, getCurrentUserId } from "@/lib/auth/current-user";
import { deleteVisitPhotos, saveVisitPhoto } from "@/lib/photos";
import { photoQuotaError } from "@/lib/photoQuota";
import { MAX_PHOTOS_PER_VISIT } from "@/lib/visitPhoto";
import { PHOTOS_DISABLED_MESSAGE, photosEnabled } from "@/lib/features";
import { parseOptionalLatLng } from "@/lib/coords";
import {
  getSpotTypeSetting,
  MODERATION_ROLES,
  SPOT_ADMIN_ROLES,
  type SpotType,
  type Visit,
  type VisitWithSpot,
} from "@/lib/types";
import { SPOT_TYPE_SELECT } from "@/lib/spot-types-query";

// 大量のスポット・写真を1リクエストで捌くため、既定(10秒)では足りない
// (Vercelのサーバーレス関数の上限。指定の無いホストでは無視される)
export const maxDuration = 60;

export async function GET(request: Request) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  if (searchParams.get("with_spot") === "1") return listWithSpot();
  const spotId = searchParams.get("spot_id");
  // 地図は訪問順の経路が種別をまたぐので、種別で絞らずに全種別ぶんを取る
  // (一覧の画面も「最近の訪問場所」を種別をまたいで並べるので、`?with_spot=1`で全種別ぶん)
  const { rows } = spotId
    ? await query<Visit>(
        `select * from visits where user_id = $1 and spot_id = $2
         order by visited_on desc nulls last`,
        [userId, spotId]
      )
    : await query<Visit>("select * from visits where user_id = $1", [userId]);

  return NextResponse.json({ data: rows });
}

/**
 * 全種別の自分の訪問記録を、スポットの中身(名前・所在地・ランク・シリーズ・種別)付きで返す
 * (`?with_spot=1`。一覧の「最近の訪問場所」は種別をまたいで並べるため)。
 * 一覧の画面は表示中の種別のスポットしか持たないので、ほかの種別の行を描くには
 * スポットの中身をここで添える要がある。
 *
 * 見えないものは返さない —— 訪問記録は自分のものでも、スポットは種別の公開設定と
 * スポットの公開状態で見え方が決まる(`/api/spot-types`・口コミの`canViewReviews`と同じ線)。
 * 非公開の種別と、他人の非公開スポットの名前を訪問記録づてに出さない
 */
async function listWithSpot() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { rows: types } = await query<SpotType>(SPOT_TYPE_SELECT);
  const visibleTypeIds = new Set(
    (SPOT_ADMIN_ROLES.includes(user.role)
      ? types
      : types.filter((t) => getSpotTypeSetting(t, "public_visible"))
    ).map((t) => t.id)
  );
  const { rows } = await query<
    VisitWithSpot & { spot_type_id: string; spot_status: string; spot_created_by: string | null }
  >(
    `select v.*,
       s.name as spot_name, s.region as spot_region, s.series as spot_series,
       s.rank as spot_rank, s.status as spot_status, s.created_by as spot_created_by,
       s.spot_type_id, t.key as spot_type_key
     from visits v
     join spots s on s.id = v.spot_id
     join spot_types t on t.id = s.spot_type_id
     where v.user_id = $1`,
    [user.id]
  );
  const data: VisitWithSpot[] = rows
    .filter(
      (r) =>
        visibleTypeIds.has(r.spot_type_id) &&
        (r.spot_status === "published" ||
          r.spot_created_by === user.id ||
          (r.spot_status !== "private" && MODERATION_ROLES.includes(user.role)))
    )
    .map(({ spot_type_id: _t, spot_created_by: _c, ...rest }) => rest);
  return NextResponse.json({ data });
}

export async function POST(request: Request) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const parsed = await parseJsonBody(request, PHOTO_BODY_MAX_BYTES);
  if (parsed.response) return parsed.response;
  const body = parsed.body;
  if (isTooLong(body?.memo)) {
    return NextResponse.json(
      { error: "本文が長すぎます(10,000文字まで)。" },
      { status: 400 }
    );
  }

  // 「行った場所」(空ならスポットの位置)。写真を保存する前に見る(弾くなら何も書かない)
  const place = parseOptionalLatLng(body.place_lat, body.place_lng);
  if (!place.ok) {
    return NextResponse.json({ error: place.error }, { status: 400 });
  }

  // 写真はブラウザで縮小・圧縮済みのdata URLで届く。DBにはBase64を入れず、
  // photosフォルダへ保存した相対パスだけを保存する(lib/photos.ts参照)。
  // data URL以外は受け付けない(他人の写真パス等を直接差し込ませない)
  const inputPhotos: unknown = body.photos ?? [];
  if (
    !Array.isArray(inputPhotos) ||
    inputPhotos.some((p) => typeof p !== "string")
  ) {
    return NextResponse.json({ error: "invalid photos" }, { status: 400 });
  }
  // ブラウザを経由しない直接APIコールで大量の写真を送りつけるディスク圧迫を防ぐ
  if (inputPhotos.length > MAX_PHOTOS_PER_VISIT) {
    return NextResponse.json(
      { error: `写真は1件の訪問記録につき${MAX_PHOTOS_PER_VISIT}枚までです。` },
      { status: 400 }
    );
  }
  // 写真を畳んだ環境では新しい写真を受け取らない(画面側でも入力欄を出さないが、
  // APIを直接叩けば通ってしまうため両方で塞ぐ。lib/features.ts)
  if (!photosEnabled && inputPhotos.length > 0) {
    return NextResponse.json(
      { error: PHOTOS_DISABLED_MESSAGE },
      { status: 503 }
    );
  }
  // ユーザーごとの写真の容量の上限(lib/photoQuota.ts)。保存する前に見る
  // (保存してから消す形にすると、途中で落ちたときに上限を超えた写真が残る)
  const quotaError = await photoQuotaError(
    userId,
    (inputPhotos as string[]).filter((p) => p.startsWith("data:"))
  );
  if (quotaError) {
    return NextResponse.json({ error: quotaError }, { status: 413 });
  }

  const photoPaths: string[] = [];
  try {
    for (const dataUrl of inputPhotos as string[]) {
      photoPaths.push(await saveVisitPhoto(userId, dataUrl));
    }
  } catch (e) {
    // 書き込み権限や容量の不足はここに来る。利用者には400しか見えないので、原因はログに残す
    console.error("写真の保存に失敗しました", e);
    await deleteVisitPhotos(photoPaths);
    return NextResponse.json(
      { error: "写真の保存に失敗しました。" },
      { status: 400 }
    );
  }

  // unvisited=trueは「未訪問記録」(訪問済みには数えない記録)。省略時は通常の訪問記録
  const unvisited = body.unvisited === true;

  let rows: Visit[];
  try {
    ({ rows } = await query<Visit>(
      `insert into visits (user_id, spot_id, visited_on, memo, photos, unvisited, place_lat, place_lng)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning *`,
      [
        userId,
        body.spot_id,
        body.visited_on,
        body.memo,
        photoPaths,
        unvisited,
        place.value?.lat ?? null,
        place.value?.lng ?? null,
      ]
    ));
  } catch (e) {
    // DBに記録できなかった写真ファイルを残さない
    await deleteVisitPhotos(photoPaths);
    throw e;
  }

  // 訪問を記録したら、その場所は訪問予定(行きたい場所のブックマーク)から
  // 自動的に外す。ただし日時なしの未訪問記録(=まだ行っていない下調べのメモ)は
  // 行きたい場所のままなので外さない(日時ありの未訪問記録は「訪れたが改めて
  // 来たい」記録のため、通常の訪問と同じく外す)
  if (!(unvisited && !body.visited_on)) {
    await query("delete from visit_plans where user_id = $1 and spot_id = $2", [
      userId,
      body.spot_id,
    ]);
    // 訪問予定リスト(旅程)側は行を消さず、訪問済みの印を付けるだけにする。
    // 消してしまうと「その旅程で何を回ったか」が後から辿れなくなるため。
    // 経路(地図の紫の矢印・Google マップの経路検索)からはこの印で外れる。
    // 本人の全リストが対象で、既に印が付いている行は日時を上書きしない
    // (最初にそこへ行った時刻を残す)
    await query(
      `update visit_plan_list_items it
          set visited_at = now()
         from visit_plan_lists l
        where it.list_id = l.id
          and l.user_id = $1
          and it.spot_id = $2
          and it.visited_at is null`,
      [userId, body.spot_id]
    );
  }

  return NextResponse.json({ data: rows[0] });
}
