import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { makeSite } from './helpers.js';

const RACE = '202606050801';

async function ready() {
  const site = makeSite();
  await site.sync('snapshots', {
    items: [
      { path: `races/${RACE}`, body: JSON.stringify({ race_id: RACE, date: '2026-12-26', race_class: 'G1', name: '有馬記念', entries: [] }) },
      { path: 'races/calendar?from=2026-12-01&to=2026-12-31', body: '{"days":[]}' },
    ],
    removed: [],
  });
  await site.login();
  return site;
}
const bet = (o = {}) => ({ race_id: RACE, bet_type: '複勝', combo: '5', stake: 100, source: 'recommendation', ...o });
const synced = (o) => ({
  uid: '10', race_class: 'G1', created_at: '2026-12-26T01:00:00+00:00', race_id: RACE, bet_type: '単勝',
  combo: '3', stake: 100, source: 'manual', notes: null, settled_at: null, payout: null, profit: null,
  race: { date: '2026-12-26', name: '有馬記念' }, ...o,
});
const get = async (site, path) => (await site.call(`/api/${path}`)).json();

test('送られた応答を、クエリの順番によらず返す', async () => {
  const site = await ready();
  assert.deepEqual(await get(site, 'races/calendar?to=2026-12-31&from=2026-12-01'), { days: [] });
  assert.equal((await get(site, `races/${RACE}`)).name, '有馬記念');
  assert.ok((await get(site, 'health')).synced_at);
  assert.equal((await site.call('/api/races/unknown')).status, 404);
  await site.sync('snapshots', { items: [], removed: [`races/${RACE}`] });
  assert.equal((await site.call(`/api/races/${RACE}`)).status, 404);
});

test('過去のレースと、レースより前の過去走を返す', async () => {
  const site = await ready();
  const pack = (v) => gzipSync(JSON.stringify(v)).toString('base64');
  const old = '202105030811';
  const runs = ['2021-06-01', '2021-05-01', '2021-04-01', '2021-03-01'].map((date) => ({ date }));
  await site.sync('archive', {
    items: [
      { key: `races/${old}`, body: pack({ race_id: old, race_class: 'G2' }), edge: pack({ runners: [1] }) },
      { key: 'races/by_date?date=2021-05-30', body: pack({ races: [old] }), edge: pack({ date: '2021-05-30' }) },
      { key: 'horses/201810000', body: pack({ 2018100001: runs }) },
    ],
  });
  assert.equal((await get(site, `races/${old}`)).race_class, 'G2');
  assert.deepEqual(await get(site, `edge/races/${old}`), { runners: [1] });
  assert.deepEqual((await get(site, 'races/by_date?date=2021-05-30')).races, [old]);
  assert.deepEqual(await get(site, 'edge/days/2021-05-30'), { date: '2021-05-30' });
  const history = (id) => get(site, `horses/${id}/history?limit=2&before=2021-06-01`);
  assert.deepEqual((await history('2018100001')).runs, runs.slice(1, 3));
  assert.deepEqual((await history('2018100002')).runs, []);
  assert.equal((await site.call('/api/horses/1999100001/history')).status, 404);
  assert.equal((await site.call('/api/races/by_date?date=2021-05-31')).status, 404);

  // 予想だけを送り直しても、出馬表は残る
  await site.sync('archive', { items: [{ key: `races/${old}`, edge: pack({ runners: [2] }) }] });
  assert.equal((await get(site, `races/${old}`)).race_class, 'G2');
  assert.deepEqual(await get(site, `edge/races/${old}`), { runners: [2] });

  // 16 進で送った行はバイナリで保存し、以前の base64 の行と同じように返す
  const binary = (v) => gzipSync(JSON.stringify(v)).toString('hex');
  await site.sync('archive', {
    items: [
      { key: `races/${old}`, body: binary({ race_id: old, race_class: 'G2' }), edge: binary({ runners: [3] }) },
      { key: 'horses/201810000', body: binary({ 2018100001: runs.slice(1) }) },
    ],
  });
  const kept = site.db.prepare('SELECT typeof(body) AS body, typeof(edge) AS edge FROM archive WHERE key = ?').get(`races/${old}`);
  assert.deepEqual({ ...kept }, { body: 'blob', edge: 'blob' });
  assert.equal((await get(site, `races/${old}`)).race_class, 'G2');
  assert.deepEqual(await get(site, `edge/races/${old}`), { runners: [3] });
  assert.equal((await history('2018100001')).runs.length, 2);

  // 大きいシミュレーションのデータも、同じ表に圧縮して入れる
  await site.sync('archive', { items: [{ key: 'edge/simulation', body: pack({ rows: [1] }) }] });
  assert.deepEqual(await get(site, 'edge/simulation'), { rows: [1] });

  assert.equal((await site.call('/api/bets', { method: 'POST', body: bet({ race_id: old }) })).status, 201);
  assert.equal((await get(site, 'bets')).items[0].race.race_class, 'G2');
});

test('購入を記録すると、手元の PC に渡り、払戻が付いて戻る', async () => {
  const site = await ready();
  const made = await (await site.call('/api/bets', { method: 'POST', body: bet() })).json();
  assert.equal(made.combo, '5');
  assert.deepEqual([made.race.date, made.race.course, made.race.entries], ['2026-12-26', null, undefined]);
  assert.ok(Number.isSafeInteger(made.id));

  const { items } = await (await site.sync('changes')).json();
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].uid, items[0].rev, items[0].deleted], [String(made.id), 1, false]);

  await site.sync('bets', {
    applied: [`${made.id}:1`],
    removed: [],
    bets: [synced({ uid: String(made.id), bet_type: '複勝', combo: '5', settled_at: '2026-12-27T00:00:00+00:00', payout: 240, profit: 140 })],
  });
  assert.equal((await (await site.sync('changes')).json()).items.length, 0);
  const list = await get(site, `bets?race_ids=${RACE}`);
  assert.equal(list.total, 1);
  assert.equal(list.items[0].payout, 240);
  assert.equal(list.items[0].race.name, '有馬記念');
  assert.equal((await get(site, 'bets?race_ids=1,2')).total, 0);
});

