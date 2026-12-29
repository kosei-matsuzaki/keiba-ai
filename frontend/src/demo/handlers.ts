/**
 * デモの API。画面が呼ぶ `/api/*` を、架空のデータで返す。
 *
 * 一覧に無い `/api/*` は 404 にして、実際の API へは決して流さない (取り込んだデータを画面に出さないため)。
 */
import { http, HttpResponse } from 'msw';

import type { BetRecordBulkIn, BetRecordOut } from '@/types/api';

import { demoBets } from './bets';
import { calendarOf, coverageOf, scheduleOf } from './calendar';
import { demoReport, demoSimulation } from './report';
import { DEMO_DAY, demoRaces, pastRunsOf, todayRaces } from './races';

const api = (path: string) => `*/api/${path}`;
const notFound = () => HttpResponse.json({ detail: 'デモのデータにはありません' }, { status: 404 });

export const handlers = [
  http.get(api('health'), () => HttpResponse.json({ status: 'ok', version: 'demo', db_path: 'demo' })),

  http.get(api('races/upcoming'), () => HttpResponse.json({ races: todayRaces().map((r) => r.summary) })),
  http.get(api('races/by_date'), ({ request }) => {
    const date = new URL(request.url).searchParams.get('date');
    return HttpResponse.json({ races: date === DEMO_DAY ? todayRaces().map((r) => r.summary) : [] });
  }),
  http.get(api('races/calendar'), ({ request }) => {
    const q = new URL(request.url).searchParams;
    return HttpResponse.json(calendarOf(q.get('from') ?? DEMO_DAY, q.get('to') ?? DEMO_DAY));
  }),
  http.get(api('races/schedule'), () => HttpResponse.json(scheduleOf())),
  http.get(api('races/coverage'), () => HttpResponse.json(coverageOf())),
  http.get(api('races/:raceId'), ({ params }) => {
    const race = demoRaces().get(String(params.raceId));
    return race ? HttpResponse.json(race.detail) : notFound();
  }),

  http.get(api('edge/races/:raceId'), ({ params }) => {
    const race = demoRaces().get(String(params.raceId));
    return race ? HttpResponse.json(race.edge) : notFound();
  }),
  http.get(api('edge/days/:date'), ({ params }) =>
    HttpResponse.json({
      date: params.date,
      races: params.date === DEMO_DAY ? todayRaces().map((r) => r.edge) : [],
    })
  ),
  http.get(api('edge/report'), () => HttpResponse.json(demoReport)),
  http.get(api('edge/simulation'), () => HttpResponse.json(demoSimulation())),

  http.get(api('horses/:horseId/history'), ({ params, request }) => {
    const q = new URL(request.url).searchParams;
    const before = q.get('before') ?? DEMO_DAY;
    const runs = pastRunsOf(String(params.horseId), before, Number(q.get('limit') ?? 5));
    return HttpResponse.json({ horse_id: params.horseId, before, runs });
  }),

  // 購入記録。デモでは記録しても保存しない (画面を開き直すと元に戻る)
  http.get(api('bets'), () => {
    const items = demoBets();
    return HttpResponse.json({ total: items.length, items });
  }),
  http.post(api('bets/bulk'), async ({ request }) => {
    const body = (await request.json()) as BetRecordBulkIn;
    const items: BetRecordOut[] = body.points.map((p, i) => ({
      id: 1_000_000 + i,
      created_at: new Date().toISOString(),
      race_id: body.race_id,
      bet_type: p.bet_type,
      combo: p.combo,
      stake: p.stake,
      source: p.source,
      recommendation_id: null,
      settled_at: null,
      payout: null,
      profit: null,
      notes: body.notes ?? null,
      race: null,
    }));
    return HttpResponse.json({ total: items.length, items });
  }),
  http.post(api('bets/bulk_delete'), () => new HttpResponse(null, { status: 204 })),

  http.all(api('*'), notFound),
];
