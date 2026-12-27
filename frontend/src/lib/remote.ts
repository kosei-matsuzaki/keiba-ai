/**
 * 公開用の画面 (cloud/) としてビルドしたか。
 *
 * 公開用では PC が送った予想と購入記録だけを扱い、取り込み・学習・設定は表示しない。
 */
export const isRemote = import.meta.env.VITE_KEIBA_REMOTE === '1';

/** 公開用に送ってある最も古いレースの日付。`jobs/publish_archive.py` の `SINCE` と同じ値にする。 */
export const REMOTE_SINCE = '2015-01-01';