test('閲覧用パスワードの有無を PC に伝える', async () => {
  const viewer = async (site) => (await (await site.sync('changes')).json()).viewer;
  assert.equal(await viewer(makeSite()), true);
  assert.equal(await viewer(makeSite({ VIEW_PASSWORD: undefined })), false);
});

test('同期の途中で消した記録は、復活しない', async () => {
  const site = await ready();
  await site.sync('bets', { applied: [], removed: [], bets: [synced()] });
  // PC が古い内容を送る前に、こちらで消す
  assert.equal((await site.call('/api/bets/10', { method: 'DELETE' })).status, 204);
  assert.equal((await site.call('/api/bets/10', { method: 'DELETE' })).status, 404);
  await site.sync('bets', { applied: [], removed: [], bets: [synced({ payout: 0 })] });
  assert.equal((await get(site, 'bets')).total, 0);

  const { items } = await (await site.sync('changes')).json();
  assert.deepEqual([items[0].uid, items[0].deleted], ['10', true]);
  await site.sync('bets', { applied: [`10:${items[0].rev}`], removed: ['10'], bets: [] });
  assert.equal(site.db.prepare('SELECT count(*) AS n FROM bets').get().n, 0);
});

test('同期に取り込まれた後で消した記録も、削除が PC に渡る', async () => {
  const site = await ready();
  const { id } = await (await site.call('/api/bets', { method: 'POST', body: bet() })).json();
  await site.sync('changes');
  await site.call('/api/bets/bulk_delete', { method: 'POST', body: { ids: [id] } });
  await site.sync('bets', { applied: [`${id}:1`], removed: [], bets: [synced({ uid: String(id) })] });
  const { items } = await (await site.sync('changes')).json();
  assert.deepEqual([items.length, items[0].deleted, items[0].rev], [1, true, 2]);
});

test('おかしな入力を記録しない', async () => {
  const site = await ready();
  const bad = [
    bet({ stake: 0 }), bet({ stake: 1.5 }), bet({ stake: '100' }), bet({ stake: 1e9 }),
    bet({ combo: '19' }), bet({ combo: '0' }), bet({ combo: '1-2' }), bet({ combo: 5 }),
    bet({ bet_type: '馬連', combo: '1-1' }), bet({ bet_type: '馬連', combo: '1→2' }),
    bet({ bet_type: 'constructor' }), bet({ source: 'x' }), bet({ notes: 'a'.repeat(501) }), null, 'text',
  ];
  for (const body of bad) {
    assert.equal((await site.call('/api/bets', { method: 'POST', body })).status, 422, JSON.stringify(body));
  }
  assert.equal((await site.call('/api/bets', { method: 'POST', body: bet({ race_id: 'x' }) })).status, 404);
  // 1 点でも誤りがあれば、全部を記録しない
  const point = (bet_type, combo) => ({ bet_type, combo, stake: 100, source: 'manual' });
  const mixed = { race_id: RACE, points: [point('単勝', '3'), point('複勝', '3'), point('馬単', '1→1')] };
  assert.equal((await site.call('/api/bets/bulk', { method: 'POST', body: mixed })).status, 422);
  assert.equal((await get(site, 'bets')).total, 0);
  mixed.points.pop();
  const res = await site.call('/api/bets/bulk', { method: 'POST', body: mixed });
  assert.equal(res.status, 201);
  assert.deepEqual((await res.json()).items.map((b) => b.bet_type), ['単勝', '複勝']);
});

test('編集では、同じレースの記録だけを置き換え、削除も PC に渡す', async () => {
  const site = await ready();
  const point = (combo, stake = 100) => ({ bet_type: '単勝', combo, stake, source: 'manual' });
  const save = (body) => site.call('/api/bets/bulk', { method: 'POST', body: { race_id: RACE, ...body } });
  const { items } = await (await save({ points: [point('1'), point('2')] })).json();
  assert.equal((await save({ points: [point('19')], replace_ids: [items[0].id] })).status, 422);
  assert.equal((await save({ points: [point('3')], replace_ids: ['x'] })).status, 422);
  assert.equal((await get(site, 'bets')).total, 2);
  assert.equal((await save({ points: [point('3', 500)], replace_ids: [items[0].id] })).status, 201);
  const left = (await get(site, 'bets')).items.map((b) => [b.combo, b.stake]).sort();
  assert.deepEqual(left, [['2', 100], ['3', 500]]);
  const changes = (await (await site.sync('changes')).json()).items;
  assert.equal(changes.find((c) => c.uid === String(items[0].id)).deleted, true);
});

test('件数が多くても、すべての記録を新しい順に返す', async () => {
  const site = await ready();
  const bets = Array.from({ length: 4500 }, (_, i) =>
    synced({ uid: String(i + 1), created_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), race: null })
  );
  await site.sync('bets', { applied: [], removed: [], bets });
  const list = await get(site, 'bets');
  assert.equal(list.total, 4500);
  assert.deepEqual([list.items[0].id, list.items[4499].id, list.items[0].race], [4500, 1, null]);
});
