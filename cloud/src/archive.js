/** 過去のレース (archive テーブル)。書き込むのは backend/src/jobs/publish_archive.py。 */

/** `packed` は gzip のバイナリ (D1 は数値の配列で返す)。大きい値と以前の行は base64 の文字列。 */
const bytesOf = (packed) => {
  if (typeof packed !== 'string') return new Uint8Array(packed);
  // 1 文字ずつ直すより速い。使えない環境 (古い Node) では下の処理で直す
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(packed);
  const text = atob(packed);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
};

const inflate = (packed) => {
  const bytes = bytesOf(packed);
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')));
};

const read = async (env, key, column = 'body') => {
  const row = await env.DB.prepare(`SELECT ${column} AS packed FROM archive WHERE key = ?1`).bind(key).first();
  return row?.packed ? inflate(row.packed) : null;
};

/**
 * `path` は並べ替えたクエリを含む API のパス。無ければ null。
 * 本文は文字列にせず、そのまま流す (無料枠で使える CPU 時間は 1 回 10ms)。
 */
export async function fromArchive(env, path, params) {
  const horse = /^horses\/(\w+)\w\/history\b/.exec(path);
  if (horse) {
    const res = await read(env, `horses/${horse[1]}`);
    if (!res) return null;
    const horseId = path.split('/')[1];
    const before = params.get('before');
    const limit = Math.min(Math.max(Number(params.get('limit')) || 6, 1), 30);
    const runs = ((await res.json())[horseId] ?? []).filter((r) => !before || r.date < before);
    return Response.json({ horse_id: horseId, before, runs: runs.slice(0, limit) });
  }
  const race = /^edge\/(races\/\d+)$/.exec(path);
  const day = /^edge\/days\/([\d-]+)$/.exec(path);
  if (race) return read(env, race[1], 'edge');
  if (day) return read(env, `races/by_date?date=${day[1]}`, 'edge');
  return read(env, path);
}
