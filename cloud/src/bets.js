/**
 * 購入記録の API。応答の形と集計の決まりは手元の API (backend/src/api/routers/bets.py、
 * backend/src/services/bet_analytics.py) に合わせる。集計はできるだけ SQL で行う
 * (無料枠は 1 回の処理に使える CPU 時間が短い)。
 */

import { fromArchive } from './archive.js';
import { HttpError, json } from './http.js';

const LIST_LIMIT = 1000;
const MAX_POINTS = 1000;
const MAX_STAKE = 1_000_000;

/** 券種ごとの、買い目に含まれる頭数と区切り文字。 */
const BET_TYPES = {
  単勝: [1],
  複勝: [1],
  枠連: [2, '-'],
  馬連: [2, '-'],
  ワイド: [2, '-'],
  馬単: [2, '→'],
  三連複: [3, '-'],
  三連単: [3, '→'],
};

const check = (ok, message) => {
  if (!ok) throw new HttpError(422, message);
};

function checkPoint(betType, combo, stake) {
  const [size, separator = '-'] = BET_TYPES[betType];
  check(typeof combo === 'string' && combo.length <= 12, '買い目が正しくありません');
  const numbers = combo.split(separator);
  check(
    numbers.length === size &&
      numbers.every((n) => /^([1-9]|1[0-8])$/.test(n)) &&
      (betType === '枠連' || new Set(numbers).size === size),
    `${betType}の買い目が正しくありません: ${combo}`
  );
  check(Number.isInteger(stake) && stake >= 1 && stake <= MAX_STAKE, '金額が正しくありません');
}

function newId() {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  // 52 ビットの整数。backend/src/services/cloud_sync.py の new_uid と同じ範囲
  return (high & 0xfffff) * 2 ** 32 + low + 1;
}

/** 期間 (確定日)・券種・購入元での絞り込み。 */
function filters(params, { includePending = false } = {}) {
  const where = ['deleted = 0'];
  const values = [];
  const add = (condition, value) => {
    values.push(value);
    where.push(condition.replace('?', `?${values.length}`));
  };
  const when = includePending ? 'coalesce(settled_at, created_at)' : 'settled_at';
  if (params.get('from')) add(`${when} >= ?`, params.get('from'));
  if (params.get('to')) add(`${when} <= ?`, `${params.get('to')}T23:59:59`);
  if (params.get('bet_type')) add('bet_type = ?', params.get('bet_type'));
  if (params.get('source')) add('source = ?', params.get('source'));
  if (params.get('race_ids') != null) {
    add('race_id IN (SELECT value FROM json_each(?))', JSON.stringify(params.get('race_ids').split(',')));
  }
  return { where: where.join(' AND '), values };
}

const OUT = `json_object('id', id, 'created_at', created_at, 'race_id', race_id, 'bet_type', bet_type,
  'combo', combo, 'stake', stake, 'source', source, 'recommendation_id', NULL, 'settled_at', settled_at,
  'payout', payout, 'profit', profit, 'notes', notes, 'conditions', NULL)`;

