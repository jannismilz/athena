# 10. One design system for the app, the website and the README

## Goal

Athena looks like one product in three places. The app, the website and the README share one set of
colors, type, spacing and one logo, kept in one file. Then the layout and the colors get the
improvements listed below.

The current look stays. Cool neutrals, a verdigris accent, quiet borders. This plan tidies and
sharpens it. It does not start over.

## What is there today

The same palette is written down seven times under two sets of names:

| Place | Tokens | Notes |
|---|---|---|
| `src/web/styles.css` | `--bg`, `--surface`, `--text`, `--accent` and 23 more | Three blocks: light, dark by OS setting, dark by choice |
| `website/index.html` | `--paper`, `--raised`, `--ink`, `--rule` and 8 more | The same hex values, other names, three blocks again |
| `src/server/html.ts` | 7 of the app's tokens | Login and OAuth approval pages. Light and dark by OS setting only |

Measured against WCAG contrast, with 4.5 needed for text and 3 for the edge of a control:

| Pair | Ratio | Verdict |
|---|---|---|
| `--text-3` on `--surface`, light | 3.33 | Too low. Used for hints, group headings, empty states |
| `--text-3` on `--bg`, light | 3.12 | Too low |
| `--text-3` on `--surface`, dark | 3.89 | Too low |
| `--warning` on `--surface`, light | 4.29 | Too low |
| White on `--accent`, dark, the button in `html.ts` | 2.88 | Too low. The app avoids this, the server pages do not |
| `--border` on `--surface` | 1.34 light, 1.19 dark | Fine for dividers. Too faint as the only edge of an input |
| `--border-strong` on `--surface` | 1.66 light, 1.54 dark | Too faint for input edges |

Other findings:

- **Type.** The app uses about 20 different font sizes, among them 13.5px, 1.18em and 0.86em. The
  website has a scale of six steps. The app has none.
- **Radius.** `--radius` is 6px, but 4px appears 16 times, 5px five times, and 2, 3, 8 and 10px too.
- **Colors outside the tokens.** `#fff` five times, `#1a0705`, `#0a0c0a`, `#141715` and four shadows.
- **Breakpoints.** 760, 860 and 1180px in the app.
- **Fonts.** The app uses the system sans. The website uses a serif for text and mono for headings.
- **Logo.** The app has the "A" mark in `public/favicon.svg`. The website's icon is an owl emoji.
- **README.** No logo, no screenshot. The architecture is ASCII art.
- **Dark error color.** `--critical` in dark is `#f2b8b5`, a pale pink that reads as decoration.

## Decisions

- **One source.** `design/tokens.json` holds every value. A script writes it into the three places
  between marker comments. Nothing imports it at run time, because the website is one file without a
  build, and the server pages inline their CSS under a strict Content Security Policy.
- **The app's names win.** `--bg`, `--surface`, `--text`, `--border`, `--accent`. The website drops
  `--paper`, `--ink` and `--rule`.
- **Two layers.** Raw values such as `teal-600` live only in `tokens.json`. CSS uses names by purpose,
  such as `--accent` or `--text-2`. Components never use a raw value.
- **Fonts.** System fonts only, as today. No web font, so there is nothing to load or license. The
  app keeps sans. The website moves to the same sans for text and keeps mono for code, paths and small
  labels. The serif goes, since two voices for one product is the biggest visible difference today.
- **Contrast.** All text reaches 4.5:1 on every background it sits on. Edges of inputs and buttons
  reach 3:1. Dividers may stay faint. A test checks this from `tokens.json`.
- **The accent stays verdigris.** `#146b5c` in light and `#45a894` in dark pass at 6.17 and 6.02.
- **No UI library and no CSS framework.** The rule from the plan overview holds.
- **The website is redesigned with the `impeccable` skill**, with two words as the brief. Simple and
  modern. The skill is not installed in the session that wrote this plan, so install it first.
- **Order.** Tokens first, without any visible change. Then the app, then the website, then the
  README. Each is its own commit, so a visual change can be reverted alone.

## The system

### Colors

Keep the tokens the app has. Change or add these:

