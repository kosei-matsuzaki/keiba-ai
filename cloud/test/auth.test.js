import assert from 'node:assert/strict';
import { test } from 'node:test';

import { roleOf, sessionCookie } from '../src/auth.js';
import { makeSite, ORIGIN, PASSWORD, VIEW_PASSWORD } from './helpers.js';

test('ログインするまで、画面もデータも返さない', async () => {
  const site = makeSite();
  for (const path of ['/', '/today', '/assets/index.js', '/index.html']) {
    const res = await site.call(path);
    assert.equal(res.status, 303, path);
    assert.match(res.headers.get('Location'), /^\/login\?next=/);
  }
  for (const path of ['/api/health', '/api/bets', '/api/races/by_date?date=2026-12-26']) {
    assert.equal((await site.call(path)).status, 401, path);
  }
  assert.equal((await site.call('/api/bets', { method: 'POST', body: {} })).status, 401);
  for (const path of ['/sync/changes', '/sync/bets']) assert.equal((await site.call(path)).status, 401, path);
});

test('正しいパスワードで開け、Cookie は JavaScript から読めない', async () => {
  const site = makeSite();
  const res = await site.login();
  assert.equal(res.headers.get('Location'), '/today');
  assert.match(res.headers.get('Set-Cookie'), /HttpOnly; Secure; SameSite=Lax/);
  assert.equal((await site.call('/today')).status, 200);
  assert.equal((await site.call('/api/health')).status, 200);
});

test('ログインしていても、同期の口はトークンが無ければ使えない', async () => {
  const site = makeSite();
  await site.login();
  assert.equal((await site.call('/sync/changes')).status, 401);
  assert.equal((await site.sync('changes')).status, 200);
});

test('5 回続けて間違えると、正しいパスワードでも入れない', async () => {
  const site = makeSite();
  for (let i = 0; i < 5; i++) assert.equal((await site.login('wrong')).status, 401);
  assert.equal((await site.login()).status, 429);
  // 別の接続元には影響しない
  assert.equal((await site.login(PASSWORD, { 'CF-Connecting-IP': '203.0.113.9' })).status, 303);
});

test('接続元を変えながら試されても、全体の上限で止まる', async () => {
  const site = makeSite();
  for (let i = 0; i < 50; i++) await site.login('wrong', { 'CF-Connecting-IP': `198.51.100.${i}` });
  assert.equal((await site.login(PASSWORD, { 'CF-Connecting-IP': '203.0.113.9' })).status, 429);
});

test('IPv6 は /64 でまとめる', async () => {
  const site = makeSite();
  for (let i = 0; i < 5; i++) await site.login('wrong', { 'CF-Connecting-IP': `2001:db8:1:2::${i}` });
  assert.equal((await site.login(PASSWORD, { 'CF-Connecting-IP': '2001:db8:1:2:a:b:c:d' })).status, 429);
});

test('期限切れ・改ざん・パスワード変更後の Cookie は使えない', async () => {
  const site = makeSite();
  const req = (cookie) => new Request(ORIGIN, { headers: { Cookie: cookie } });
  const cookie = (await sessionCookie(site.env, 'admin', 0)).split(';')[0];
  assert.equal(await roleOf(req(cookie), site.env, 1000), 'admin');
  assert.equal(await roleOf(req(cookie), site.env, 31 * 86_400_000), null);
  assert.equal(await roleOf(req(cookie.replace(/\.\d/, '.9')), site.env, 1000), null);
  assert.equal(await roleOf(req(cookie), { ...site.env, ADMIN_PASSWORD: 'another password' }, 1000), null);
});

test('別のサイトからの操作を拒む', async () => {
  const site = makeSite();
  await site.login();
  const res = await site.call('/api/bets/bulk_delete', {
    method: 'POST',
    body: { ids: [1] },
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(res.status, 403);
});

test('ログイン後に外部のサイトへは移動しない', async () => {
  const site = makeSite();
  await site.login();
  for (const next of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/a/..//evil.example']) {
    const res = await site.call(`/login?next=${encodeURIComponent(next)}`);
    assert.equal(res.headers.get('Location'), '/', next);
  }
});

test('秘密の値が無い、または短いときは何も返さない', async () => {
  for (const o of [
    { ADMIN_PASSWORD: undefined },
    { ADMIN_PASSWORD: 'short' },
    { VIEW_PASSWORD: 'short' },
    { VIEW_PASSWORD: PASSWORD },
    { SYNC_TOKEN: '' },
  ]) {
    const site = makeSite(o);
    assert.equal((await site.call('/')).status, 503);
    assert.equal((await site.call('/api/health')).status, 503);
  }
});

test('ログイン画面に入力値をそのまま埋め込まない', async () => {
  const site = makeSite();
  const text = await (await site.call('/login?next=' + encodeURIComponent('/"><script>x</script>'))).text();
  assert.ok(!text.includes('<script>'));
});

test('閲覧用のパスワードでは予想だけが見え、購入の記録と収支には触れない', async () => {
  const site = makeSite();
  assert.equal((await site.login(VIEW_PASSWORD)).status, 303);
  assert.equal((await site.call('/buy')).status, 200);
  assert.equal((await (await site.call('/api/health')).json()).role, 'viewer');
  for (const path of ['bets', 'bets/summary', 'bets/timeseries', 'bets/breakdown']) {
    assert.equal((await site.call(`/api/${path}`)).status, 403, path);
  }
  for (const [method, path] of [['POST', 'bets'], ['POST', 'bets/bulk'], ['POST', 'bets/bulk_delete'], ['DELETE', 'bets/1']]) {
    assert.equal((await site.call(`/api/${path}`, { method, body: method === 'POST' ? {} : undefined })).status, 403, path);
  }
});

test('閲覧用の Cookie を管理者用に書き換えても使えない', async () => {
  const { env } = makeSite();
  const cookie = (await sessionCookie(env, 'viewer', 0)).split(';')[0];
  const role = (c, e = env) => roleOf(new Request(ORIGIN, { headers: { Cookie: c } }), e, 1000);
  assert.equal(await role(cookie), 'viewer');
  assert.equal(await role(cookie.replace('viewer', 'admin')), null);
  // 閲覧用のパスワードを変えると、教えた人だけがログインし直しになる
  const changed = { ...env, VIEW_PASSWORD: 'new password' };
  assert.equal(await role(cookie, changed), null);
  assert.equal(await role((await sessionCookie(env, 'admin', 0)).split(';')[0], changed), 'admin');
});

test('閲覧用のパスワードを設定しなければ、管理者しか入れない', async () => {
  const site = makeSite({ VIEW_PASSWORD: undefined });
  assert.equal((await site.login('')).status, 401);
  assert.equal((await site.login(PASSWORD)).status, 303);
});
