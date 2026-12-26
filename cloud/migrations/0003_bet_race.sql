-- 購入記録に添えるレースの情報 (開催日、競馬場、レース名、コースなど) の JSON。
-- 画面が日付やレースごとにまとめ、条件ごとに集計するのに使う。
ALTER TABLE bets ADD COLUMN race TEXT;
