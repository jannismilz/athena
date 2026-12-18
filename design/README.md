# Athena's design system

One look for the app, the website and the README: cool neutrals, a verdigris accent, quiet
borders, the system fonts. Every value lives in [`tokens.json`](tokens.json).

```bash
bun run tokens        # writes tokens.json into the app, the website and the server pages
bun run screenshots   # takes the pictures in screenshots/ again
```

`bun run tokens` writes the drawings (see [Pictures](#pictures)) and writes between the `/* tokens:start */` and `/* tokens:end */` markers in
`src/web/styles.css`, `website/index.html` and the `STYLE` string of `src/server/html.ts`. Never
edit between the markers. A test (`scripts/tokens.test.ts`) fails when a target is out of date or
when a color pair falls below its contrast limit.

## Two layers

- **Raw values** such as `teal-600` or `gray-200` are in `palette` in `tokens.json` and nowhere
  else.
- **Tokens by purpose** such as `--accent` or `--text-2` point at a raw value. CSS uses only
  these.

To change a color, change it in `tokens.json` and run `bun run tokens`.

## Colors

Each token has a light and a dark value. Dark applies under the OS setting and under
`data-theme="dark"`.

| Token | Use it for |
|---|---|
| `--bg` | The page behind cards, the sidebar, the fill of inputs |
| `--surface` | Cards, dialogs, menus, the page column |
| `--surface-2` | Code blocks, inline code, bar tracks |
| `--border` | Dividers and the edge of cards. Faint on purpose |
| `--border-strong` | A divider that must show: `<hr>`, a quote's edge, chart axes |
| `--border-control` | The edge of inputs, selects and secondary buttons. 3:1 on `--surface` |
| `--text` | Text |
| `--text-2` | Secondary text: descriptions, labels of fields |
| `--text-3` | Hints, group headings, timestamps, placeholders. Still 4.5:1 |
| `--accent` | Primary buttons, links, the focus ring, chart marks |
| `--accent-ink` | Accent text on a tint, and the hover of a primary button |
| `--accent-soft` | The tint behind a selected row |
| `--on-accent` | Text on `--accent` |
| `--good` | A good state. Equal to `--accent` |
| `--warning` | A state that needs attention: offline, conflict |
| `--critical` | Errors and destructive actions |
| `--on-critical` | Text on `--critical` |
| `--add`, `--del` | Added and removed lines in a diff |
| `--code-*` | The six colors of highlighted code, on `--surface-2` |
| `--hover` | The tint under a hovered row or button |
| `--overlay` | The dimmed page behind a dialog or the drawer |
| `--paper` | The print view, which is always white |
| `--shadow` | Cards |
| `--shadow-pop` | Anything that floats: menus, dialogs, toolbars |

**Contrast.** All text reaches 4.5:1 on every background it sits on. The edges of controls
reach 3:1. Dividers may stay faint. The test checks this for both themes.

## Type

System fonts only: `--sans` for text, `--mono` for code, paths, numbers in tables and keys.
Weights are 400, 500 and 600.

| Token | App | Website | Use it for |
|---|---|---|---|
| `--text-xs` | 12px | 0.75rem | Group headings, badges, timestamps |
| `--text-sm` | 13px | 0.8125rem | Hints, table cells, the outline |
| `--text-md` | 14px | 0.9375rem | Controls, menus, the tree |
| `--text-base` | 15px | 1.0625rem | Page text |
| `--text-lg` | 17px | 1.25rem | Dialog titles, the website's lede |
| `--text-xl` | 20px | 1.5rem | Section titles |
| `--text-2xl` | 28px | fluid, up to 2.125rem | The page title, the website's section titles |
| `--text-3xl` | | fluid, up to 3.75rem | The website's hero |

The app uses px, since it is a tool with a fixed base. Headings inside a page use em (1.6, 1.3,
1.1 and 1), so they scale with the text around them.

## Space, radius, shadow

- `--space-1` to `--space-8`: 4, 8, 12, 16, 24, 32, 48 and 64px.
- `--radius-sm` 4px for controls and chips, `--radius` 6px for cards, menus and blocks,
  `--radius-lg` 10px for dialogs, `--radius-full` for pills and dots.
- A value that is not on a scale needs a comment that says why.

## Breakpoints

760px, where the sidebar becomes a drawer, and 1180px, where the outline hides. They are literal
in the CSS, because custom properties do not work in media queries.

## Focus

One ring for every control: 2px `--accent` with 2px offset.

## Logo

The owl is the logo everywhere: Athena's owl, drawn as one shape on the accent color.
`public/favicon.svg` is the same drawing, and so are the marks on the website and the login pages.

| File | Use it on |
|---|---|
| `logo.svg` | The mark alone, on light backgrounds |
| `logo-dark.svg` | The mark alone, on dark backgrounds |
| `wordmark.svg` | The mark and "Athena", on light backgrounds |
| `wordmark-dark.svg` | The mark and "Athena", on dark backgrounds |

The word is drawn as outlines (Inter Semi Bold), so it looks the same where the font is missing.

## Pictures

Two drawings use the tokens. Each has a source, `<name>.src.svg`, that names tokens as
`var(--name)`. `bun run tokens` writes `<name>.svg` and `<name>-dark.svg` from it with the values
filled in, because a stylesheet does not reach an image in the README.

| Drawing | Shows | Used in |
|---|---|---|
| `architecture` | How the parts fit together | The README and the website |
| `example` | What you said, and what is now in your wiki | The README |

To add a drawing, add its name to `DRAWINGS` in `scripts/tokens.ts`. Break lines of text by
hand and leave room at the right, since the system font is wider on some machines.

`screenshots/` holds the pictures of the app that the README and the website use. The script
also writes every view at three widths to `screenshots/views/`, which is not committed: look
there before and after a change to the layout.
