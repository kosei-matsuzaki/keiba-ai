/** 手元の PC (backend/src/jobs/publish.py) との同期。 */

import { HttpError, json } from './http.js';

/**
 * この画面で追加・削除され、手元の DB へまだ渡していない記録。
 * viewer は閲覧用パスワードの有無。ある間、PC は JRA-VAN のデータを送らない。
 */
async function changes(env) {
  const { results } = await env.DB.prepare(
    `SELECT CAST(id AS TEXT) AS uid, rev, deleted, created_at, race_id, bet_type, combo, stake, source, notes
     FROM bets WHERE dirty = 1 LIMIT 5000`
  ).all();
  return json({
    viewer: Boolean(env.VIEW_PASSWORD),
    items: results.map((r) => ({ ...r, deleted: Boolean(r.deleted) })),
  });
}

/**
 * 購入記録を受け取る。送受信の間にこの画面で変わった記録 (dirty が残る行) は上書きせず、
 * 次の同期で渡す。
 */
async function bets(env, text) {
  const applied = "SELECT value FROM json_each(?1, '$.applied')";
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM bets WHERE dirty = 1 AND deleted = 1 AND id || ':' || rev IN (${applied})`
    ).bind(text),
    env.DB.prepare(
      `UPDATE bets SET dirty = 0 WHERE dirty = 1 AND id || ':' || rev IN (${applied})`
    ).bind(text),
    env.DB.prepare(
      "DELETE FROM bets WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?1, '$.removed'))"
    ).bind(text),
    env.DB.prepare(
      `INSERT INTO bets (id, created_at, race_id, race_class, race, bet_type, combo, stake, source, notes,
                         settled_at, payout, profit)
       SELECT CAST(value ->> 'uid' AS INTEGER), value ->> 'created_at', value ->> 'race_id',
              value ->> 'race_class', value ->> 'race', value ->> 'bet_type', value ->> 'combo', value ->> 'stake',
              value ->> 'source', value ->> 'notes', value ->> 'settled_at', value ->> 'payout',
              value ->> 'profit'
       FROM json_each(?1, '$.bets') WHERE true
       ON CONFLICT (id) DO UPDATE SET
         created_at = excluded.created_at, race_id = excluded.race_id, race_class = excluded.race_class,
         race = excluded.race,
         bet_type = excluded.bet_type, combo = excluded.combo, stake = excluded.stake,
         source = excluded.source, notes = excluded.notes, settled_at = excluded.settled_at,
         payout = excluded.payout, profit = excluded.profit
       WHERE bets.dirty = 0`
    ).bind(text),
  ]);
  return json({ ok: true });
}

async function snapshots(env, text) {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO snapshots (path, body)
       SELECT value ->> 'path', value ->> 'body' FROM json_each(?1, '$.items') WHERE true
       ON CONFLICT (path) DO UPDATE SET body = excluded.body`
    ).bind(text),
    env.DB.prepare(
      "DELETE FROM snapshots WHERE path IN (SELECT value FROM json_each(?1, '$.removed'))"
    ).bind(text),
    env.DB.prepare(
      `INSERT INTO meta (key, value) VALUES ('synced_at', ?1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`
    ).bind(new Date().toISOString()),
  ]);
  return json({ ok: true });
}

/**
 * 送られなかった列 (予想だけを送り直したときの body など) は、前の値を残す。
 * 16 進の文字列はバイナリに直して保存する。base64 の文字列は unhex が NULL を返すので、そのまま入る。
 */
async function archive(env, text) {
  await env.DB.prepare(
    `INSERT INTO archive (key, body, edge)
     SELECT value ->> 'key', coalesce(unhex(value ->> 'body'), value ->> 'body'),
            coalesce(unhex(value ->> 'edge'), value ->> 'edge')
     FROM json_each(?1, '$.items') WHERE true
     ON CONFLICT (key) DO UPDATE SET
       body = coalesce(excluded.body, archive.body), edge = coalesce(excluded.edge, archive.edge)`
  ).bind(text).run();
  return json({ ok: true });
}

export async function handleSync(request, env, path) {
  const route = `${request.method} ${path}`;
  if (route === 'GET changes') return changes(env);
  if (route === 'POST bets') return bets(env, await request.text());
  if (route === 'POST snapshots') return snapshots(env, await request.text());
  if (route === 'POST archive') return archive(env, await request.text());
  throw new HttpError(404, 'Not found');
}
