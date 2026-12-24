/**
 * API client using ky.
 *
 * Base URL is resolved from VITE_KEIBA_API_BASE_URL env var (override) or the
 * default http://127.0.0.1:8765 (matches scripts/dev.sh).
 *
 * Error handling helpers (`getStatus`, `formatErrorMessage`, `isNotFoundError`,
 * etc.) are exported here so all toast.error / EmptyState callers can
 * surface human-friendly Japanese messages instead of raw stack traces.
 */
import { HTTPError } from 'ky';
import ky from 'ky';
import { getApiBaseUrl } from './api-base';
import { isRemote } from './remote';
import type {
  CalendarResponse,
  DataCoverage,
  BetBreakdown,
  BetRecordBulkIn,
  BetRecordIn,
  BetRecordList,
  BetRecordOut,
  BetSummary,
  BetTimeseries,
  BulkPredictionsResponse,
  DiscoverTodayRaceIdsResponse,
  EdgeDay,
  EdgeRace,
  EdgeReport,
  HealthResponse,
  JobAccepted,
  JobInfo,
  MetricsSummary,
  ModelMeta,
  PredictionResponse,
  RaceDetail,
  RecommendationsResponse,
  ScraperRecentActivity,
  ScraperRunRequest,
  ScraperRunResultsRequest,
  ScraperRunShutubaRequest,
  ScraperStatus,
  SettingsResponse,
  SettingsUpdate,
  HorseHistoryResponse,
  SimulationRequest,
  SimulationResponse,
  SimulationRunListResponse,
  TrainRequest,
  UpcomingRacesResponse,
  UpdateModelRequest,
} from '@/types/api';

// Cache the in-flight construction Promise (not the resolved client) so that
// concurrent first-call invocations share a single ky instance and avoid
// duplicate base-URL resolution.
let _clientPromise: Promise<ReturnType<typeof ky.create>> | null = null;

function getClient(): Promise<ReturnType<typeof ky.create>> {
  if (!_clientPromise) {
    _clientPromise = (async () => {
      const baseUrl = await getApiBaseUrl();
      // ky の既定タイムアウトは 10 秒。この API には SQLite の集計や推論で
      // それを超えるものがあるため、既定を 30 秒に延長する。
      // 推論系 (predictions / recommendations) はさらに個別に延長する。
      return ky.create({
        prefixUrl: `${baseUrl}/api`,
        retry: 0,
        timeout: 30_000,
        hooks: {
          afterResponse: [
            // 公開用の画面でログインの期限が切れた
            (_request, _options, response) => {
              if (isRemote && response.status === 401) {
                const here = window.location.pathname + window.location.search;
                window.location.assign(`/login?next=${encodeURIComponent(here)}`);
              }
            },
          ],
        },
      });
    })();
  }
  return _clientPromise;
}

export function fetchHealth(): Promise<HealthResponse> {
  return getClient().then((c) => c.get('health').json<HealthResponse>());
}

export function fetchUpcomingRaces(days = 7): Promise<UpcomingRacesResponse> {
  return getClient().then((c) =>
    c.get('races/upcoming', { searchParams: { days } }).json<UpcomingRacesResponse>()
  );
}

export function fetchThisWeekendRaces(): Promise<UpcomingRacesResponse> {
  return getClient().then((c) =>
    c.get('races/this_weekend').json<UpcomingRacesResponse>()
  );
}

export function fetchRacesByDate(date: string): Promise<UpcomingRacesResponse> {
  return getClient().then((c) =>
    c.get('races/by_date', { searchParams: { date } }).json<UpcomingRacesResponse>()
  );
}

export function fetchRaceDetail(raceId: string): Promise<RaceDetail> {
  return getClient().then((c) => c.get(`races/${raceId}`).json<RaceDetail>());
}

/** 期間内の日ごとの取込状況 (カレンダー表示用)。1 レースも無い日は返らない。 */
export function fetchRacesCalendar(from: string, to: string): Promise<CalendarResponse> {
  return getClient().then((c) =>
    c.get('races/calendar', { searchParams: { from, to } }).json<CalendarResponse>()
  );
}

