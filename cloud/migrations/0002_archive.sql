-- 過去のレースの API の応答。送り直さないので、gzip で圧縮した JSON を base64 で保存する。
-- key は API のパス。対になる edge/ の応答は、書き込む行数を減らすため同じ行の edge に入れる。
-- 馬の過去走は horses/<ID の最後の 1 桁を除いた値> に、数頭分をまとめる。
CREATE TABLE archive (
  key TEXT PRIMARY KEY,
  body TEXT,
  edge TEXT
) WITHOUT ROWID;
