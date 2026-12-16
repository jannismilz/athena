/**
 * The few pages the server renders itself: login and OAuth approval. They
 * work without JavaScript and use the same colors as the app.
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
:root { color-scheme: light dark; --bg: #f3f4f1; --surface: #fbfbfa; --border: #d9dcd6;
  --text: #141715; --text-2: #565d58; --accent: #146b5c; --critical: #b3261e; }
@media (prefers-color-scheme: dark) { :root { --bg: #101210; --surface: #181b19;
  --border: #262a27; --text: #e9ece8; --text-2: #a3ada6; --accent: #45a894; --critical: #f2b8b5; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg);
  color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
main { width: min(380px, calc(100vw - 32px)); background: var(--surface); border: 1px solid var(--border);
  border-radius: 6px; padding: 28px; }
h1 { margin: 0 0 6px; font-size: 20px; }
p { margin: 0 0 16px; color: var(--text-2); }
input { width: 100%; padding: 9px 10px; border: 1px solid var(--border); border-radius: 4px;
  background: var(--bg); color: var(--text); font: inherit; margin-bottom: 12px; }
button { padding: 9px 14px; border: 0; border-radius: 4px; background: var(--accent); color: #fff;
  font: inherit; font-weight: 600; cursor: pointer; }
button.secondary { background: transparent; color: var(--text-2); border: 1px solid var(--border); }
.row { display: flex; gap: 8px; justify-content: flex-end; }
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
