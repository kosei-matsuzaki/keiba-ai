/**
 * README とポートフォリオ用の画面写真を撮り直す。**架空のデータ (デモモード) だけで撮る。**
 *
 *   node scripts/screenshots.mjs                      # すべて
 *   node scripts/screenshots.mjs race-detail          # 1 枚のみ
 *
 * 取り込んだデータは JRA-VAN の規約で外部に見せられない (docs/jra-van-migration.md)。そのため
 * このスクリプトは、**デモモードの Vite を自分で起動して**撮影する。デモモード (`pnpm dev:demo`) では、
 * ブラウザーの中の MSW が `src/demo/` の架空のデータを返し、実際の API には接続しない。
 * 時計も 2026-12-27 (日) 13:32 に合わせるため、いつ撮っても同じ画面になる。
 * 撮影の前に、画面にデモモードの印 (`<html data-demo="msw">`) があることを確かめ、無ければ撮らない。
 *
 * 起動済みのデモモードの画面を使うときは、`KEIBA_UI_BASE=http://localhost:5173` のように指定する。
 *
 * playwright は導入していない。**Windows にインストール済みの Chrome / Edge を CDP で
 * 直接操作する**ため、追加のインストールは必要ない (この環境は Norton の TLS 傍受により
 * pypi / npm への接続が不安定。CLAUDE.local.md を参照)。`ws` は vite の依存パッケージを使用する。
 *
 * 撮影前に**ボタンを押せる**ようにしてある。レース詳細は「おすすめの買い方」と購入候補の馬の行を開き、
 * 購入候補と、候補になった理由 (期待値の計算と差の内訳) が写るようにする。
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WebSocket = require('./../node_modules/.pnpm/ws@8.20.0/node_modules/ws');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = resolve(ROOT, '../docs/images');
/** デモモードの Vite を起動する番号。普段の `pnpm dev` (5173) と重ならないようにする。 */
const DEMO_PORT = 5199;
const BASE = process.env.KEIBA_UI_BASE ?? `http://localhost:${DEMO_PORT}`;
const PORT = 9222;
/** 縦に長すぎる画像は README で読まれないため、この高さで切る。 */
const MAX_HEIGHT = 2000;

const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];

/** デモの開催日の重賞 (中山11R)。発走前で、購入候補がある。 */
const MAIN_RACE = '/race/202606050811?date=2026-12-27';

/** 画面の文字列に含まれるか。 */
const has = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
/** 文字列を含むボタン。 */
const button = (text) =>
  `[...document.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(text)}))`;
/** 出馬表で、購入候補の馬 (背景に色の付いた行) の馬名。 */
const PICKED_ROW = `document.querySelector('[aria-label="出馬表"] [role="row"].bg-primary\\\\/10 button[aria-expanded]')`;
const BOARD_READY = `document.querySelectorAll('[aria-label="出馬表"] [role="row"]').length > 10 && ${has('期待値')}`;

/**
 * 撮影対象。`ready` は撮影の前に true になるまで待つ式、`steps` は順に押す要素と、押した後に待つ式。
 * `mobile` はスマートフォンの幅で撮る。
 */
const SHOTS = [
  {
    name: 'race-list',
    path: '/race',
    width: 1440,
    ready: `document.querySelector('[aria-label="次のレース"]') && document.querySelectorAll('ol a[href^="/race/"]').length >= 24 && ${has('収録データ')}`,
  },
  {
    name: 'race-detail',
    path: MAIN_RACE,
    width: 1440,
    ready: BOARD_READY,
    steps: [
      { click: button('おすすめの買い方'), until: `document.querySelector('[aria-expanded="true"]')` },
      // 購入候補の馬の行を開き、期待値の計算と差の内訳、過去のレースを見せる
      { click: PICKED_ROW, until: `${has('期待値の計算')} && ${has('過去のレース')} && !${has('過去走を読み込み中')}` },
    ],
  },
  {
    name: 'race-detail-mobile',
    path: MAIN_RACE,
    width: 390,
    mobile: true,
    // 2 画面分。それより下は出馬表の続きで、新しい情報が無い
    maxHeight: 1688,
    ready: BOARD_READY,
    steps: [{ click: button('おすすめの買い方'), until: `document.querySelector('[aria-expanded="true"]')` }],
  },
  {
    name: 'models',
    path: '/models',
    width: 1440,
    ready: `${has('累計収支')} && document.querySelectorAll('.recharts-area').length > 0`,
  },
  {
    name: 'ledger',
    path: '/ledger',
    width: 1440,
    ready: `${has('購入明細')} && document.querySelectorAll('.recharts-area').length > 0`,
  },
];

// ── CDP ───────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function browserWs() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      return (await r.json()).webSocketDebuggerUrl;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('Chrome の CDP に接続できない');
}

function connect(url) {
  const ws = new WebSocket(url, { maxPayload: 256 * 1024 * 1024 });
  const pending = new Map();
  const listeners = [];
  let id = 0;
  const ready = new Promise((res, rej) => {
    ws.on('open', res);
    ws.on('error', rej);
  });
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.method) listeners.forEach((f) => f(msg));
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      id += 1;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { ready, send, on: (f) => listeners.push(f), close: () => ws.close() };
}

/** 全画面に共通の条件: skeleton が一つも残っておらず、書体を読み込み終えていること。 */
const SETTLED = `document.querySelectorAll('.animate-skeleton-shimmer').length === 0 && document.fonts.status === 'loaded'`;

/** 式が true になるまで待つ。timeout まで false なら false を返す。 */
async function waitFor(send, sid, expr, timeout = 40000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const r = await send('Runtime.evaluate', { expression: `!!(${expr})`, returnByValue: true }, sid);
    if (r.result?.value) return true;
    await sleep(300);
  }
  return false;
}

