/**
 * 購入記録の API。応答の形は手元の API (backend/src/api/routers/bets.py) に合わせる。集計は画面で行う。
 */

import { fromArchive } from './archive.js';
import { HttpError, json } from './http.js';

/** 1 行にまとめる件数。D1 の 1 つの値の上限 (2MB) に収める。 */
const LIST_CHUNK = 2000;
const MAX_POINTS = 1000;
const MAX_STAKE = 1_000_000;
/** backend/src/services/bet_race.py の項目と同じ。 */
const RACE_FIELDS = [
  'date', 'course', 'name', 'race_class', 'surface', 'distance', 'track_condition', 'n_runners', 'post_time',
];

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

/** 期間 (確定日。未確定なら記録した日)・券種・購入元・レースでの絞り込み。 */
function filters(params) {
  const where = ['deleted = 0'];
  const values = [];
  const add = (condition, value) => {
    values.push(value);
    where.push(condition.replace('?', `?${values.length}`));
  };
  const when = 'coalesce(settled_at, created_at)';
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
  'payout', payout, 'profit', profit, 'notes', notes, 'conditions', NULL, 'race', json(race))`;

async function list(env, params) {
  const { where, values } = filters(params);
  const { results } = await env.DB.prepare(
    `SELECT count(*) AS n, json_group_array(json(item)) AS items FROM (
       SELECT ${OUT} AS item, (row_number() OVER (ORDER BY created_at DESC, id) - 1) / ${LIST_CHUNK} AS chunk
       FROM bets WHERE ${where})
     GROUP BY chunk ORDER BY chunk`
  )
    .bind(...values)
    .all();
  const total = results.reduce((sum, r) => sum + r.n, 0);
  return json(`{"total":${total},"items":[${results.map((r) => r.items.slice(1, -1)).join(',')}]}`);
}

async function create(env, body, points, replaced = []) {
  check(body.notes == null || (typeof body.notes === 'string' && body.notes.length <= 500), 'メモが長すぎます');
  check(Array.isArray(points) && points.length >= 1 && points.length <= MAX_POINTS, '点数が正しくありません');
  for (const p of points) {
    check(Object.hasOwn(BET_TYPES, p?.bet_type ?? ''), '券種が正しくありません');
    check(['recommendation', 'manual'].includes(p.source), 'source が正しくありません');
    checkPoint(p.bet_type, p.combo, p.stake);
  }

  const snapshot = await env.DB.prepare('SELECT body FROM snapshots WHERE path = ?1')
    .bind(`races/${body.race_id}`)
    .first();
  const found = snapshot
    ? JSON.parse(snapshot.body)
    : await (await fromArchive(env, `races/${body.race_id}`))?.json();
  if (!found) throw new HttpError(404, 'このレースはまだ送られていません');
  const race = Object.fromEntries(RACE_FIELDS.map((k) => [k, found[k] ?? null]));

  const common = {
    created_at: new Date().toISOString(),
    race_id: body.race_id,
    notes: body.notes ?? null,
    race,
  };
  const rows = points.map(({ bet_type, combo, stake, source }) => ({
    id: newId(), ...common, bet_type, combo, stake, source,
  }));
  const insert = env.DB.prepare(
    `INSERT INTO bets (id, created_at, race_id, race_class, race, bet_type, combo, stake, source, notes, dirty, rev)
     SELECT value ->> 'id', value ->> 'created_at', value ->> 'race_id', value ->> '$.race.race_class',
            value ->> 'race', value ->> 'bet_type', value ->> 'combo', value ->> 'stake', value ->> 'source',
            value ->> 'notes', 1, 1
     FROM json_each(?1)`
  ).bind(JSON.stringify(rows));
  // まとめて実行した文は、1 つでも失敗すると、すべて取り消される
  await env.DB.batch(replaced.length > 0 ? [removal(env, replaced, body.race_id), insert] : [insert]);
  return rows.map((r) => ({
    ...r,
    recommendation_id: null,
    settled_at: null,
    payout: null,
    profit: null,
    conditions: null,
  }));
}

const checkIds = (ids) =>
  check(Array.isArray(ids) && ids.length <= 2000 && ids.every(Number.isSafeInteger), 'id が正しくありません');

/** 手元の DB から消し終えるまで行を残す。先に消すと、次の同期で元に戻る。 */
const removal = (env, ids, raceId = null) =>
  env.DB.prepare(
    `UPDATE bets SET deleted = 1, dirty = 1, rev = rev + 1
     WHERE deleted = 0 AND id IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR race_id = ?2)`
  ).bind(JSON.stringify(ids), raceId);

async function remove(env, ids) {
  checkIds(ids);
  check(ids.length >= 1, 'id が正しくありません');
  return (await removal(env, ids).run()).meta.changes;
}

/** `/api/bets` 以下を処理する。`path` は `bets` より後ろの部分。 */
export async function handleBets(request, env, path, params) {
  const route = `${request.method} ${path}`;
  const body = request.method === 'POST' ? await request.json().catch(() => null) : null;
  if (request.method === 'POST') check(body && typeof body === 'object', '入力が正しくありません');

  if (route === 'GET ') return list(env, params);
  if (route === 'POST ') return json((await create(env, body, [body]))[0], 201);
  if (route === 'POST bulk') {
    const replaced = body.replace_ids ?? [];
    checkIds(replaced);
    const items = await create(env, body, body.points, replaced);
    return json({ total: items.length, items }, 201);
  }
  if (route === 'POST bulk_delete') return json({ deleted: await remove(env, body.ids) });
  if (/^DELETE \d+$/.test(route)) {
    if ((await remove(env, [Number(path)])) === 0) throw new HttpError(404, 'この記録は見つかりません');
    return new Response(null, { status: 204 });
  }
  throw new HttpError(404, 'この操作は公開用の画面では使えません');
}