async function list(env, params) {
  const { where, values } = filters(params, { includePending: true });
  const row = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM bets WHERE ${where}) AS total,
            (SELECT json_group_array(json(item)) FROM (
               SELECT ${OUT} AS item FROM bets WHERE ${where}
               ORDER BY created_at DESC, id LIMIT ${LIST_LIMIT})) AS items`
  )
    .bind(...values)
    .first();
  return json(`{"total":${row.total},"items":${row.items}}`);
}

const TOTALS = `count(*) AS bets, coalesce(sum(stake), 0) AS invested,
  coalesce(sum(payout), 0) AS payout, coalesce(sum(profit), 0) AS profit,
  count(settled_at) AS settled, count(CASE WHEN settled_at IS NOT NULL AND payout > 0 THEN 1 END) AS hits`;

const ratio = (a, b) => (b > 0 ? a / b : 0);

async function summary(env, params) {
  const { where, values } = filters(params);
  const t = await env.DB.prepare(`SELECT ${TOTALS} FROM bets WHERE ${where}`).bind(...values).first();
  return json({
    total_bets: t.bets,
    settled_bets: t.settled,
    pending_bets: t.bets - t.settled,
    total_invested: t.invested,
    total_payout: t.payout,
    total_profit: t.profit,
    payback_rate: ratio(t.payout, t.invested),
    hit_rate: ratio(t.hits, t.settled),
    range_from: params.get('from'),
    range_to: params.get('to'),
  });
}

const GROUPS = {
  bet_type: 'bet_type',
  source: 'source',
  month: 'substr(coalesce(settled_at, created_at), 1, 7)',
  race_class: "coalesce(race_class, '不明')",
};

async function breakdown(env, params) {
  const groupBy = params.get('group_by') ?? 'bet_type';
  check(Object.hasOwn(GROUPS, groupBy), 'group_by が正しくありません');
  const { where, values } = filters(params);
  const { results } = await env.DB.prepare(
    `SELECT ${GROUPS[groupBy]} AS group_key, ${TOTALS} FROM bets WHERE ${where} GROUP BY 1 ORDER BY 1`
  )
    .bind(...values)
    .all();
  return json({
    group_by: groupBy,
    rows: results.map(({ settled, hits, ...r }) => ({
      ...r,
      payback_rate: ratio(r.payout, r.invested),
      hit_rate: ratio(hits, settled),
    })),
  });
}

const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

function bucketKey(ms, bucket) {
  const day = isoDay(ms);
  if (bucket === 'day') return day;
  if (bucket === 'month') return day.slice(0, 7);
  // ISO 週。その週の木曜日が属する年の、何番目の週か
  const thursday = ms + (3 - ((new Date(ms).getUTCDay() + 6) % 7)) * DAY;
  const year = new Date(thursday).getUTCFullYear();
  const week = Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

async function timeseries(env, params) {
  const bucket = params.get('bucket') ?? 'day';
  check(['day', 'week', 'month'].includes(bucket), 'bucket が正しくありません');
  const { where, values } = filters(params);
  const { results } = await env.DB.prepare(
    `SELECT substr(settled_at, 1, 10) AS day, ${TOTALS} FROM bets
     WHERE ${where} AND settled_at IS NOT NULL GROUP BY 1 ORDER BY 1`
  )
    .bind(...values)
    .all();
  const start = Date.parse(params.get('from') ?? results[0]?.day);
  const end = Date.parse(params.get('to') ?? results.at(-1)?.day);
  const points = new Map();
  if (start <= end) {
    check(end - start <= 20 * 366 * DAY, '期間が長すぎます');
    for (let t = start; t <= end; t += DAY) {
      const key = bucketKey(t, bucket);
      if (!points.has(key)) points.set(key, { date: key, invested: 0, payout: 0, profit: 0, bets: 0 });
    }
  }
  for (const r of results) {
    const p = points.get(bucketKey(Date.parse(r.day), bucket));
    for (const k of ['invested', 'payout', 'profit', 'bets']) p[k] += r[k];
  }
  let total = 0;
  return json({
    bucket,
    points: [...points.values()].map((p) => ({ ...p, cumulative_profit: (total += p.profit) })),
  });
}

async function create(env, body, points) {
  check(Object.hasOwn(BET_TYPES, body.bet_type ?? ''), '券種が正しくありません');
  check(['recommendation', 'manual'].includes(body.source), 'source が正しくありません');
  check(body.notes == null || (typeof body.notes === 'string' && body.notes.length <= 500), 'メモが長すぎます');
  check(Array.isArray(points) && points.length >= 1 && points.length <= MAX_POINTS, '点数が正しくありません');
  for (const p of points) checkPoint(body.bet_type, p?.combo, p?.stake);

  let race = await env.DB.prepare(
    "SELECT json_extract(body, '$.race_class') AS race_class FROM snapshots WHERE path = ?1"
  )
    .bind(`races/${body.race_id}`)
    .first();
  race ??= await (await fromArchive(env, `races/${body.race_id}`))?.json();
  if (!race) throw new HttpError(404, 'このレースはまだ送られていません');

  const common = {
    created_at: new Date().toISOString(),
    race_id: body.race_id,
    race_class: race.race_class,
    bet_type: body.bet_type,
    source: body.source,
    notes: body.notes ?? null,
  };
  const rows = points.map((p) => ({ id: newId(), ...common, combo: p.combo, stake: p.stake }));
  await env.DB.prepare(
    `INSERT INTO bets (id, created_at, race_id, race_class, bet_type, combo, stake, source, notes, dirty, rev)
     SELECT value ->> 'id', value ->> 'created_at', value ->> 'race_id', value ->> 'race_class',
            value ->> 'bet_type', value ->> 'combo', value ->> 'stake', value ->> 'source',
            value ->> 'notes', 1, 1
     FROM json_each(?1)`
  )
    .bind(JSON.stringify(rows))
    .run();
  return rows.map(({ race_class: _, ...r }) => ({
    ...r,
    recommendation_id: null,
    settled_at: null,
    payout: null,
    profit: null,
    conditions: null,
  }));
}

/** 手元の DB から消し終えるまで行を残す。先に消すと、次の同期で元に戻る。 */
async function remove(env, ids) {
  check(
    Array.isArray(ids) && ids.length >= 1 && ids.length <= 2000 && ids.every(Number.isSafeInteger),
    'id が正しくありません'
  );
  const { meta } = await env.DB.prepare(
    `UPDATE bets SET deleted = 1, dirty = 1, rev = rev + 1
     WHERE deleted = 0 AND id IN (SELECT value FROM json_each(?1))`
  )
    .bind(JSON.stringify(ids))
    .run();
  return meta.changes;
}

/** `/api/bets` 以下を処理する。`path` は `bets` より後ろの部分。 */
export async function handleBets(request, env, path, params) {
  const route = `${request.method} ${path}`;
  const body = request.method === 'POST' ? await request.json().catch(() => null) : null;
  if (request.method === 'POST') check(body && typeof body === 'object', '入力が正しくありません');

  if (route === 'GET ') return list(env, params);
  if (route === 'GET summary') return summary(env, params);
  if (route === 'GET timeseries') return timeseries(env, params);
  if (route === 'GET breakdown') return breakdown(env, params);
  if (route === 'POST ') return json((await create(env, body, [body]))[0], 201);
  if (route === 'POST bulk') {
    const items = await create(env, body, body.combos);
    return json({ total: items.length, items }, 201);
  }
  if (route === 'POST bulk_delete') return json({ deleted: await remove(env, body.ids) });
  if (/^DELETE \d+$/.test(route)) {
    if ((await remove(env, [Number(path)])) === 0) throw new HttpError(404, 'この記録は見つかりません');
    return new Response(null, { status: 204 });
  }
  throw new HttpError(404, 'この操作は公開用の画面では使えません');
}
