/**
 * パスワードによる認証。ログイン状態は署名した Cookie に持たせ、DB には保存しない。
 *
 * パスワードは 2 つある。管理者用 (ADMIN_PASSWORD) では購入記録と収支も扱える。
 * ほかの人に教える閲覧用 (VIEW_PASSWORD) では予想だけが見える。閲覧用は省略できる。
 */

const COOKIE = '__Host-keiba';
const SESSION_DAYS = 30;
const MIN_ADMIN = 12;
const MIN_VIEW = 8;
const MIN_TOKEN = 32;

const LOCK_SECONDS = 15 * 60;
const MAX_FAILURES = 5;
// 接続元を変えながら試された場合の上限
const MAX_FAILURES_ALL = 50;

const encoder = new TextEncoder();
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));

/** 一致した文字数が処理時間に表れないように、ハッシュ同士を最後まで比べる。 */
export async function sameText(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/** 秘密の値が未設定または短いまま公開されることを防ぐ。 */
export function configError(env) {
  if ((env.ADMIN_PASSWORD ?? '').length < MIN_ADMIN) {
    return `ADMIN_PASSWORD を ${MIN_ADMIN} 文字以上で設定してください`;
  }
  if (env.VIEW_PASSWORD && env.VIEW_PASSWORD.length < MIN_VIEW) {
    return `VIEW_PASSWORD を ${MIN_VIEW} 文字以上で設定してください`;
  }
  if (env.VIEW_PASSWORD === env.ADMIN_PASSWORD) {
    return 'VIEW_PASSWORD と ADMIN_PASSWORD には別の値を設定してください';
  }
  if ((env.SYNC_TOKEN ?? '').length < MIN_TOKEN) {
    return `SYNC_TOKEN を ${MIN_TOKEN} 文字以上で設定してください`;
  }
  return null;
}

export async function hasSyncToken(request, env) {
  const [scheme, token] = (request.headers.get('Authorization') ?? '').split(' ');
  return scheme === 'Bearer' && sameText(token ?? '', env.SYNC_TOKEN);
}

const passwordOf = (env, role) => (role === 'admin' ? env.ADMIN_PASSWORD : env.VIEW_PASSWORD);

/** パスワードを変えると、そのパスワードで発行した Cookie はすべて無効になる。 */
async function sign(env, role, expires) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(`session\n${env.SYNC_TOKEN}\n${passwordOf(env, role)}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(`${role}.${expires}`)));
}

/** ログイン中の役割。`'admin' | 'viewer' | null` を返す。 */
export async function roleOf(request, env, now = Date.now()) {
  const cookie = (request.headers.get('Cookie') ?? '')
    .split('; ')
    .find((c) => c.startsWith(`${COOKIE}=`));
  const [role, expires, signature] = (cookie?.slice(COOKIE.length + 1) ?? '').split('.');
  if (!signature || !(Number(expires) > now)) return null;
  if (!['admin', 'viewer'].includes(role) || !passwordOf(env, role)) return null;
  return (await sameText(signature, await sign(env, role, expires))) ? role : null;
}

export async function sessionCookie(env, role, now = Date.now()) {
  const expires = now + SESSION_DAYS * 86_400_000;
  const value = `${role}.${expires}.${await sign(env, role, expires)}`;
  return `${COOKIE}=${value}; Path=/; Max-Age=${SESSION_DAYS * 86_400}; HttpOnly; Secure; SameSite=Lax`;
}

export const CLEAR_COOKIE = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/** IPv6 は 1 回線に /64 が割り当てられるため、その単位でまとめる。 */
function clientOf(request) {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!ip.includes(':')) return ip;
  const [head] = ip.split('::');
  return head.split(':').slice(0, 4).join(':');
}

/**
 * パスワードを確かめる。`'admin' | 'viewer' | 'wrong' | 'locked'` を返す。
 *
 * 照合する前に回数を足す。後に足すと、同時に送られた分が上限を超えて照合される。
 */
export async function checkPassword(request, env, password, now = Date.now()) {
  const seconds = Math.floor(now / 1000);
  const client = clientOf(request);
  const bump = env.DB.prepare(
    `INSERT INTO login_failures (client, count, expires_at) VALUES (?1, 1, ?2)
     ON CONFLICT (client) DO UPDATE SET count = count + 1 RETURNING count`
  );
  const [, mine, all] = await env.DB.batch([
    env.DB.prepare('DELETE FROM login_failures WHERE expires_at <= ?1').bind(seconds),
    bump.bind(client, seconds + LOCK_SECONDS),
    bump.bind('*', seconds + LOCK_SECONDS),
  ]);
  if (mine.results[0].count > MAX_FAILURES || all.results[0].count > MAX_FAILURES_ALL) return 'locked';
  const [admin, viewer] = await Promise.all([
    sameText(password, env.ADMIN_PASSWORD),
    sameText(password, env.VIEW_PASSWORD ?? ''),
  ]);
  if (!admin && !(viewer && env.VIEW_PASSWORD)) return 'wrong';
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_failures WHERE client = ?1').bind(client),
    env.DB.prepare("UPDATE login_failures SET count = max(count - 1, 0) WHERE client = '*'"),
  ]);
  return admin ? 'admin' : 'viewer';
}