/** 取込済みデータ全体の状況 (期間・レース数・結果の有無)。 */
export function fetchDataCoverage(): Promise<DataCoverage> {
  return getClient().then((c) => c.get('races/coverage').json<DataCoverage>());
}

// 起動後の最初の 1 回は特徴量の読み込みがあり、新しいレースを取り込んだ直後は作り直しに
// 1〜2 分かかるため、既定より長く待つ。
const EDGE_TIMEOUT = 300_000;

export function fetchEdgeRace(raceId: string): Promise<EdgeRace> {
  return getClient().then((c) =>
    c.get(`edge/races/${raceId}`, { timeout: EDGE_TIMEOUT }).json<EdgeRace>()
  );
}

export function fetchEdgeDay(date: string): Promise<EdgeDay> {
  return getClient().then((c) =>
    c.get(`edge/days/${date}`, { timeout: EDGE_TIMEOUT }).json<EdgeDay>()
  );
}

export function fetchEdgeReport(): Promise<EdgeReport> {
  return getClient().then((c) => c.get('edge/report').json<EdgeReport>());
}

export function fetchPredictions(raceId: string): Promise<PredictionResponse> {
  // RaceDetail は馬ごとの予測 (score/win_prob/place_prob) のみを使用し、連系確率は
  // 推奨買目 (/recommendations) から取得する。combinations も計算すると PL モンテ
  // カルロ (n=10000) の実行で遅くなるため、include_combinations=false で省く。
  return getClient().then((c) =>
    c
      .get(`predictions/${raceId}`, {
        searchParams: { include_combinations: false },
        timeout: 120_000,
      })
      .json<PredictionResponse>()
  );
}

export function fetchBulkPredictions(
  race_ids: string[],
  top_n = 3,
): Promise<BulkPredictionsResponse> {
  if (race_ids.length === 0) {
    return Promise.resolve({ predictions: {} });
  }
  return getClient().then((c) =>
    c
      .get('predictions/bulk', {
        searchParams: { race_ids: race_ids.join(','), top_n },
        // 1 レースあたり数秒 × 頭数分。1 日分だと数分かかる
        timeout: 600_000,
      })
      .json<BulkPredictionsResponse>()
  );
}

export function fetchMetricsSummary(range = '30d'): Promise<MetricsSummary> {
  return getClient().then((c) =>
    c.get('metrics/summary', { searchParams: { range } }).json<MetricsSummary>()
  );
}

export function fetchModels(): Promise<ModelMeta[]> {
  return getClient().then((c) => c.get('models').json<ModelMeta[]>());
}

export function fetchModel(id: number): Promise<ModelMeta> {
  return getClient().then((c) => c.get(`models/${id}`).json<ModelMeta>());
}

export function activateModel(id: number): Promise<ModelMeta> {
  return getClient().then((c) => c.post(`models/${id}/activate`).json<ModelMeta>());
}

export function updateModel(id: number, body: UpdateModelRequest): Promise<ModelMeta> {
  return getClient().then((c) => c.patch(`models/${id}`, { json: body }).json<ModelMeta>());
}

export function deleteModel(id: number): Promise<void> {
  return getClient().then((c) => c.delete(`models/${id}`).then(() => undefined));
}

export function compactModelIds(): Promise<void> {
  return getClient().then((c) => c.post('models/compact').then(() => undefined));
}

export function trainModel(body: TrainRequest): Promise<JobAccepted> {
  return getClient().then((c) => c.post('models/train', { json: body }).json<JobAccepted>());
}

/** モデルを実運用の賭けルールで再計測し、metrics_json に保存する (非同期ジョブ)。 */
export function evaluateModel(id: number): Promise<JobAccepted> {
  return getClient().then((c) => c.post(`models/${id}/evaluate`).json<JobAccepted>());
}

export function fetchScraperStatus(): Promise<ScraperStatus> {
  return getClient().then((c) => c.get('scraper/status').json<ScraperStatus>());
}

