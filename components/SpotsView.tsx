"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/api-client";
import {
  countedVisits,
  SPOTS_PAGE_SIZE,
  formatVisitedOn,
  getSpotTypeSetting,
  type Category,
  type MyReview,
  type Series,
  type Spot,
  type SpotHide,
  type SpotType,
  type Visit,
  type VisitWithSpot,
  type VisitPlan,
  type VisitPlanList,
  PREFECTURES,
} from "@/lib/types";
import {
  compareRegions,
  DEFAULT_REGION_SCOPE,
  regionFieldLabel,
} from "@/lib/region";
import { useRegionScope } from "@/lib/useRegionScope";
import FilterBar, {
  DEFAULT_FILTERS,
  isDimmed,
  passesFilters,
  usesNowFilters,
  type SpotFilters,
} from "@/components/FilterBar";
import RankFilter from "@/components/RankFilter";
import type { RankFilterValue } from "@/lib/rank";
import SpotBadge from "@/components/SpotBadge";
import SpotDetailModal from "@/components/SpotDetailModal";
import VisitPlanListFormModal from "@/components/VisitPlanListFormModal";
import VisitPlanListDetailModal from "@/components/VisitPlanListDetailModal";
import PlanListArchiveModal from "@/components/PlanListArchiveModal";
import { formatPlanDateRange } from "@/lib/planListDraft";
import SpotDownloadDialogs from "@/components/SpotDownloadDialogs";
import { getSeriesOrder, resolveSeriesStyles } from "@/lib/seriesStyle";
import { rankOrder } from "@/lib/rank";
import SeriesFilter from "@/components/SeriesFilter";
import ChoiceRow from "@/components/ChoiceRow";
import { getCategoryOrder } from "@/lib/category";
import TabBar from "@/components/TabBar";
import { useSeriesStyles } from "@/lib/useSeriesStyles";
import { useRankEnabled } from "@/lib/useRankEnabled";
import { useCategories } from "@/lib/useCategories";
import { formatSpotMeta } from "@/lib/spotMeta";
import { useSpotCache } from "@/lib/useSpotCache";
import { formatJstDate } from "@/lib/datetime";
import LoadErrorBanner from "@/components/LoadErrorBanner";
import PrefectureTileMap from "@/components/PrefectureTileMap";
import { useNow } from "@/lib/useNow";

type SortKey = "series" | "name" | "visited";

const prefectureSet = new Set<string>(PREFECTURES);
/** 47都道府県のどれかか(マス目に載るか。載らない値はマス目の下にリストで出す) */
function isPrefecture(region: string): boolean {
  return prefectureSet.has(region);
}
type BrowseMode = "region" | "series";

const STATUS_LABELS: Partial<Record<Spot["status"], string>> = {
  private: "非公開",
  pending: "承認待ち",
  rejected: "却下",
};

/** 現在ページを中心に、折り返さない範囲でページ番号を間引く(先頭・末尾は常に表示し、
 * 離れている場合は「…」で省略する) */
function getPageNumbers(page: number, totalPages: number, siblingCount = 1): (number | "…")[] {
  const totalNumbers = siblingCount * 2 + 5;
  if (totalPages <= totalNumbers) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const leftSibling = Math.max(page - siblingCount, 2);
  const rightSibling = Math.min(page + siblingCount, totalPages - 1);

  const pages: (number | "…")[] = [1];
  if (leftSibling > 2) pages.push("…");
  for (let p = leftSibling; p <= rightSibling; p++) pages.push(p);
  if (rightSibling < totalPages - 1) pages.push("…");
  pages.push(totalPages);
  return pages;
}

function Pager({
  page,
  totalPages,
  loading,
  onChange,
}: {
  page: number;
  totalPages: number;
  loading?: boolean;
  onChange: (page: number) => void;
}) {
  const pageNumbers = useMemo(() => getPageNumbers(page, totalPages), [page, totalPages]);
  if (totalPages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-1 text-sm text-gray-500">
      <button
        type="button"
        disabled={page <= 1 || loading}
        onClick={() => onChange(Math.max(1, page - 1))}
        className="shrink-0 rounded-lg border border-gray-300 bg-white px-2.5 py-1 disabled:opacity-40"
      >
        ← 前へ
      </button>
      <div className="flex items-center gap-0.5">
        {pageNumbers.map((p, i) =>
          p === "…" ? (
            <span key={`ellipsis-${i}`} className="px-1 text-gray-400">
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              disabled={loading}
              onClick={() => onChange(p)}
              className={`min-w-[1.75rem] rounded-lg px-1.5 py-1 text-xs font-medium ${
                p === page
                  ? "bg-blue-600 text-white"
                  : "border border-gray-300 bg-white hover:bg-gray-50"
              }`}
            >
              {p}
            </button>
          )
        )}
      </div>
      <button
        type="button"
        disabled={page >= totalPages || loading}
        onClick={() => onChange(Math.min(totalPages, page + 1))}
        className="shrink-0 rounded-lg border border-gray-300 bg-white px-2.5 py-1 disabled:opacity-40"
      >
        次へ →
      </button>
    </div>
  );
}

/** 訪問予定・最近の訪問場所・非公開スポット・都道府県別一覧のページング件数
 * (シリーズから探すタブはサーバー側ページング(SPOTS_PAGE_SIZE)を使うため対象外) */
const CLIENT_PAGE_SIZE = 50;

/** 手元に持っている配列(取得済み・全件)をクライアント側でページ分割する */
function usePagedItems<T>(items: T[], pageSize: number) {
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => items.slice((safePage - 1) * pageSize, safePage * pageSize),
    [items, safePage, pageSize]
  );
  return { page: safePage, setPage, totalPages, pageItems, total: items.length };
}

/** 一覧の上に置く、件数表示付きのページャー */
function PagedListHeader({
  page,
  totalPages,
  total,
  loading,
  onChange,
}: {
  page: number;
  totalPages: number;
  total: number;
  loading?: boolean;
  onChange: (page: number) => void;
}) {
  return (
    <div className="mb-2">
      <p className="mb-1 text-xs text-gray-500">
        {page} / {totalPages}ページ (全{total}件)
      </p>
      <Pager page={page} totalPages={totalPages} loading={loading} onChange={onChange} />
    </div>
  );
}

