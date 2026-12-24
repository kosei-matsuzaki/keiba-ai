/**
 * 公開用の画面 (cloud/) としてビルドしたか。
 *
 * 公開用では PC が送った予想と購入記録だけを扱い、取り込み・学習・設定は表示しない。
 */
export const isRemote = import.meta.env.VITE_KEIBA_REMOTE === '1';
