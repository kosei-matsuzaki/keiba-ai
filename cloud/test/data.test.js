import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { makeSite } from './helpers.js';

const RACE = '202606050801';

async function ready() {
  const site = makeSite();
  await site.sync('snapshots', {
    items: [
      { path: `races/${RACE}`, body: JSON.stringify({ race_id: RACE, race_class: 'G1', name: '有馬記念' }) },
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
  combo: '3', stake: 100, source: 'manual', notes: null, settled_at: null, payout: null, profit: null, ...o,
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

  assert.equal((await site.call('/api/bets', { method: 'POST', body: bet({ race_id: old }) })).status, 201);
  assert.equal((await get(site, 'bets/breakdown?group_by=race_class')).rows[0].group_key, 'G2');
});

test('購入を記録すると、手元の PC に渡り、払戻が付いて戻る', async () => {
  const site = await ready();
  const made = await (await site.call('/api/bets', { method: 'POST', body: bet() })).json();
  assert.equal(made.combo, '5');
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
  const mixed = { ...bet({ bet_type: '馬単' }), combos: [{ combo: '1→2', stake: 100 }, { combo: '1→1', stake: 100 }] };
  assert.equal((await site.call('/api/bets/bulk', { method: 'POST', body: mixed })).status, 422);
  assert.equal((await get(site, 'bets')).total, 0);
  mixed.combos.pop();
  assert.equal((await site.call('/api/bets/bulk', { method: 'POST', body: mixed })).status, 201);
});

test('集計', async () => {
  const site = await ready();
  await site.sync('bets', {
    applied: [], removed: [],
    bets: [
      synced({ uid: '1', settled_at: '2026-01-01T09:00:00+00:00', payout: 300, profit: 200 }),
      synced({ uid: '2', settled_at: '2026-01-05T09:00:00+00:00', payout: 0, profit: -100, race_class: null }),
      synced({ uid: '3', bet_type: '複勝' }),
    ],
  });
  const s = await get(site, 'bets/summary');
  assert.deepEqual(
    [s.total_bets, s.settled_bets, s.pending_bets, s.total_invested, s.total_payout, s.payback_rate, s.hit_rate],
    [3, 2, 1, 300, 300, 1, 0.5]
  );
  assert.equal((await get(site, 'bets/summary?from=2026-01-02&to=2026-01-05')).total_bets, 1);
  const days = (await get(site, 'bets/timeseries')).points;
  assert.deepEqual(days.map((p) => p.cumulative_profit), [200, 200, 200, 200, 100]);
  assert.deepEqual((await get(site, 'bets/timeseries?bucket=week')).points.map((p) => p.date), ['2026-W01', '2026-W02']);
  assert.deepEqual((await get(site, 'bets/timeseries?bucket=day&from=2030-01-01')).points, []);
  const rows = (await get(site, 'bets/breakdown?group_by=race_class')).rows;
  assert.deepEqual(rows.map((r) => [r.group_key, r.bets]), [['G1', 2], ['不明', 1]]);
  assert.equal((await site.call('/api/bets/breakdown?group_by=constructor')).status, 422);
});
