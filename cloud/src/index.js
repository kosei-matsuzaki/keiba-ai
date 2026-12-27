/**
 * 公開用の画面。手元の PC が送った予想を返し、購入記録を保存する。
 * パスワードを確かめるまでは、アイコンとログイン画面以外を返さない。
 */

import { fromArchive } from './archive.js';
import {
  CLEAR_COOKIE,
  checkPassword,
  configError,
  hasSyncToken,
  roleOf,
  sessionCookie,
} from './auth.js';
import { handleBets } from './bets.js';
import { HttpError, json } from './http.js';
import { loginPage } from './login-page.js';
import { handleSync } from './sync.js';

// ホーム画面に追加するときに、端末が Cookie を付けずに読むファイル
const PUBLIC_FILES = new Set([
  '/favicon.svg', '/logo.svg', '/apple-touch-icon.png', '/icon-maskable.png', '/manifest.webmanifest',
]);

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'; " +
    "base-uri 'none'; form-action 'self'; object-src 'none'",
  // no-referrer にすると、ログインの送信で Origin が null になり弾かれる
  'Referrer-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
};

const html = (body, status) =>
  new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });

const redirect = (location, headers = {}) =>
  new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store', ...headers } });

/** 外部のサイトへ送られないよう、同じサイトの中のパスだけを受け付ける。 */
function safeNext(value, origin) {
  const next = String(value ?? '');
  if (!next.startsWith('/') || !URL.canParse(next, origin)) return '/';
  const url = new URL(next, origin);
  return url.origin === origin && !url.pathname.startsWith('//') ? url.pathname + url.search : '/';
}

async function login(request, env, url) {
  if (request.method !== 'POST') {
    const next = safeNext(url.searchParams.get('next'), url.origin);
    return (await roleOf(request, env)) ? redirect(next) : html(loginPage(next), 200);
  }
  const form = await request.formData();
  const next = safeNext(form.get('next'), url.origin);
  const result = await checkPassword(request, env, String(form.get('password') ?? ''));
  if (result === 'wrong' || result === 'locked') {
    return html(loginPage(next, result), result === 'locked' ? 429 : 401);
  }
  return redirect(next, { 'Set-Cookie': await sessionCookie(env, result) });
}

async function api(request, env, url, role) {
  const path = url.pathname.slice('/api/'.length);
  if (path === 'bets' || path.startsWith('bets/')) {
    if (role !== 'admin') throw new HttpError(403, '購入の記録は管理者だけが扱えます');
    return handleBets(request, env, path.slice('bets/'.length), url.searchParams);
  }
  if (request.method !== 'GET') throw new HttpError(404, 'この操作は公開用の画面では使えません');
  if (path === 'health') {
    const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'synced_at'").first();
    return json({ status: 'ok', version: 'cloud', db_path: '', role, synced_at: row?.value ?? null });
  }
  url.searchParams.sort();
  const key = url.searchParams.size > 0 ? `${path}?${url.searchParams}` : path;
  const row = await env.DB.prepare('SELECT body FROM snapshots WHERE path = ?1').bind(key).first();
  const body = row?.body ?? (await fromArchive(env, key, url.searchParams))?.body;
  if (!body) throw new HttpError(404, 'このデータは公開用の画面に送られていません');
  return json(body);
}

async function asset(request, env, url) {
  const res = await env.ASSETS.fetch(request);
  const headers = new Headers(res.headers);
  // ファイル名にハッシュが付くものだけを端末に保存させる
  const hashed = res.ok && url.pathname.startsWith('/assets/') && !headers.get('Content-Type')?.includes('text/html');
  headers.set('Cache-Control', hashed ? 'private, max-age=31536000, immutable' : 'private, no-cache');
  return new Response(res.body, { status: res.status, headers });
}

async function route(request, env) {
  const url = new URL(request.url);
  const { pathname } = url;
  const problem = configError(env);
  if (problem) return new Response(problem, { status: 503 });

  if (pathname.startsWith('/sync/')) {
    if (!(await hasSyncToken(request, env))) throw new HttpError(401, 'Unauthorized');
    return handleSync(request, env, pathname.slice('/sync/'.length));
  }
  if (PUBLIC_FILES.has(pathname)) return asset(request, env, url);

  // 別のサイトから操作されるのを防ぐ
  if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('Origin') !== url.origin) {
    throw new HttpError(403, 'Forbidden');
  }
  if (pathname === '/login') return login(request, env, url);
  const role = await roleOf(request, env);
  if (!role) {
    if (pathname.startsWith('/api/')) throw new HttpError(401, 'ログインしてください');
    return redirect(`/login?next=${encodeURIComponent(pathname + url.search)}`);
  }
  if (pathname === '/logout' && request.method === 'POST') {
    return redirect('/login', { 'Set-Cookie': CLEAR_COOKIE });
  }
  if (pathname.startsWith('/api/')) return api(request, env, url, role);
  return asset(request, env, url);
}

export default {
  async fetch(request, env) {
    let res;
    try {
      res = await route(request, env);
    } catch (err) {
      if (!(err instanceof HttpError)) console.error(err);
      res = err instanceof HttpError
        ? json({ detail: err.message }, err.status)
        : json({ detail: 'サーバーで問題が起きました' }, 500);
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
    return out;
  },
};