| Token | Change |
|---|---|
| `--text-3` | Darker in light, lighter in dark, until it reaches 4.5:1 on `--bg` and `--surface`. Start from `#6b736d` in light and `#8b968e` in dark and measure |
| `--warning` | Darker in light until 4.5:1 on `--surface`. Start from `#946000` |
| `--critical` | Dark mode gets a red that reads as an error, 4.5:1 on `--surface`. Start from `#ef8a80` |
| `--border-control` | New. The edge of inputs, selects and secondary buttons, 3:1 on `--surface` |
| `--on-accent` | New in the app, taken from the website. The text on an accent button. `#fbfbfa` in light, `#071009` in dark. Replaces `#fff` |
| `--overlay` | New. The dimmed page behind a dialog. Replaces `rgb(10 12 10 / 0.35)` |
| `--good` | Stays equal to `--accent` |

The six code colors stay. They already pass on `--surface-2`.

### Type

One scale for the app, in px, since the app is a tool with a fixed base of 15px:

| Token | Size | Used for |
|---|---|---|
| `--text-xs` | 12px | Group headings, badges, timestamps |
| `--text-sm` | 13px | Hints, table cells, the outline |
| `--text-md` | 14px | Controls, menus, the tree |
| `--text-base` | 15px | Page text |
| `--text-lg` | 17px | Dialog titles |
| `--text-xl` | 20px | Section titles in settings and statistics |
| `--text-2xl` | 28px | The page title |

Headings inside a page keep em sizes, since they scale with the prose. Reduce them to four values.
The website uses the same names with rem values and a fluid top step for the hero.

Weights are 400, 500 and 600. Nothing else.

### Space, radius, shadow

- `--space-1` to `--space-8` are 4, 8, 12, 16, 24, 32, 48 and 64px. New rules use them. Existing
  paddings move over where the difference is one or two pixels.
- `--radius-sm` 4px for controls and small chips, `--radius` 6px for cards, menus and blocks,
  `--radius-lg` 10px for dialogs, `--radius-full` for pills and dots. 2, 3, 5 and 8px go away.
- `--shadow` and `--shadow-pop` stay. The four hard-coded shadows become one of the two.

### Breakpoints

Two. 760px, where the sidebar becomes a drawer, and 1180px, where the outline hides. Fold the 860px
rules into 760px unless a layout breaks between the two. CSS custom properties do not work in media
queries, so the numbers stay literal and a comment at the top of `styles.css` names them.

### Logo

The "A" mark in `public/favicon.svg` is the logo everywhere. The owl emoji goes. Add
`design/logo.svg` with the mark alone and `design/wordmark.svg` with the mark and "Athena", each in a
version for light and for dark backgrounds.

## Steps

### 1. Source and script

- `design/tokens.json` with `color.light`, `color.dark`, `type`, `space`, `radius`, `shadow`, `font`.
- `scripts/tokens.ts`, run with `bun run tokens`. It writes the token blocks between these markers and
  touches nothing else:

  ```css
  /* tokens:start */
  …
  /* tokens:end */
  ```

  Targets are `src/web/styles.css`, `website/index.html` and the `STYLE` string in
  `src/server/html.ts`. The dark values are written once in the JSON and emitted twice for the app
  and the website, under the OS setting and under `data-theme="dark"`.
- `src/server/tokens.test.ts`, or a file next to the script. It runs the script in memory and fails
  when a target differs from what the script would write. It also computes the contrast of every pair
  in the Contrast decision and fails below the limit.
- `design/README.md`, one page. The tokens with a line each on when to use them, the type scale, the
  logo files, and the command.

First commit: the script writes exactly today's values. The diff in the three targets is only the
markers and, on the website, the new names. Nothing looks different.

### 2. Tidy the app, `src/web/styles.css`

No redesign yet. Replace values with tokens:

- every font size with a step of the scale
- every radius with one of the four
- `#fff`, `#1a0705`, `#0a0c0a`, `#141715` and the loose shadows with tokens
- input and select borders with `--border-control`

Then apply the color changes from the table above. Check the six code colors and the Mermaid theme in
`src/web/diagram.ts` against the new neutrals.

Group the file by layer with a short table of contents comment at the top. Tokens, base, layout,
components, pages, print. It is 2163 lines in one file today, and it stays one file.

### 3. Improve the app's layout

Take a screenshot of every view in light and dark at 1440, 1024 and 390px before touching anything.
Step 6 adds the script. Then go through this list and decide each item on the screenshots. Do not
decide in the abstract.

