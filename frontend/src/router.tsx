import { createBrowserRouter, Navigate, redirect } from 'react-router-dom';
import { App } from './App';
import { Races } from './routes/Races';
import { RaceDetail } from './routes/RaceDetail';
import { Models } from './routes/Models';
import { ModelDetail } from './routes/ModelDetail';
import { Settings } from './routes/Settings';
import { StyleGuide } from './routes/StyleGuide';
import { Ledger } from './routes/Ledger';
import { Buy } from './routes/Buy';
import { isRemote } from './lib/remote';

/**
 * 旧 `/races*` を `/race*` へリダイレクトする。
 *
 * `?date=` がないと**選択していた日が失われる**ため、search を引き継ぐ
 * (`<Navigate>` に遷移先だけを渡すとクエリが失われる)。loader で実装しているのは、
 * 描画前にリダイレクトし、画面が一瞬表示されるのを防ぐため。
 */
export function racesToRaceLoader({
  request,
  params,
}: {
  request: Request;
  params: { race_id?: string };
}) {
  const { search } = new URL(request.url);
  return redirect(params.race_id ? `/race/${params.race_id}${search}` : `/race${search}`);
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: <App />,
    children: [
      // 最初に表示するのはレース画面。このアプリを開く目的は「その日のレースを見る」ことで、
      // モデルの成績を見るのは再学習したときだけなので、`/models` に分けている。
      // `/` に画面を割り当てず `/race` へ送るのは、**1 つの画面に URL を 2 つ持たせないため**。
      // 公開用の画面は買うときに開くことが多いので、買う画面から始める。
      { index: true, element: <Navigate to={isRemote ? '/buy' : '/race'} replace /> },
      { path: 'buy', element: <Buy /> },
      { path: 'race', element: <Races /> },
      { path: 'race/:race_id', element: <RaceDetail /> },
      // 既存ブックマーク互換: 旧 /races* /upcoming /past /ingest は /race へ
      { path: 'races', loader: racesToRaceLoader },
      { path: 'races/:race_id', loader: racesToRaceLoader },
      { path: 'upcoming', element: <Navigate to="/race" replace /> },
      { path: 'past', element: <Navigate to="/race" replace /> },
      { path: 'ingest', element: <Navigate to="/race" replace /> },
      // モデルの成績・一覧・学習・役割の割り当てをまとめた 1 画面
      { path: 'models', element: <Models /> },
      { path: 'ledger', element: <Ledger /> },
      // デザインルールを実物で確認する画面。毎日使う画面ではないため
      // Topbar には表示せず、docs/ui-style.md から案内する。
      { path: 'style', element: <StyleGuide /> },
      ...(isRemote
        ? [{ path: '*', element: <Navigate to="/buy" replace /> }]
        : [
            { path: 'models/:model_id', element: <ModelDetail /> },
            // Settings: 全レース共通の予想パラメータ + スクレイパー動作設定
            { path: 'settings', element: <Settings /> },
          ]),
    ],
  },
]);
