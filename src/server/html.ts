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
  --shadow-pop: 0 8px 28px rgb(20 23 21 / 0.14), 0 1px 3px rgb(20 23 21 / 0.08);
  --text-sm: 13px;
  --text-md: 14px;
  --text-base: 15px;
  --text-lg: 17px;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --radius: 6px;
  --radius-lg: 10px;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace;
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
    --shadow-pop: 0 10px 30px rgb(0 0 0 / 0.5), 0 1px 3px rgb(0 0 0 / 0.4);
  }
}
/* tokens:end */
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: var(--space-4);
  background: var(--bg); color: var(--text); font: var(--text-base)/1.55 var(--sans);
  -webkit-font-smoothing: antialiased; }
/* The same card as a dialog in the app. */
main { width: min(420px, 100%); background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius-lg); box-shadow: var(--shadow-pop); padding: var(--space-5); }
.mark { display: block; width: 32px; height: 32px; margin-bottom: var(--space-4); }
.mark rect { fill: var(--accent); }
.mark path { fill: var(--on-accent); }
h1 { margin: 0 0 var(--space-1); font-size: var(--text-lg); font-weight: 600; line-height: 1.3; }
p { margin: 0 0 var(--space-4); color: var(--text-2); }
input, select { width: 100%; padding: 7px 10px; border: 1px solid var(--border-control);
  border-radius: var(--radius); background: var(--bg); color: var(--text); font: inherit;
  font-size: var(--text-md); margin-bottom: var(--space-4); }
label { display: block; font-size: var(--text-sm); color: var(--text-2); }
label input, label select { margin-top: var(--space-1); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
details { margin: 0 0 var(--space-4); padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border); border-radius: var(--radius); }
details[open] { padding-bottom: 0; }
summary { cursor: pointer; color: var(--text-2); font-size: var(--text-md); }
details[open] summary { margin-bottom: var(--space-3); }
.note { margin-top: calc(-1 * var(--space-2)); font-size: var(--text-sm); }
button { padding: 6px 12px; border: 1px solid var(--accent); border-radius: var(--radius);
  background: var(--accent); color: var(--on-accent); font: inherit; font-size: var(--text-md);
  font-weight: 500; line-height: 1.3; cursor: pointer; }
button:hover { background: var(--accent-ink); border-color: var(--accent-ink); }
button.secondary { background: var(--surface); color: var(--text); border-color: var(--border-control); }
button.secondary:hover { background: var(--hover); border-color: var(--text-2); }
.row { display: flex; gap: var(--space-2); justify-content: flex-end; margin-top: var(--space-5); }
/* The default button comes first in the HTML, since Enter in a field presses the first one. */
.row.reverse { flex-direction: row-reverse; justify-content: flex-start; }
.error { color: var(--critical); }
code { font-family: var(--mono); font-size: var(--text-sm); word-break: break-all; }
`

/** The logo, the owl of public/favicon.svg, colored by the tokens. */
const MARK =
  '<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="6"/>' +
  '<path fill-rule="evenodd" d="M7.5 8l4 2.4c3-.8 6-.8 9 0l4-2.4v9.5a8.5 8.5 0 0 1-17 0ZM8.4 15.4a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0-7.6 0ZM16.0 15.4a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0-7.6 0ZM11.0 15.4a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0ZM17.8 15.4a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0ZM14.6 19.6h2.8L16 22.4Z"/></svg>'

export function renderPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Athena</title><style>${STYLE}</style></head>
<body><main>${MARK}${body}</main></body></html>`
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