| View | Look at |
|---|---|
| Page | Line length of the text column, 68 to 76 characters. Space between title, text and the "Saved by" line. The outline's distance from the text at 1180 to 1400px |
| Sidebar | Row height and indent of the tree. The active row. The space switcher and the footer links as one group each |
| Palette and dialogs | One width, one padding, one title size for all dialogs. Today the palette, the move dialog and the AI login dialog differ |
| Settings | AI logins as rows with name, access line and actions in fixed columns |
| Statistics | Card grid with equal gaps. One height for the number tiles. The period buttons at 390px |
| History | The version list and the diff as two columns that each scroll |
| Code and diagram blocks | Header height, the language picker, Copy and Done in one row style |
| Tables in pages | Cell padding and the header row |
| Focus | One focus ring for every control, 2px `--accent` with 2px offset |
| Server pages in `html.ts` | Same card, input and button as the app's dialogs. Fix the button text color in dark |

Rules for the pass:

- Change spacing and alignment before adding anything. No new borders, shadows or colors to fix a
  layout problem.
- A value that is not on the scale needs a comment that says why.
- The print view stays light and is checked separately.

### 4. Website, with the `impeccable` skill

Install the skill and run it on `website/index.html` with this brief:

> Redesign this single-file landing page. Simple and modern. Keep it one self-contained HTML file with
> inline CSS and no build, no web fonts and no external requests. Use only the tokens between the
> `tokens` markers and the scale in `design/README.md`. Keep the texts from plan 9. Light and dark
> must both work, by OS setting and by the theme switch.

What the result must have:

- Fewer sections. Seven today. Aim for five. Hero, what you get, how it works with the tool list
  folded in, install, footer. "What it looks like day to day" and "What your wiki is missing" merge
  into the others or go.
- A hero with one sentence, one paragraph, two buttons and a real screenshot of the app, in light and
  dark, embedded so the page stays one file. Step 6 produces the screenshots.
- The architecture diagram as inline SVG that uses the tokens, the same drawing the README shows.
- The system sans for text, mono for code, paths and small labels.
- The "A" mark as favicon and in the header.
- The install section with the commands from the README after plan 9.

Review the skill's output against the Decisions above before committing. Where the skill's own taste
and this plan disagree, this plan wins on tokens and fonts, and the skill wins on composition.

### 5. README

GitHub strips styles, so the README shares the system through images:

- The wordmark at the top, as a `<picture>` with a light and a dark source, via
  `prefers-color-scheme`.
- One screenshot below the first paragraph, light and dark the same way. A page with the tree, a code
  block and the outline.
- The ASCII architecture drawing becomes `design/architecture.svg` in two themes, or a Mermaid block.
  Pick the SVG if it must match the website. Pick Mermaid if less upkeep matters more.
- Two more screenshots at most, for the command palette and for the AI access dialog. More than that
  and the README becomes a gallery.

Images live in `design/screenshots/` and are committed. Keep each under 300 KB.

### 6. Screenshot script

`scripts/screenshots.ts`, run with `bun run screenshots`. It uses Playwright and the e2e server from
`tests/e2e/server.ts`, fills a demo wiki through the API with fixed content, and writes every view in
light and dark at the three widths to `design/screenshots/`. The same script gives the before and
after pictures of step 3 and the images for the website and the README.

The demo content is fixed text in the script, so two runs give the same pictures.

### 7. Plan overview

Add a line to the rules in `docs/plans/README.md`. Colors, sizes and radii come from
`design/tokens.json`. Run `bun run tokens` after changing it.

## Tests

- The token test passes. Targets match the JSON, and every contrast pair is above its limit.
- `grep -nE "#[0-9a-fA-F]{3,8}\b" src/web/styles.css` finds colors only between the token markers.
- `grep -oE "font-size: [^;]+" src/web/styles.css | sort -u` lists only token steps, `inherit` and
  the em sizes of headings in page text.
- The browser tests pass unchanged. Where a test selects by a class this plan renames, the plan is
  wrong and the class stays.
- The print test still shows the light theme.
- The website has no external request. Check the network tab, or
  `grep -nE "https?://" website/index.html` lists only links.
- Before and after screenshots of every view exist for light and dark. Look at each pair.

## Done when

- A color changes in one file and one command, and the app, the website and the login page follow.
- No text in the app, on the website or on the server pages is below 4.5:1.
- The website has the same colors, fonts and logo as the app and loads as one file.
- The README opens with the wordmark and a screenshot in the reader's theme.

## Open questions for you

1. The website loses its serif. That is the largest change in character. Say so if the serif should
   stay for headings.
2. Mermaid or SVG for the architecture drawing in the README.
3. Whether the improved layout may move things, such as the outline or the period buttons, or only
   adjust spacing and sizes.