export function fetchScraperRecentActivity(minutes = 10): Promise<ScraperRecentActivity> {
  return getClient().then((c) =>
    c
      .get('scraper/recent_activity', { searchParams: { minutes } })
      .json<ScraperRecentActivity>()
  );
}

export function fetchJob(jobId: string): Promise<JobInfo> {
  return getClient().then((c) => c.get(`jobs/${jobId}`).json<JobInfo>());
}

export function runScraper(body: ScraperRunRequest): Promise<JobAccepted> {
  return getClient().then((c) => c.post('scraper/run', { json: body }).json<JobAccepted>());
}

export function runShutubaScraper(body: ScraperRunShutubaRequest): Promise<JobAccepted> {
  return getClient().then((c) => c.post('scraper/run_shutuba', { json: body }).json<JobAccepted>());
}

export function runResultsScraper(body: ScraperRunResultsRequest = {}): Promise<JobAccepted> {
  return getClient().then((c) => c.post('scraper/run_results', { json: body }).json<JobAccepted>());
}

export function discoverTodayRaceIds(date?: string): Promise<DiscoverTodayRaceIdsResponse> {
  const searchParams: Record<string, string> = date ? { date } : {};
  return getClient().then((c) =>
    c
      .get('scraper/discover_today_race_ids', Object.keys(searchParams).length ? { searchParams } : {})
      .json<DiscoverTodayRaceIdsResponse>()
  );
}

export function stopScraper(): Promise<{ stopped: boolean }> {
  return getClient().then((c) => c.post('scraper/stop').json<{ stopped: boolean }>());
}

export function fetchSettings(): Promise<SettingsResponse> {
  return getClient().then((c) => c.get('settings').json<SettingsResponse>());
}

export function updateSettings(body: SettingsUpdate): Promise<SettingsResponse> {
  return getClient().then((c) => c.put('settings', { json: body }).json<SettingsResponse>());
}

// ── Bet aggregation ───────────────────────────────────────────────────────────

export interface BetFilterParams {
  from?: string;        // YYYY-MM-DD
  to?: string;          // YYYY-MM-DD
  bet_type?: string;
  source?: string;      // 'recommendation' | 'manual'
  race_ids?: string;    // カンマ区切り。一覧だけで使える
}

/**
 * params オブジェクトから空でない値のみを searchParams 形式の dict にまとめる。
 * undefined/null/空文字は除外する。bet 系 fetcher で重複していた if-set ブロックを共通化したもの。
 */
function buildSearchParams(params: object): Record<string, string | number> {
  const result: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      result[key] = value;
    }
  }
  return result;
}

export function fetchBetList(
  params: BetFilterParams & { page?: number; page_size?: number }
): Promise<BetRecordList> {
  const searchParams = buildSearchParams(params);
  return getClient().then((c) => c.get('bets', { searchParams }).json<BetRecordList>());
}

export function fetchBetSummary(params: BetFilterParams = {}): Promise<BetSummary> {
  const searchParams = buildSearchParams(params);
  return getClient().then((c) =>
    c.get('bets/summary', { searchParams }).json<BetSummary>()
  );
}

export function fetchBetTimeseries(
  params: BetFilterParams & { bucket?: 'day' | 'week' | 'month' }
): Promise<BetTimeseries> {
  const searchParams = buildSearchParams(params);
  return getClient().then((c) =>
    c.get('bets/timeseries', { searchParams }).json<BetTimeseries>()
  );
}

export function fetchBetBreakdown(
  params: BetFilterParams & { group_by?: 'bet_type' | 'race_class' | 'month' | 'source' }
): Promise<BetBreakdown> {
  const searchParams = buildSearchParams(params);
  return getClient().then((c) =>
    c.get('bets/breakdown', { searchParams }).json<BetBreakdown>()
  );
}

/** CSV エクスポート URL を組み立てる。fetch ではなくブラウザの href に渡す想定。 */
export async function buildBetExportUrl(params: BetFilterParams): Promise<string> {
  const baseUrl = await getApiBaseUrl();
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(buildSearchParams(params))) {
    searchParams.set(key, String(value));
  }
  const qs = searchParams.toString();
  return `${baseUrl}/api/bets/export.csv${qs ? '?' + qs : ''}`;
}