/** 一覧の下に置く、件数表示なしのページャー */
function PagedListFooter({
  page,
  totalPages,
  loading,
  onChange,
}: {
  page: number;
  totalPages: number;
  loading?: boolean;
  onChange: (page: number) => void;
}) {
  return (
    <div className="mt-2">
      <Pager page={page} totalPages={totalPages} loading={loading} onChange={onChange} />
    </div>
  );
}

export default function SpotsView({
  spotTypeKey,
}: {
  /** 表示対象のスポット種別キー(常に /[type]/spots から渡される) */
  spotTypeKey: string;
}) {
  // 一覧では未ダウンロード・更新ありの自動確認ダイアログを出さない(地図側でだけ促す。
  // 未ダウンロードのままなら公開スポット抜き=自分のスポットだけの一覧になる)
  const spotCache = useSpotCache(spotTypeKey, { autoPrompt: false });
  const seriesStyles = useSeriesStyles(spotTypeKey);
  const rankEnabled = useRankEnabled(spotTypeKey);
  // 種別のカテゴリ設定。絞り込みチップの並び順に使う
  const categories = useCategories(spotTypeKey);
  // 種別の対象地域スコープ。地域タブの名称(都道府県/州・県/国)と並び順に使う
  const regionScope = useRegionScope(spotTypeKey) ?? DEFAULT_REGION_SCOPE;
  const regionLabel = regionFieldLabel(regionScope);
  const [privateSpots, setPrivateSpots] = useState<Spot[]>([]);
  const spots = useMemo(
    () => [...(spotCache.publicSpots ?? []), ...privateSpots],
    [spotCache.publicSpots, privateSpots]
  );
  const [visits, setVisits] = useState<Visit[]>([]);
  /**
   * 全種別の訪問記録(スポットの中身付き)。「最近の訪問場所」は種別をまたいでも並べられる
   * —— どこへ行ったかを振り返るのに、地図の種別ごとに分かれていると全部を開いて回ることになる。
   * 訪問済みの数・✓・訪問状況の絞り込みは、今までどおりこの種別のぶん(`visits`)で数える
   */
  const [allVisits, setAllVisits] = useState<VisitWithSpot[]>([]);
  /**
   * 「最近の訪問場所」に全部の種別を並べるか。既定はこの種別だけ —— 種別の画面を開いて
   * まず見たいのはその種別の記録で、全部を並べるのは振り返るときの使い方のため。
   * 覚えておかない(開くたびにこの種別だけに戻る)
   */
  const [recentAllTypes, setRecentAllTypes] = useState(false);
  /** 種別の一覧(ほかの種別の行のバッジ・種別名を引く。見えない種別は入っていない) */
  const [spotTypes, setSpotTypes] = useState<SpotType[]>([]);
  /**
   * 狭い画面での柱の切り替え(広い画面では2カラムで両方出す)。既定は「自分の記録」
   * —— 上から読む並びと同じにして、タブが無かったときと同じものが最初に出る
   */
  const [spotsTab, setSpotsTab] = useState<"mine" | "browse">("mine");
  const [visitPlans, setVisitPlans] = useState<VisitPlan[]>([]);
  const [planLists, setPlanLists] = useState<VisitPlanList[]>([]);
  // アーカイブした訪問予定リスト(新しくしまった順)。**件数を出すために常に読む**
  // —— 1件も無いのに入口だけ置いても、押した先が空で終わるため
  const [archivedPlanLists, setArchivedPlanLists] = useState<VisitPlanList[]>([]);
  const [myReviews, setMyReviews] = useState<MyReview[]>([]);
  // 非表示にしたスポット(全種別分。spot_id基準のため、この種別のスポットに
  // 絞る処理は表示側で行う)
  const [spotHides, setSpotHides] = useState<SpotHide[]>([]);
  const [loading, setLoading] = useState(true);
  // 取得に失敗したとき、手元の一覧を空で上書きせずに理由を出す(「0件」に見せない)
  const [dataError, setDataError] = useState<string | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [filters, setFilters] = useState<SpotFilters>(DEFAULT_FILTERS);
  // 「今手に入る」「今営業中」で絞っている間だけ1分ごとに進める今の時刻
  const now = useNow(usesNowFilters(filters));
  const [sortKey, setSortKey] = useState<SortKey>("series");
  const [detailSpotId, setDetailSpotId] = useState<string | null>(null);
  // 訪問予定リストの新規作成モーダル、詳細表示中のリストID
  const [showListForm, setShowListForm] = useState(false);
  // 編集対象の訪問予定リスト(詳細の「編集」から。VisitPlanListFormModalのeditに渡す)
  const [editingList, setEditingList] = useState<VisitPlanList | null>(null);
  const [detailListId, setDetailListId] = useState<string | null>(null);
  // アーカイブの一覧(訪問予定リストの「アーカイブ」から開く)
  const [showArchive, setShowArchive] = useState(false);

  const [browseMode, setBrowseMode] = useState<BrowseMode>("region");

  // 「探す」の地域の一覧から地域を選んだら、訪問状況を「訪問済み」に絞った状態で開く。
  // マス目・一覧で行った割合を見てから押すので、まず見たいのはそこで行った先のほう。
  // 訪問状況のほかの絞り込み(シリーズ・ランクなど)は選び直しても持ち越す
  const selectRegionFromBrowse = useCallback((region: string) => {
    setSelectedRegion(region);
    setFilters((prev) => ({ ...prev, visited: ["visited"] }));
  }, []);

  // ?region=<地域> で開かれたら、その地域の一覧から始める(スポット詳細の地域のリンク。
  // 重ね表示で地図に出ている別の種別でも、その種別の一覧へ1回で行けるように)。
  // この一覧の上の詳細から押されたときも動くよう、URLの変化を見る。
  // 処理したらURLから消す(戻る・再読み込みでその地域に引き戻さないように)
  const searchParams = useSearchParams();
  const regionParam = searchParams.get("region");
  useEffect(() => {
    if (!regionParam) return;
    setSelectedRegion(regionParam);
    setSpotsTab("browse");
    setBrowseMode("region");
    setDetailSpotId(null);
    setDetailListId(null);
    setShowArchive(false);
    window.history.replaceState(null, "", `/${spotTypeKey}/spots`);
  }, [regionParam, spotTypeKey]);
  const [managementItems, setManagementItems] = useState<Spot[]>([]);
  const [managementTotal, setManagementTotal] = useState(0);
  const [managementAvailableSeries, setManagementAvailableSeries] = useState<Series[]>([]);
  const [managementLoaded, setManagementLoaded] = useState(false);
  const [managementLoading, setManagementLoading] = useState(false);
  const [managementSearchInput, setManagementSearchInput] = useState("");
  const [managementSearch, setManagementSearch] = useState("");
  // すべて(空配列)を既定にする(種別によらず全件から探し始められるように)
  const [managementSeries, setManagementSeries] = useState<Series[]>([]);
  const [managementRanks, setManagementRanks] = useState<RankFilterValue[]>([]);
  // カテゴリ(地図・一覧の絞り込みと同じく、選んだものを全部持つスポットだけ)
  const [managementCategories, setManagementCategories] = useState<Category[]>([]);
  const [managementAvailableCategories, setManagementAvailableCategories] = useState<
    Category[]
  >([]);
  const [managementPage, setManagementPage] = useState(1);

  const loadManagementSpots = useCallback(async () => {
    setManagementLoading(true);
    const { data } = await api.spots.listPage({
      type: spotTypeKey,
      page: managementPage,
      search: managementSearch || undefined,
      series: managementSeries,
      ranks: managementRanks,
      categories: managementCategories,
    });
    if (data) {
      setManagementItems(data.items);
      setManagementTotal(data.total);
      setManagementAvailableCategories(
        [...data.availableCategories].sort(
          (a, b) => getCategoryOrder(a, categories) - getCategoryOrder(b, categories)
        )
      );
      setManagementAvailableSeries(
        [...data.availableSeries].sort(
          (a, b) => getSeriesOrder(a, seriesStyles) - getSeriesOrder(b, seriesStyles)
        )
      );
    }
    setManagementLoaded(true);
    setManagementLoading(false);
  }, [
    spotTypeKey,
    managementPage,
    managementSearch,
    managementSeries,
    managementRanks,
    managementCategories,
    seriesStyles,
    categories,
  ]);

  useEffect(() => {
    if (browseMode === "series") loadManagementSpots();
  }, [browseMode, loadManagementSpots]);

  const handleManagementSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setManagementPage(1);
    setManagementSearch(managementSearchInput.trim());
  };

  const handleManagementSeriesChange = (series: Series[]) => {
    setManagementSeries(series);
    setManagementPage(1);
  };

  const handleManagementPageChange = (page: number) => {
    setManagementPage(page);
  };

  const managementTotalPages = Math.max(1, Math.ceil(managementTotal / SPOTS_PAGE_SIZE));

  const loadVisits = useCallback(async () => {
    // 全種別ぶんを1回で取り、この種別のぶんはそこから切り出す(取り直しを2本にしない)
    const { data, error } = await api.visits.listWithSpot();
    if (error) return setDataError(error.message);
    setAllVisits(data ?? []);
    setVisits((data ?? []).filter((v) => v.spot_type_key === spotTypeKey));
  }, [spotTypeKey]);

  useEffect(() => {
    api.spotTypes.list().then(({ data }) => setSpotTypes(data ?? []));
  }, []);

  const loadVisitPlans = useCallback(async () => {
    const { data, error } = await api.visitPlans.list();
    if (error) return setDataError(error.message);
    setVisitPlans(data ?? []);
  }, []);

  // 現役のリストとアーカイブしたリストは別々に引く(APIは既定でアーカイブを返さない)。
  // 片方だけ取り直すと、アーカイブした直後に一覧と件数が食い違う
  const loadPlanLists = useCallback(async () => {
    const [{ data, error }, { data: archived, error: archivedError }] = await Promise.all([
      api.visitPlanLists.list(spotTypeKey),
      api.visitPlanLists.list(spotTypeKey, { archived: true }),
    ]);
    const failed = error ?? archivedError;
    if (failed) return setDataError(failed.message);
    setPlanLists(data ?? []);
    setArchivedPlanLists(archived ?? []);
  }, [spotTypeKey]);

  const loadMyReviews = useCallback(async () => {
    const { data, error } = await api.reviews.listMine(spotTypeKey);
    if (error) return setDataError(error.message);
    setMyReviews(data ?? []);
  }, [spotTypeKey]);

  const loadSpotHides = useCallback(async () => {
    const { data, error } = await api.spotHides.list();
    if (error) return setDataError(error.message);
    setSpotHides(data ?? []);
  }, []);

  // 公開スポットはIndexedDBの明示ダウンロードキャッシュ(spotCache)から得るため、
  // ここでは自分の非公開スポットだけをAPIから取り直す
  const loadPrivateSpots = useCallback(async () => {
    const { data, error } = await api.spots.list("private", { type: spotTypeKey });
    if (error) return setDataError(error.message);
    setPrivateSpots(data ?? []);
  }, [spotTypeKey]);

  /** スポットの詳細画面での編集・承認・却下後、表示中のモードに応じて取り直す
   * (公開スポットキャッシュはこの端末で直接変更した1件だけをその場で反映する) */
  const refreshAfterSpotChange = useCallback(
    (spot: Spot) => {
      spotCache.applySpotChange(spot);
      loadPrivateSpots();
      if (managementLoaded) loadManagementSpots();
    },
    [spotCache, loadPrivateSpots, managementLoaded, loadManagementSpots]
  );

  /** 非表示にする/解除の切り替え後の再取得。「シリーズから探す」はサーバー側で
   * 非表示スポットを除外しているため、読み込み済みならページも取り直す */
  const handleHideChange = useCallback(() => {
    loadSpotHides();
    if (managementLoaded) loadManagementSpots();
  }, [loadSpotHides, managementLoaded, loadManagementSpots]);

  /** スポットの詳細画面での削除後、表示中のモードに応じて取り直す */
  const refreshAfterSpotDelete = useCallback(
    (spotId: string) => {
      spotCache.applySpotDelete(spotId);
      loadPrivateSpots();
      if (managementLoaded) loadManagementSpots();
    },
    [spotCache, loadPrivateSpots, managementLoaded, loadManagementSpots]
  );

  // データ取得
  // biome-ignore lint/correctness/useExhaustiveDependencies: 種別が変わったら読み直す(読み込み関数は種別ごとに作り直されるが、合図として種別も明示しておく)
  useEffect(() => {
    (async () => {
      await Promise.all([
        loadPrivateSpots(),
        loadVisits(),
        loadVisitPlans(),
        loadPlanLists(),
        loadMyReviews(),
        loadSpotHides(),
      ]);
      setLoading(false);
    })();
  }, [
    loadPrivateSpots,
    loadVisits,
    loadVisitPlans,
    loadPlanLists,
    loadMyReviews,
    loadSpotHides,
    spotTypeKey,
  ]);

  const spotById = useMemo(() => {
    const m = new Map<string, Spot>();
    for (const s of spots) m.set(s.id, s);
    return m;
  }, [spots]);

  // 訪問済み(✓・地域別の訪問数・訪問状況の絞り込み)には未訪問記録(unvisited)を
  // 数えない。「最近の訪問場所」の一覧には未訪問記録も「未訪問」バッジ付きで出す
  const visitedIds = useMemo(
    () => new Set(countedVisits(visits).map((v) => v.spot_id)),
    [visits]
  );

  // 自分が非表示にしたスポットのID。地域別・シリーズ別の閲覧一覧からは除外する
  // (訪問予定・訪問記録などの自分の記録の一覧は明示データのためそのまま出す)
  const hiddenIds = useMemo(
    () => new Set(spotHides.map((h) => h.spot_id)),
    [spotHides]
  );

  /** この種別で非表示にしたスポット(新しく非表示にした順)。解除の入口になる一覧 */
  const hiddenSpots = useMemo(
    () =>
      spotHides
        .filter((h) => spotById.has(h.spot_id))
        .map((h) => spotById.get(h.spot_id)!),
    [spotHides, spotById]
  );

  /** spot_id → 最新訪問日(ソート用)。未訪問記録は訪問した日ではないため含めない */
  const latestVisitDate = useMemo(() => {
    const m = new Map<string, string>();
    for (const v of countedVisits(visits)) {
      const d = v.visited_on ?? "";
      if (!m.has(v.spot_id) || d > (m.get(v.spot_id) ?? "")) {
        m.set(v.spot_id, d);
      }
    }
    return m;
  }, [visits]);

  /** 訪問予定(追加した日時が新しい順) */
  const plannedSpots = useMemo(() => {
    return visitPlans
      .filter((p) => spotById.has(p.spot_id))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((p) => ({ plan: p, spot: spotById.get(p.spot_id)! }));
  }, [visitPlans, spotById]);

  /** 自分が追加した非公開スポット(新しい順) */
  const myPrivateSpots = useMemo(() => {
    return spots
      .filter((s) => s.status === "private")
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [spots]);

  /** 最近訪問した場所(全種別。スポット単位で重複排除し、訪問日時が新しい順。訪問日時が
   * 「覚えていない」等でnullのものは最後になる) */
  const recentVisits = useMemo(() => {
    const latestBySpot = new Map<string, VisitWithSpot>();
    for (const v of allVisits) {
      if (!recentAllTypes && v.spot_type_key !== spotTypeKey) continue;
      const prev = latestBySpot.get(v.spot_id);
      if (!prev || (v.visited_on ?? "") > (prev.visited_on ?? "")) {
        latestBySpot.set(v.spot_id, v);
      }
    }
    return Array.from(latestBySpot.values()).sort((a, b) =>
      (b.visited_on ?? "").localeCompare(a.visited_on ?? "")
    );
  }, [allVisits, recentAllTypes, spotTypeKey]);
  /** 種別キー → 種別(ほかの種別の行のバッジと種別名を引く) */
  const spotTypeByKey = useMemo(
    () => new Map(spotTypes.map((t) => [t.key, t] as const)),
    [spotTypes]
  );
  /**
   * ほかの種別のスポットのID。詳細はその場で開くが、地図の重ね表示から開いたときと同じく
   * 読み取り専用にする(スポットの編集の入力候補はこの種別のものしか持っていないため。
   * 訪問記録は直せる)
   */
  const otherTypeSpotIds = useMemo(
    () =>
      new Set(
        allVisits.filter((v) => v.spot_type_key !== spotTypeKey).map((v) => v.spot_id)
      ),
    [allVisits, spotTypeKey]
  );

  /** 地域(都道府県/州・県/国)ごとの件数。登録がある地域だけを、'jp'はJIS順・
   * それ以外は五十音順に並べる(スコープ外の値も消さず末尾に出す。compareRegions参照) */
  const regionRows = useMemo(() => {
    const counts = new Map<string, { total: number; visited: number }>();
    for (const spot of spots) {
      // 非表示にしたスポットは地域別の件数・一覧に含めない
      if (hiddenIds.has(spot.id)) continue;
      const row = counts.get(spot.region) ?? { total: 0, visited: 0 };
      row.total += 1;
      if (visitedIds.has(spot.id)) row.visited += 1;
      counts.set(spot.region, row);
    }
    return Array.from(counts.keys())
      .sort((a, b) => compareRegions(a, b, regionScope))
      .map((p) => ({ region: p, ...counts.get(p)! }));
  }, [spots, visitedIds, hiddenIds, regionScope]);

  const filteredSpots = useMemo(() => {
    const list = spots.filter((s) => {
      if (s.region !== selectedRegion) return false;
      if (hiddenIds.has(s.id)) return false;
      return passesFilters(
        filters,
        s.series,
        s.categories,
        visitedIds.has(s.id),
        s.rank,
        s,
        now
      );
    });
    list.sort((a, b) => {
      switch (sortKey) {
        case "series":
          // ランクを使う種別ではランク(A→E→なし)を先に見る。使わない種別は
          // 全部ランクなしなので、この項は差が出ずシリーズ順のまま
          return (
            rankOrder(a.rank) - rankOrder(b.rank) ||
            getSeriesOrder(a.series, seriesStyles) - getSeriesOrder(b.series, seriesStyles) ||
            (a.name_kana ?? a.name).localeCompare(b.name_kana ?? b.name, "ja")
          );
        case "name":
          return (a.name_kana ?? a.name).localeCompare(
            b.name_kana ?? b.name,
            "ja"
          );
        case "visited": {
          const da = latestVisitDate.get(a.id) ?? "";
          const db = latestVisitDate.get(b.id) ?? "";
          return db.localeCompare(da); // 新しい順、未訪問は最後
        }
      }
    });
    return list;
  }, [
    spots,
    selectedRegion,
    filters,
    visitedIds,
    hiddenIds,
    sortKey,
    latestVisitDate,
    seriesStyles,
    now,
  ]);

  const plannedPager = usePagedItems(plannedSpots, CLIENT_PAGE_SIZE);
  const recentVisitsPager = usePagedItems(recentVisits, CLIENT_PAGE_SIZE);
  const myReviewsPager = usePagedItems(myReviews, CLIENT_PAGE_SIZE);
  const hiddenSpotsPager = usePagedItems(hiddenSpots, CLIENT_PAGE_SIZE);
  const privateSpotsPager = usePagedItems(myPrivateSpots, CLIENT_PAGE_SIZE);
  const filteredSpotsPager = usePagedItems(filteredSpots, CLIENT_PAGE_SIZE);
  const { setPage: setFilteredPage } = filteredSpotsPager;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 絞り込み・並び順・地域が変わったら1ページ目に戻す(値は中で読まず、変わったことだけを合図に使う)
  useEffect(() => {
    setFilteredPage(1);
  }, [selectedRegion, filters, sortKey, setFilteredPage]);

  if (loading) {
    return (
      <main className="p-4">
        <p className="text-sm text-gray-500">読み込み中…</p>
      </main>
    );
  }

  // トップ画面: 2カラム(左=最近の訪問、右=都道府県別)
  if (!selectedRegion) {
    return (
      <>
      <main className="mx-auto max-w-4xl p-4">
        <h1 className="mb-4 text-lg font-bold">スポット</h1>
        {dataError && (
          <LoadErrorBanner
            message={dataError}
            onRetry={() => {
              setDataError(null);
              loadPrivateSpots();
              loadVisits();
              loadVisitPlans();
              loadPlanLists();
              loadMyReviews();
              loadSpotHides();
            }}
            className="mb-4"
          />
        )}

        {/* 狭い画面では2つの柱をタブで切り替える(管理画面と同じ考え方)。
            縦に積むと、自分の記録を全部スクロールしないと「探す」に届かない。
            「探す」は探し方ごとに分ける —— 右の柱の中にもう1段の切り替えを置くと、
            タブで柱を選んでから同じ行の中でもう一度選ぶことになる */}
        <TabBar
          className="sm:hidden"
          value={spotsTab === "mine" ? "mine" : browseMode}
          onChange={(key) => {
            if (key === "mine") {
              setSpotsTab("mine");
              return;
            }
            setSpotsTab("browse");
            setBrowseMode(key);
          }}
          tabs={[
            { key: "mine", label: "自分の記録" },
            { key: "region", label: `探す: ${regionLabel}` },
            { key: "series", label: "探す: シリーズ" },
          ]}
        />

        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <section className={spotsTab === "mine" ? "" : "hidden sm:block"}>
            {/* 訪問予定(個別のブックマーク)。0件のときは出さない */}
            {plannedSpots.length > 0 && (
              <div className="mb-6">
                <h2 className="mb-4 text-lg font-bold">訪問予定</h2>
                <PagedListHeader
                  page={plannedPager.page}
                  totalPages={plannedPager.totalPages}
                  total={plannedPager.total}
                  onChange={plannedPager.setPage}
                />
                <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                  {plannedPager.pageItems.map(({ plan, spot }) => (
                    <li key={plan.id}>
                      <button
                        type="button"
                        onClick={() => setDetailSpotId(spot.id)}
                        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50"
                      >
                        <SpotBadge
                          rank={spot.rank}
                          series={spot.series}
                          seriesStyles={seriesStyles}
                          rankEnabled={rankEnabled}
                          isPrivate={spot.status === "private"}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{spot.name}</p>
                          <p className="text-xs text-gray-500">
                            {formatSpotMeta(spot, { rankEnabled, includeCategories: false })}
                          </p>
                        </div>
                        <span className="shrink-0 text-xs text-gray-400">
                          {formatJstDate(plan.created_at)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <PagedListFooter
                  page={plannedPager.page}
                  totalPages={plannedPager.totalPages}
                  onChange={plannedPager.setPage}
                />
              </div>
            )}

            {/* 訪問予定リスト(旅程)。見出し+追加ボタンは0件でも常に出す */}
            <div className="mb-6">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold">訪問予定リスト</h2>
                <div className="flex shrink-0 items-center gap-2">
                  {/* アーカイブの入口。**1件もしまっていないうちは出さない** ——
                      押した先が空で終わるだけのボタンになるため(アーカイブ自体は
                      リストの詳細から行うので、そこで存在を知れる) */}
                  {archivedPlanLists.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowArchive(true)}
                      className="rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
                    >
                      🗄️ アーカイブ({archivedPlanLists.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowListForm(true)}
                    className="rounded-lg border border-blue-600 bg-white px-2.5 py-1 text-xs font-medium text-blue-600 hover:bg-blue-50"
                  >
                    + 訪問予定リストを追加
                  </button>
                </div>
              </div>
              {planLists.length === 0 ? (
                <p className="text-sm text-gray-500">
                  訪問予定リストはまだありません。「+ 訪問予定リストを追加」で旅程を作れます。
                </p>
              ) : (
                <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                  {planLists.map((list) => (
                    <li key={list.id}>
                      <button
                        type="button"
                        onClick={() => setDetailListId(list.id)}
                        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50"
                      >
                        <span
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm"
                          aria-hidden
                        >
                          📋
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{list.title}</p>
                          <p className="text-xs text-gray-500">
                            {formatPlanDateRange(list.start_date, list.end_date)}
                            {" ・ "}
                            {list.spot_ids.length}スポット
                            {list.visited_spot_ids.length > 0 &&
                              `(訪問済み ${list.visited_spot_ids.length})`}
                          </p>
                        </div>
                        <span className="shrink-0 text-gray-400">›</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="mb-6">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold">最近の訪問場所</h2>
                {/* この種別だけか、全部の種別か。切り替えたら1ページ目から */}
                <div className="flex shrink-0 overflow-hidden rounded-full border border-gray-300 text-xs font-medium">
                  {[
                    {
                      all: false,
                      label: spotTypeByKey.get(spotTypeKey)?.label ?? "この種別",
                    },
                    { all: true, label: "すべての種別" },
                  ].map(({ all, label }) => (
                    <button
                      key={String(all)}
                      type="button"
                      aria-pressed={recentAllTypes === all}
                      onClick={() => {
                        setRecentAllTypes(all);
                        recentVisitsPager.setPage(1);
                      }}
                      className={`px-2.5 py-1 ${
                        recentAllTypes === all
                          ? "bg-blue-600 text-white"
                          : "bg-white text-gray-500"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {recentVisits.length === 0 ? (
                <p className="text-sm text-gray-500">
                  まだ訪問記録がありません。
                </p>
              ) : (
                <>
                  <PagedListHeader
                    page={recentVisitsPager.page}
                    totalPages={recentVisitsPager.totalPages}
                    total={recentVisitsPager.total}
                    onChange={recentVisitsPager.setPage}
                  />
                  <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                    {recentVisitsPager.pageItems.map((visit) => {
                      // バッジはそのスポットの種別の設定で描く(ほかの種別の行もある)
                      const own = visit.spot_type_key === spotTypeKey;
                      const visitType = spotTypeByKey.get(visit.spot_type_key);
                      const visitRankEnabled = own
                        ? rankEnabled
                        : getSpotTypeSetting(visitType, "rank_enabled");
                      const spot = {
                        region: visit.spot_region,
                        rank: visit.spot_rank,
                        series: visit.spot_series,
                      };
                      return (
                        <li key={visit.id}>
                          <button
                            type="button"
                            onClick={() => setDetailSpotId(visit.spot_id)}
                            className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50"
                          >
                            <SpotBadge
                              rank={visit.spot_rank}
                              series={visit.spot_series}
                              seriesStyles={own ? seriesStyles : resolveSeriesStyles(visitType)}
                              rankEnabled={visitRankEnabled}
                              isPrivate={visit.spot_status === "private"}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium">{visit.spot_name}</p>
                              <p className="text-xs text-gray-500">
                                {/* ほかの種別のスポットは、どの地図のものかを先頭に添える */}
                                {!own && visitType && (
                                  <span className="mr-1 rounded bg-gray-100 px-1.5 py-0.5 text-gray-600">
                                    {visitType.label}
                                  </span>
                                )}
                                {formatSpotMeta(spot, {
                                  rankEnabled: visitRankEnabled,
                                  includeCategories: false,
                                })}
                              </p>
                              {/* メモは1行に収まる分だけ出し、はみ出した分は末尾を「…」で省く(改行は空白に畳む) */}
                              {visit.memo?.trim() && (
                                <p className="truncate text-xs text-gray-600">
                                  {visit.memo.trim()}
                                </p>
                              )}
                            </div>
                            {/* 未訪問記録(訪問済みに数えない記録)はバッジで見分ける */}
                            {visit.unvisited && (
                              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-700">
                                未訪問
                              </span>
                            )}
                            <span className="shrink-0 text-xs text-gray-400">
                              {visit.unvisited && !visit.visited_on
                                ? "下調べ"
                                : formatVisitedOn(visit.visited_on)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <PagedListFooter
                    page={recentVisitsPager.page}
                    totalPages={recentVisitsPager.totalPages}
                    onChange={recentVisitsPager.setPage}
                  />
                </>
              )}
            </div>
            {myReviews.length > 0 && (
              <div className="mb-6">
                <h2 className="mb-4 text-lg font-bold">自分が書いた口コミ</h2>
                <PagedListHeader
                  page={myReviewsPager.page}
                  totalPages={myReviewsPager.totalPages}
                  total={myReviewsPager.total}
                  onChange={myReviewsPager.setPage}
                />
                <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                  {myReviewsPager.pageItems.map((review) => (
                    <li key={review.id}>
                      <button
                        type="button"
                        onClick={() => setDetailSpotId(review.spot_id)}
                        className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-gray-50"
                      >
                        <SpotBadge
                          rank={review.spot_rank}
                          series={review.spot_series}
                          seriesStyles={seriesStyles}
                          rankEnabled={rankEnabled}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{review.spot_name}</p>
                          <p className="text-xs text-gray-500">
                            {formatSpotMeta(
                              {
                                region: review.spot_region,
                                rank: review.spot_rank,
                                series: review.spot_series,
                              },
                              { rankEnabled }
                            )}
                          </p>
                          <p className="mt-1 line-clamp-2 text-sm text-gray-700">
                            {review.body}
                          </p>
                        </div>
                        <span className="shrink-0 text-xs text-gray-400">
                          {formatJstDate(review.created_at)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <PagedListFooter
                  page={myReviewsPager.page}
                  totalPages={myReviewsPager.totalPages}
                  onChange={myReviewsPager.setPage}
                />
              </div>
            )}
            {myPrivateSpots.length > 0 && (
              <div className="mb-6">
                <h2 className="mb-4 text-lg font-bold">自分の非公開スポット</h2>
                <PagedListHeader
                  page={privateSpotsPager.page}
                  totalPages={privateSpotsPager.totalPages}
                  total={privateSpotsPager.total}
                  onChange={privateSpotsPager.setPage}
                />
                <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                  {privateSpotsPager.pageItems.map((spot) => (
                    <li key={spot.id}>
                      <button
                        type="button"
                        onClick={() => setDetailSpotId(spot.id)}
                        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50"
                      >
                        <SpotBadge
                          rank={spot.rank}
                          series={spot.series}
                          seriesStyles={seriesStyles}
                          rankEnabled={rankEnabled}
                          isPrivate={spot.status === "private"}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{spot.name}</p>
                          <p className="text-xs text-gray-500">
                            {formatSpotMeta(spot, { rankEnabled, includeCategories: false })}
                          </p>
                        </div>
                        <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">
                          非公開
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <PagedListFooter
                  page={privateSpotsPager.page}
                  totalPages={privateSpotsPager.totalPages}
                  onChange={privateSpotsPager.setPage}
                />
              </div>
            )}
            {/* 非表示にしたスポット(地図・一覧から除外中)。解除の入口として
                ここにだけ表示する。0件のときは出さない */}
            {hiddenSpots.length > 0 && (
              <div className="mb-6">
                <h2 className="mb-1 text-lg font-bold">非表示にしたスポット</h2>
                <p className="mb-4 text-xs text-gray-500">
                  地図・一覧に表示していないスポットです。タップして開き、「非表示を解除」で元に戻せます。
                </p>
                <PagedListHeader
                  page={hiddenSpotsPager.page}
                  totalPages={hiddenSpotsPager.totalPages}
                  total={hiddenSpotsPager.total}
                  onChange={hiddenSpotsPager.setPage}
                />
                <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                  {hiddenSpotsPager.pageItems.map((spot) => (
                    <li key={spot.id}>
                      <button
                        type="button"
                        onClick={() => setDetailSpotId(spot.id)}
                        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50"
                      >
                        <SpotBadge
                          rank={spot.rank}
                          series={spot.series}
                          seriesStyles={seriesStyles}
                          rankEnabled={rankEnabled}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{spot.name}</p>
                          <p className="text-xs text-gray-500">
                            {formatSpotMeta(spot, { rankEnabled, includeCategories: false })}
                          </p>
                        </div>
                        <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">
                          非表示中
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <PagedListFooter
                  page={hiddenSpotsPager.page}
                  totalPages={hiddenSpotsPager.totalPages}
                  onChange={hiddenSpotsPager.setPage}
                />
              </div>
            )}
          </section>

          <section className={spotsTab === "browse" ? "" : "hidden sm:block"}>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold">
                {browseMode === "region"
                  ? `${regionLabel}から探す`
                  : "シリーズから探す"}
              </h2>
              {/* 探し方の切り替え。狭い画面ではタブが同じ役目を持つので出さない */}
              <div className="hidden overflow-hidden rounded-lg border border-gray-300 text-xs sm:flex">
                <button
                  type="button"
                  onClick={() => setBrowseMode("region")}
                  className={`px-2.5 py-1 font-medium ${
                    browseMode === "region"
                      ? "bg-blue-600 text-white"
                      : "bg-white text-gray-500"
                  }`}
                >
                  {regionLabel}
                </button>
                <button
                  type="button"
                  onClick={() => setBrowseMode("series")}
                  className={`px-2.5 py-1 font-medium ${
                    browseMode === "series"
                      ? "bg-blue-600 text-white"
                      : "bg-white text-gray-500"
                  }`}
                >
                  シリーズ
                </button>
              </div>
            </div>

            {browseMode === "region" && regionScope === "jp" ? (
              <>
                {/* 日本が対象の種別は、日本の形に並べたマス目で出す。47行のリストより
                    「どこに行ったか」が一目で分かる(PrefectureTileMap) */}
                <PrefectureTileMap rows={regionRows} onSelect={selectRegionFromBrowse} />
                {/* 都道府県に当てはまらない値(海外の座標の混入など)は、消さずに下に並べる */}
                {regionRows.some((row) => !isPrefecture(row.region)) && (
                  <ul className="mt-3 divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                    {regionRows
                      .filter((row) => !isPrefecture(row.region))
                      .map((row) => (
                        <li key={row.region}>
                          <button
                            type="button"
                            onClick={() => selectRegionFromBrowse(row.region)}
                            className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-gray-50"
                          >
                            <span className="font-medium">{row.region}</span>
                            <span className="text-sm text-gray-500">
                              <span className="mr-2 text-green-600">✓ {row.visited}</span>/{" "}
                              {row.total} 件
                            </span>
                          </button>
                        </li>
                      ))}
                  </ul>
                )}
              </>
            ) : browseMode === "region" ? (
              <>
                <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                  {regionRows.map((row) => (
                    <li key={row.region}>
                      <button
                        type="button"
                        onClick={() => selectRegionFromBrowse(row.region)}
                        className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-gray-50"
                      >
                        <span className="font-medium">{row.region}</span>
                        <span className="text-sm text-gray-500">
                          <span className="mr-2 text-green-600">
                            ✓ {row.visited}
                          </span>
                          / {row.total} 件
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {regionRows.length === 0 && (
                  <p className="text-sm text-gray-500">
                    スポットが未登録です。地図から追加してください。
                  </p>
                )}
              </>
            ) : (
              <>
                <form
                  onSubmit={handleManagementSearchSubmit}
                  className="mb-2 flex flex-wrap items-center gap-2"
                >
                  <input
                    type="search"
                    value={managementSearchInput}
                    onChange={(e) => setManagementSearchInput(e.target.value)}
                    placeholder={`名前・${regionLabel}で検索`}
                    className="min-w-40 flex-1 rounded-lg border border-gray-300 px-3 py-1.5 text-sm"
                  />
                  <button
                    type="submit"
                    className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white"
                  >
                    検索
                  </button>
                </form>
                {rankEnabled && (
                  <div className="mb-2">
                    <RankFilter
                      selected={managementRanks}
                      onChange={(ranks) => {
                        setManagementPage(1);
                        setManagementRanks(ranks);
                      }}
                    />
                  </div>
                )}
                {managementAvailableSeries.length > 1 && (
                  <div className="mb-2">
                    <SeriesFilter
                      series={managementAvailableSeries}
                      selected={managementSeries}
                      onChange={handleManagementSeriesChange}
                      seriesStyles={seriesStyles}
                      collapsible
                    />
                  </div>
                )}
                {/* カテゴリは絞り込みモーダル(FilterBar)と同じ見出しと器と並び。選んだカテゴリが
                    選択肢から消えても(データの入れ替えなど)外せるよう、選択中のものは残す */}
                {(managementAvailableCategories.length > 1 ||
                  managementCategories.length > 0) && (
                  <div className="mb-2">
                    <span className="mb-1 block text-xs font-medium text-gray-500">
                      カテゴリ
                    </span>
                    <ChoiceRow
                      options={[
                        ...managementAvailableCategories,
                        ...managementCategories.filter(
                          (c) => !managementAvailableCategories.includes(c)
                        ),
                      ].map((category) => ({ value: category, content: category }))}
                      selected={managementCategories}
                      onChange={(selected) => {
                        setManagementPage(1);
                        setManagementCategories(selected);
                      }}
                    />
                  </div>
                )}
                {managementLoaded && managementTotal > 0 && (
                  <PagedListHeader
                    page={managementPage}
                    totalPages={managementTotalPages}
                    total={managementTotal}
                    loading={managementLoading}
                    onChange={handleManagementPageChange}
                  />
                )}
                {!managementLoaded ? (
                  <p className="text-sm text-gray-500">読み込み中…</p>
                ) : (
                  <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                    {managementItems.map((spot) => (
                      <li key={spot.id}>
                        <button
                          type="button"
                          onClick={() => setDetailSpotId(spot.id)}
                          className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50"
                        >
                          <SpotBadge
                          rank={spot.rank}
                          series={spot.series}
                          seriesStyles={seriesStyles}
                          rankEnabled={rankEnabled}
                          isPrivate={spot.status === "private"}
                          size="sm"
                        />
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{spot.name}</p>
                            <p className="text-xs text-gray-500">
                              {formatSpotMeta(spot, { rankEnabled, includeCategories: false })}
                            </p>
                          </div>
                          {spot.status !== "published" && (
                            <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">
                              {STATUS_LABELS[spot.status]}
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {managementLoaded && managementItems.length === 0 && (
                  <p className="mt-2 text-sm text-gray-500">
                    条件に合うスポットがありません。
                  </p>
                )}
                {managementLoaded && managementTotal > 0 && (
                  <PagedListFooter
                    page={managementPage}
                    totalPages={managementTotalPages}
                    loading={managementLoading}
                    onChange={handleManagementPageChange}
                  />
                )}
              </>
            )}
          </section>
        </div>

        {detailSpotId && (
          <SpotDetailModal
            spotId={detailSpotId}
            spots={browseMode === "series" ? managementItems : spots}
            readOnly={otherTypeSpotIds.has(detailSpotId)}
            onClose={() => setDetailSpotId(null)}
            onVisitChange={loadVisits}
            onSpotChange={refreshAfterSpotChange}
            onSpotDeleted={refreshAfterSpotDelete}
            onVisitPlanChange={loadVisitPlans}
            onPlanListChange={loadPlanLists}
            onReviewChange={loadMyReviews}
            onHideChange={handleHideChange}
            onOpenSpot={setDetailSpotId}
          />
        )}

        {(showListForm || editingList) && (
          <VisitPlanListFormModal
            typeKey={spotTypeKey}
            edit={editingList ?? undefined}
            onClose={() => {
              setShowListForm(false);
              setEditingList(null);
            }}
            onSaved={loadPlanLists}
          />
        )}

        {/* アーカイブの一覧。詳細はこの上に重なるので、閉じるとここへ戻ってくる */}
        {showArchive && (
          <PlanListArchiveModal
            lists={archivedPlanLists}
            onClose={() => setShowArchive(false)}
            onOpenList={setDetailListId}
          />
        )}

        {detailListId && (
          <VisitPlanListDetailModal
            listId={detailListId}
            spotsById={spotById}
            seriesStyles={seriesStyles}
            rankEnabled={rankEnabled}
            onClose={() => setDetailListId(null)}
            onEdit={(list) => {
              setDetailListId(null);
              // 編集は地図の作成モードへ進む導線なので、アーカイブの一覧は閉じる
              setShowArchive(false);
              setEditingList(list);
            }}
            onDeleted={() => {
              setDetailListId(null);
              loadPlanLists();
            }}
            onChanged={loadPlanLists}
            onOpenSpot={(id) => {
              setDetailListId(null);
              setDetailSpotId(id);
            }}
          />
        )}
      </main>

      <SpotDownloadDialogs cache={spotCache} />
      </>
    );
  }

  // スポット一覧(都道府県を選択した直後)
  return (
    <>
    <main className="mx-auto max-w-lg p-4">
      <div className="mb-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedRegion(null)}
          className="rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm text-gray-600"
        >
          ← {regionLabel}
        </button>
        <h1 className="text-lg font-bold">{selectedRegion}</h1>
        {/* 行った数。都道府県のマス目には件数を書いていないので、ここで出す */}
        {(() => {
          const row = regionRows.find((r) => r.region === selectedRegion);
          return row ? (
            <span className="ml-auto text-sm text-gray-500">
              <span className="mr-1 text-green-600">✓ {row.visited}</span>/ {row.total} 件
            </span>
          ) : null;
        })()}
      </div>

      <div className="mb-3 space-y-2">
        <FilterBar
          spots={spots.filter((s) => s.region === selectedRegion)}
          filters={filters}
          onChange={setFilters}
          seriesStyles={seriesStyles}
          rankEnabled={rankEnabled}
          categories={categories}
        />
        <select
          value={sortKey}
          onChange={(e) => setSortKey(e.target.value as SortKey)}
          className="rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm"
        >
          <option value="series">{rankEnabled ? "ランク順" : "シリーズ順"}</option>
          <option value="name">名前順</option>
          <option value="visited">訪問日順</option>
        </select>
      </div>

      {filteredSpots.length > 0 && (
        <PagedListHeader
          page={filteredSpotsPager.page}
          totalPages={filteredSpotsPager.totalPages}
          total={filteredSpotsPager.total}
          onChange={filteredSpotsPager.setPage}
        />
      )}
      <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
        {filteredSpotsPager.pageItems.map((spot) => (
          <li key={spot.id}>
            <button
              type="button"
              onClick={() => setDetailSpotId(spot.id)}
              className={`flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50 ${
                // 時期外・営業時間外は地図の灰色のピンと同じく、退いて見せる(隠さない)
                isDimmed(filters, spot, now) ? "opacity-50" : ""
              }`}
            >
              <SpotBadge
                rank={spot.rank}
                series={spot.series}
                seriesStyles={seriesStyles}
                rankEnabled={rankEnabled}
                isPrivate={spot.status === "private"}
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{spot.name}</p>
                <p className="text-xs text-gray-500">
                  {/* 都道府県の中の一覧なので地域は出さない(見出しに出ている) */}
                  {formatSpotMeta(spot, {
                    rankEnabled,
                    includeRegion: false,
                    includeCategories: false,
                  })}
                </p>
              </div>
              {spot.status === "private" && (
                <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">
                  非公開
                </span>
              )}
              {visitedIds.has(spot.id) && (
                <span className="shrink-0 text-green-600">✓</span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {filteredSpots.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">
          条件に合うスポットがありません。
        </p>
      ) : (
        <PagedListFooter
          page={filteredSpotsPager.page}
          totalPages={filteredSpotsPager.totalPages}
          onChange={filteredSpotsPager.setPage}
        />
      )}

      {detailSpotId && (
        <SpotDetailModal
          spotId={detailSpotId}
          spots={spots}
          readOnly={otherTypeSpotIds.has(detailSpotId)}
          onClose={() => setDetailSpotId(null)}
          onVisitChange={loadVisits}
          onSpotChange={refreshAfterSpotChange}
          onSpotDeleted={refreshAfterSpotDelete}
          onVisitPlanChange={loadVisitPlans}
          onPlanListChange={loadPlanLists}
          onReviewChange={loadMyReviews}
          onHideChange={handleHideChange}
          onOpenSpot={setDetailSpotId}
        />
      )}
    </main>
    <SpotDownloadDialogs cache={spotCache} />
    </>
  );
}
