/**
 * The few pages the server renders itself: login and OAuth approval. They
 * work without JavaScript and use the same colors as the app, in both color
 * schemes: every color below is a variable that the dark scheme redefines.
 */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const STYLE = `
/* tokens:start */
/* Written by "bun run tokens" from design/tokens.json. Change it there. */
:root {
  color-scheme: light dark;
  --bg: #f3f4f1;
  --surface: #fbfbfa;
  --border: #d9dcd6;
  --border-control: #828a84;
  --text: #141715;
  --text-2: #565d58;
  --accent: #146b5c;
  --accent-ink: #0e5348;
  --on-accent: #fbfbfa;
  --critical: #b3261e;
  --hover: rgb(20 23 21 / 0.05);
  --shadow: 0 1px 2px rgb(20 23 21 / 0.04);
  --text-sm: 13px;
  --text-md: 14px;
  --text-base: 15px;
  --text-xl: 20px;
  --radius-sm: 4px;
  --radius: 6px;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #101210;
    --surface: #181b19;
    --border: #262a27;
    --border-control: #667069;
    --text: #eaece7;
    --text-2: #a3ada6;
    --accent: #45a894;
    --accent-ink: #63c0ad;
    --on-accent: #071009;
    --critical: #ef8a80;
    --hover: rgb(234 236 231 / 0.06);
    --shadow: 0 1px 2px rgb(0 0 0 / 0.4);
  }
}
/* tokens:end */
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg);
  color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
main { width: min(420px, calc(100vw - 32px)); background: var(--surface); border: 1px solid var(--border);
  border-radius: 6px; padding: 28px; }
h1 { margin: 0 0 6px; font-size: 20px; }
p { margin: 0 0 16px; color: var(--text-2); }
input, select { width: 100%; padding: 9px 10px; border: 1px solid var(--border); border-radius: 4px;
  background: var(--bg); color: var(--text); font: inherit; margin-bottom: 12px; }
label { display: block; font-size: 13px; color: var(--text-2); }
label input, label select { margin-top: 4px; font-size: 15px; }
details { margin: 0 0 16px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 4px; }
details[open] { padding-bottom: 0; }
summary { cursor: pointer; color: var(--text-2); }
details[open] summary { margin-bottom: 10px; }
.note { margin-top: -6px; font-size: 13px; }
button { padding: 9px 14px; border: 0; border-radius: 4px; background: var(--accent); color: #fff;
  font: inherit; font-weight: 600; cursor: pointer; }
button.secondary { background: transparent; color: var(--text-2); border: 1px solid var(--border); }
.row { display: flex; gap: 8px; justify-content: flex-end; }
/* The default button comes first in the HTML, since Enter in a field presses the first one. */
.row.reverse { flex-direction: row-reverse; justify-content: flex-start; }
.error { color: var(--critical); }
code { font-size: 13px; word-break: break-all; }
`

export function renderPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Athena</title><style>${STYLE}</style></head>
<body><main>${body}</main></body></html>`
}

export function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // No form-action: the OAuth approval hands off to the AI client's own callback.
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
    },
  })
}