// ── 馬の過去走 ────────────────────────────────────────────────────────────────

/**
 * その馬の過去走。`before` を渡すと、その日より**厳密に前**のレースのみを返す。
 * 出走馬一覧から前走の成績を確認するために使用する。
 */
export function fetchHorseHistory(
  horseId: string,
  params?: { before?: string; limit?: number },
): Promise<HorseHistoryResponse> {
  const searchParams: Record<string, string | number> = {};
  if (params?.before) searchParams.before = params.before;
  if (params?.limit != null) searchParams.limit = params.limit;
  return getClient().then((c) =>
    c.get(`horses/${horseId}/history`, { searchParams }).json<HorseHistoryResponse>(),
  );
}

// ── Recommendations / Bet creation ────────────────────────────────────────────

export interface RecommendationParams {
  top_k?: number;
  /** このレースに限定した上書き。未指定なら Settings の値を使用する。 */
  race_budget?: number;
  stake_unit?: number;
  /** 対象券種。空配列は送らない (バックエンドが 422 を返す)。 */
  bet_types?: string[];
}

export function fetchRecommendations(
  raceId: string,
  params?: RecommendationParams,
): Promise<RecommendationsResponse> {
  const searchParams: Record<string, string | number> = {};
  if (params?.top_k != null) searchParams.top_k = params.top_k;
  if (params?.race_budget != null) searchParams.race_budget = params.race_budget;
  if (params?.stake_unit != null) searchParams.stake_unit = params.stake_unit;
  if (params?.bet_types != null && params.bet_types.length > 0) {
    searchParams.bet_types = params.bet_types.join(',');
  }
  // 1 レース分でも特徴量生成と全券種の組み合わせ EV の計算で 15 秒前後かかる
  return getClient().then((c) =>
    c
      .get(`recommendations/${raceId}`, {
        timeout: 120_000,
        ...(Object.keys(searchParams).length ? { searchParams } : {}),
      })
      .json<RecommendationsResponse>()
  );
}

export function createBet(body: BetRecordIn): Promise<BetRecordOut> {
  return getClient().then((c) => c.post('bets', { json: body }).json<BetRecordOut>());
}

export async function deleteBet(id: number): Promise<void> {
  const c = await getClient();
  await c.delete(`bets/${id}`);
}

export async function deleteBets(ids: number[]): Promise<void> {
  const c = await getClient();
  await c.post('bets/bulk_delete', { json: { ids } });
}

export function createBetsBulk(body: BetRecordBulkIn): Promise<BetRecordList> {
  return getClient().then((c) => c.post('bets/bulk', { json: body }).json<BetRecordList>());
}

// ── Simulation ────────────────────────────────────────────────────────────────

/**
 * バックグラウンド job としてシミュレーションを開始する。
 * 即座に job_id を返し、UI は GET /api/jobs/{id} をポーリングして完了を待つ。
 * 完了時は job.result.run_id に保存済みの run id が入るため、UI は
 * getSimulationRun(run_id) で詳細を取得する。
 */
export function startSimulationJob(req: SimulationRequest): Promise<JobAccepted> {
  const searchParams: Record<string, string | number> = {
    race_budget: req.race_budget,
  };
  if (req.start) searchParams.start = req.start;
  if (req.end) searchParams.end = req.end;
  if (req.model_id != null) searchParams.model_id = req.model_id;
  // RACE 画面と同じ条件でシミュレーションできるようにする
  if (req.bet_types?.length) searchParams.bet_types = req.bet_types.join(',');
  return getClient().then((c) =>
    c
      .post('simulation/start', { searchParams })
      .json<JobAccepted>()
  );
}

/**
 * 保存済みシミュレーション実行の一覧を取得する (新しい順、最大 50 件)。
 * modelId を渡すと、そのモデルの実行のみに絞り込む (モデル詳細画面用)。
 */
export function listSimulationRuns(
  modelId?: number,
): Promise<SimulationRunListResponse> {
  const searchParams: Record<string, number> =
    modelId != null ? { model_id: modelId } : {};
  return getClient().then((c) =>
    c.get('simulation/runs', { searchParams }).json<SimulationRunListResponse>()
  );
}