// ── デモモードの Vite ──────────────────────────────────────────────────────

/** デモモードの Vite を起動し、応答するまで待つ。止める関数を返す。 */
async function startDemo() {
  const vite = spawn(process.execPath, [resolve(ROOT, 'node_modules/vite/bin/vite.js'), '--mode', 'demo', '--port', String(DEMO_PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  vite.stdout.on('data', (d) => (log += d));
  vite.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 120; i += 1) {
    if (vite.exitCode !== null) throw new Error(`デモモードの Vite が起動しない:\n${log}`);
    try {
      if ((await fetch(BASE)).ok) return () => vite.kill();
    } catch {
      /* 起動を待つ */
    }
    await sleep(500);
  }
  vite.kill();
  throw new Error(`デモモードの Vite が応答しない:\n${log}`);
}

async function main() {
  const only = process.argv[2];
  const targets = only ? SHOTS.filter((s) => s.name === only) : SHOTS;
  if (targets.length === 0) throw new Error(`未定義の撮影対象: ${only}`);

  const exe = BROWSERS.find((p) => existsSync(p));
  if (!exe) throw new Error('Chrome も Edge も見つからない');
  mkdirSync(OUT, { recursive: true });

  const stopDemo = process.env.KEIBA_UI_BASE ? () => {} : await startDemo();
  // 毎回、空のプロファイルで起動する。前回のテーマの設定や Service Worker が残らないようにする
  const profile = mkdtempSync(join(tmpdir(), 'keiba-shoot-'));
  const chrome = spawn(exe, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    // 撮影に要らない取得 (辞書や拡張機能の更新) を止める。終了後に一時フォルダへ書き込まれて消せなくなる
    '--disable-component-update',
    '--disable-background-networking',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ]);
  chrome.on('error', (e) => console.error(e));

  try {
    const { ready, send, on, close } = connect(await browserWs());
    await ready;
    // 画面の例外とエラーの出力を表示する。空の画面が撮れたときの原因を探すため
    on(({ method, params }) => {
      if (method === 'Runtime.exceptionThrown') console.warn('  ! 例外:', params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text);
      if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        console.warn('  ! console.error:', params.args.map((a) => a.value ?? a.description).join(' '));
      }
    });

    for (const shot of targets) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId: sid } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sid);
      await send('Runtime.enable', {}, sid);
      const metrics = (height) =>
        send('Emulation.setDeviceMetricsOverride', {
          width: shot.width,
          height,
          deviceScaleFactor: shot.mobile ? 3 : 1,
          mobile: Boolean(shot.mobile),
        }, sid);
      await metrics(shot.mobile ? 844 : 900);

      await send('Page.navigate', { url: BASE + shot.path }, sid);
      // 起動直後の Vite は、最初の読み込みで変換に時間がかかるため長めに待つ
      if (!(await waitFor(send, sid, `document.documentElement.dataset.demo === 'msw'`, 120000))) {
        throw new Error(`${shot.name}: デモモードの画面ではないため撮らない (${BASE})`);
      }
      const cond = shot.ready ? `(${shot.ready}) && (${SETTLED})` : SETTLED;
      if (!(await waitFor(send, sid, cond))) {
        console.warn(`  ! ${shot.name}: 準備の条件が満たされないまま撮影する`);
      }
      for (const step of shot.steps ?? []) {
        await send('Runtime.evaluate', { expression: `(${step.click})?.click()` }, sid);
        if (!(await waitFor(send, sid, `(${step.until}) && (${SETTLED})`, 20000))) {
          console.warn(`  ! ${shot.name}: 押した後の条件が満たされない`);
        }
      }

      // 内容が揃ってから実際の高さを計測し、**リサイズしたあとで描画の完了を待つ**。
      // 逆順にすると recharts の ResponsiveContainer が再計測している途中を撮影してしまい、
      // グラフが軸ごと消えた画像になる。
      //
      // **スクロールするのは `<main>`。** App が `h-screen overflow-hidden` のため、
      // `documentElement.scrollHeight` は常に viewport の高さになる。Topbar の高さは別に足す。
      const h = await send('Runtime.evaluate', {
        expression:
          'Math.ceil((document.querySelector("main")?.scrollHeight ?? 0)' +
          ' + (document.querySelector("header")?.offsetHeight ?? 0))',
        returnByValue: true,
      }, sid);
      const height = Math.min(Math.max(h.result?.value ?? 900, 600), shot.maxHeight ?? MAX_HEIGHT);
      await metrics(height);
      // recharts のアニメーション (既定 1.5s) と再計測が終わるまで待つ。
      await sleep(shot.settle ?? 2500);

      const { data } = await send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        optimizeForSpeed: false,
      }, sid);
      const file = resolve(OUT, `${shot.name}.png`);
      const png = Buffer.from(data, 'base64');
      writeFileSync(file, png);
      const scale = shot.mobile ? 3 : 1;
      console.log(`  ${shot.name}.png  ${shot.width * scale}x${height * scale}  ${(png.length / 1024) | 0} KB`);
      await send('Target.closeTarget', { targetId });
    }
    // 子のプロセスまで終わらせる。kill だけでは残り、一時フォルダを消せない
    await send('Browser.close').catch(() => {});
    close();
  } finally {
    // Browser.close の後、Chrome が終わるのを待ってから一時フォルダを消す
    await new Promise((done) => {
      if (chrome.exitCode !== null) return done();
      chrome.once('exit', done);
      setTimeout(done, 10000);
    });
    chrome.kill();
    stopDemo();
    await sleep(2000);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 });
    } catch {
      /* Chrome がファイルを離すのが遅いときは、一時フォルダに残しておく */
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
