import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.js';

/** D1 の代わりに、メモリ上の SQLite を使う。 */
class Statement {
  constructor(db, sql, values = []) {
    Object.assign(this, { db, sql, values });
  }
  bind(...values) {
    return new Statement(this.db, this.sql, values);
  }
  run_() {
    const st = this.db.prepare(this.sql);
    // D1 と同じく番号付きの引数 (?1) を使う
    const args = Object.fromEntries(this.values.map((v, i) => [`?${i + 1}`, v]));
    const results = st.columns().length ? st.all(args) : (st.run(args), []);
    return { results, meta: { changes: this.db.prepare('SELECT changes() AS n').get().n } };
  }
  async all() {
    return this.run_();
  }
  async run() {
    return this.run_();
  }
  async first() {
    return this.run_().results[0] ?? null;
  }
}

export const ORIGIN = 'https://keiba.example';
export const PASSWORD = 'correct horse battery';
export const VIEW_PASSWORD = 'for friends';
const TOKEN = 't'.repeat(40);

export function makeSite(overrides = {}) {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const env = {
    ADMIN_PASSWORD: PASSWORD,
    VIEW_PASSWORD,
    SYNC_TOKEN: TOKEN,
    DB: {
      prepare: (sql) => new Statement(db, sql),
      async batch(statements) {
        db.exec('BEGIN');
        try {
          const out = statements.map((s) => s.run_());
          db.exec('COMMIT');
          return out;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      },
    },
    ASSETS: { fetch: async () => new Response('<html>app</html>', { headers: { 'Content-Type': 'text/html' } }) },
    ...overrides,
  };
  let cookie = '';
  const call = (path, { method = 'GET', body, headers = {} } = {}) =>
    worker.fetch(
      new Request(ORIGIN + path, {
        method,
        body: body === undefined || body instanceof URLSearchParams ? body : JSON.stringify(body),
        headers: { ...(method === 'GET' ? {} : { Origin: ORIGIN }), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      }),
      env
    );
  return {
    db,
    env,
    call,
    async login(password = PASSWORD, headers = {}) {
      const res = await call('/login', {
        method: 'POST',
        body: new URLSearchParams({ password, next: '/today' }),
        headers,
      });
      const set = res.headers.get('Set-Cookie');
      if (set) cookie = set.split(';')[0];
      return res;
    },
    setCookie: (value) => (cookie = value),
    sync: (path, body) =>
      call(`/sync/${path}`, {
        method: body ? 'POST' : 'GET',
        body,
        headers: { Authorization: `Bearer ${TOKEN}` },
      }),
  };
}