/** 保存済みシミュレーション実行の詳細を取得する (グラフとテーブルを含む)。 */
export function getSimulationRun(runId: number): Promise<SimulationResponse> {
  return getClient().then((c) =>
    c.get(`simulation/runs/${runId}`).json<SimulationResponse>()
  );
}

/** 保存済みシミュレーション実行を削除する。 */
export function deleteSimulationRun(runId: number): Promise<void> {
  return getClient().then(async (c) => {
    await c.delete(`simulation/runs/${runId}`);
  });
}

// ── Error handling helpers ──────────────────────────────────────────────────

/**
 * Pull the HTTP status from any thrown value. ky throws HTTPError, but tests
 * and other paths may surface plain Error objects with a `status` field; we
 * accept both shapes.
 */
export function getStatus(err: unknown): number | null {
  if (err instanceof HTTPError) return err.response.status;
  if (typeof err === 'object' && err !== null) {
    const s = (err as { status?: unknown }).status;
    if (typeof s === 'number') return s;
  }
  // Fallback: pull "404" etc from the message string.
  if (err instanceof Error) {
    const m = err.message.match(/\b([45]\d{2})\b/);
    if (m) return Number(m[1]);
  }
  return null;
}

export function isNotFoundError(err: unknown): boolean {
  return getStatus(err) === 404;
}

export function isServiceUnavailableError(err: unknown): boolean {
  return getStatus(err) === 503;
}

export function isValidationError(err: unknown): boolean {
  const s = getStatus(err);
  return s === 400 || s === 422;
}

/** Try to extract `detail` text from a FastAPI HTTPException response. */
async function extractDetail(err: HTTPError): Promise<string | null> {
  try {
    const body = (await err.response.clone().json()) as { detail?: unknown };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail) && body.detail.length > 0) {
      const first = body.detail[0] as { msg?: unknown };
      if (typeof first?.msg === 'string') return first.msg;
    }
  } catch {
    /* noop — non-JSON body */
  }
  return null;
}

const STATUS_MESSAGES: Record<number, string> = {
  400: '入力内容に誤りがあります',
  401: '認証が必要です',
  403: '権限がありません',
  404: '対象が見つかりません',
  422: '入力内容を再確認してください',
  500: 'サーバーエラーが発生しました。時間をおいて再試行してください',
  502: 'バックエンドへの接続に失敗しました',
  503: 'サービスを利用できません (モデルが未学習などの可能性があります)',
  504: 'タイムアウトしました',
};

/**
 * Convert any error into a Japanese user-facing message. Use as the second
 * argument to toast.error so callers stay one-liners:
 *
 *   toast.error(await formatErrorMessage(err))
 *
 * Async because reading the response body for a `detail` field is async.
 */
function lookupStatusMessage(status: number | null): string | undefined {
  // status === 0 は HTTP では発生しないが、`status && X` と書くと戻り値の型に
  // 0 が残って `string | 0` になり、tsc strict で失敗する。そのため、明示的に
  // null チェックしてから table を参照する。
  if (status === null) return undefined;
  return STATUS_MESSAGES[status];
}

export async function formatErrorMessage(err: unknown): Promise<string> {
  const status = getStatus(err);

  if (err instanceof HTTPError) {
    const detail = await extractDetail(err);
    const base = lookupStatusMessage(status) ?? `エラー (${status})`;
    return detail ? `${base}: ${detail}` : base;
  }

  const mapped = lookupStatusMessage(status);
  if (mapped) return mapped;

  if (err instanceof Error) return err.message;
  return '不明なエラーが発生しました';
}

/**
 * Synchronous fallback for places where awaiting is awkward (e.g. inline
 * EmptyState description). Loses the FastAPI `detail` enrichment.
 */
export function formatErrorMessageSync(err: unknown): string {
  const status = getStatus(err);
  const mapped = lookupStatusMessage(status);
  if (mapped) return mapped;
  if (err instanceof Error) return err.message;
  return '不明なエラーが発生しました';
}
