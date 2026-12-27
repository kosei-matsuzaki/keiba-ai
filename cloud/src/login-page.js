const MESSAGES = {
  wrong: 'パスワードが違います。',
  locked: '続けて間違えたため、15分ほどログインできません。',
};

const escape = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 色は frontend/src/globals.css の値に合わせている。 */
export function loginPage(next, state) {
  const message = MESSAGES[state];
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ログイン | KEIBA AI</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg?v=4">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=4">
<style>
  :root { color-scheme: light dark; --bg: #f4f6f4; --field: #fff; --text: #15231e; --line: #a5b4ac; --accent: #1a7553; --on: #fff; --bad: #c13425; }
  @media (prefers-color-scheme: dark) { :root { --bg: #141f1b; --field: #1d2a25; --text: #e8ede9; --line: #566b61; --accent: #5dcaa0; --on: #06180f; --bad: #ef8b7e; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--text); font: 16px/1.6 'Hiragino Sans', 'Yu Gothic UI', system-ui, sans-serif; }
  header { background: #154234; color: #fff; padding: 16px 24px; font-weight: 700; }
  main { max-width: 384px; margin: 0 auto; padding: 48px 24px; }
  h1 { margin: 0 0 24px; font-size: 24px; }
  label { display: block; margin-bottom: 6px; font-size: 14px; }
  input, button { width: 100%; height: 48px; border-radius: 4px; font: inherit; }
  input { padding: 0 12px; border: 1px solid var(--line); background: var(--field); color: var(--text); }
  button { margin-top: 16px; border: 0; background: var(--accent); color: var(--on); font-weight: 700; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  p { margin: 0 0 16px; color: var(--bad); }
</style>
</head>
<body>
<header>KEIBA AI</header>
<main>
<h1>ログイン</h1>
${message ? `<p role="alert">${message}</p>` : ''}
<form method="post" action="/login">
<input type="hidden" name="next" value="${escape(next)}">
<input type="text" name="username" value="keiba-ai" autocomplete="username" hidden>
<label for="password">パスワード</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button>ログイン</button>
</form>
</main>
</body>
</html>`;
}
