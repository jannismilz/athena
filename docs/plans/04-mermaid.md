# 4. Mermaid diagrams

Needs [plan 4](04-code-highlighting.md): `renderExtensions`, the code block view and the new print view.

## Goal

A code block with the language `mermaid` shows its diagram. Click it to edit the source with a live
preview. Diagrams follow the theme and appear in the PDF.

## Decisions

- **Stored as a normal fence**, ` ```mermaid `. No new node and no change on the server. AIs already know
  the syntax, and the page stays readable elsewhere.
- **Drawn as `<img>` from a `data:` URL**, not as inline SVG. An AI can write diagrams, so treat them as
  untrusted. An SVG inside an `<img>` cannot run scripts, load anything or restyle the page. The Content
  Security Policy already allows `data:` images. The cost: links in diagrams are not clickable and text
  in them cannot be selected.
- **Mermaid 13.0.0, pinned exactly.** Both versions below were tested under Athena's policy:

  | | 13.0.0 | 12.4.1 |
  |---|---|---|
  | Loaded for a flowchart, a sequence and a Gantt diagram | 378 KB | 2342 KB |
  | Syntax errors | Short, with line and column | Long list of parser tokens |
  | Size in the result | `width`, `height` | Only in the SVG |
  | HTML in labels | Shown as text | Rendered as HTML |

  13.0.0 came out on 2026-12-16, so use the newest 13.x when you start. If it has a serious bug, 12.4.1
  works too. Only `diagram.ts` would change: read the size from the `viewBox` and set
  `htmlLabels: false`.

## Steps

### 1. Install

```bash
bun add -d --exact mermaid@13.0.0
```

A development dependency, like the highlighter: only the Vite build needs it.

### 2. Theme

Create `src/web/theme.ts` and move `Theme`, `currentTheme` and `setTheme` there from `Settings.tsx`. Add:

```ts
/** What is on screen now, with "system" resolved. Changes with the setting and with the OS. */
export function useResolvedTheme(): 'light' | 'dark'
```

Use `useSyncExternalStore`. Subscribe to a `MutationObserver` on `data-theme` of the root element and to
`matchMedia('(prefers-color-scheme: dark)')`. The print view sets `data-theme="light"`, so diagrams there
come out light without extra code.

### 3. Drawing

Create `src/web/diagram.ts`, the only file that imports Mermaid:

```ts
export type Diagram = { src: string; width: number; height: number }
export class DiagramError extends Error {}

export function drawDiagram(source: string, theme: 'light' | 'dark'): Promise<Diagram>
```

- Load with `await import('mermaid')` on first use. If loading fails, forget the promise so the next
  attempt tries again, and say the diagram module could not be loaded.
- Run drawings **one after another** through a promise queue. `initialize` is global, so two drawings with
  different themes could otherwise mix.
- Before each drawing:
  `initialize({ startOnLoad: false, securityLevel: 'strict', theme: theme === 'dark' ? 'dark' : 'default' })`.
- Use a new id for each drawing (`diagram-1`, `diagram-2`, …).
- `src` is `data:image/svg+xml;charset=utf-8,` plus `encodeURIComponent(svg)`.
- Refuse more than 20,000 characters with a clear `DiagramError`. A huge diagram would freeze the tab.
- Turn Mermaid's errors into `DiagramError` with its message.
- Keep the last 50 results in a `Map` by theme and source, so undo and theme changes are instant.

### 4. The view

`CodeBlockView` shows `<MermaidView>` when `languageOf(node.attrs.language) === 'mermaid'`. Choosing
*Mermaid* in the language picker turns a block into a diagram, and choosing another language turns it
back, so add it to `LANGUAGES`.

| State | Diagram | Source |
|---|---|---|
| Cursor elsewhere, drawing works | shown | hidden |
| Cursor inside the block | live preview | shown |
| Syntax error | last good drawing, dimmed, with the message below | shown |
| Empty | *Empty diagram* | shown |
| Print or read-only | shown, or the source if it fails | only if it fails |

Points to get right:

- **One rule opens the source:** the editor has the focus and the selection is inside the block. A click
  on the diagram only places the cursor at `getPos() + 1`. Moving in with the arrow keys then works
  without extra code. Read it with `useEditorState`.
- `NodeViewContent` must always stay in the page, because ProseMirror writes into it. Hide the source with
  CSS, never by leaving it out.
- A **Done** button and Escape put the cursor after the block. If the block is the last one, create a
  paragraph there.
- Draw 300 ms after the last change. Ignore results that arrive after a newer request or after the view
  is gone.
- Set `width` and `height` on the `<img>` from the result, with `max-width: 100%; height: auto`. Without
  them the browser draws SVG images 300 px wide.
- Reserve the space while drawing, so the page does not jump.
- `alt`: *Diagram: flowchart*, from `diagramType` without its version suffix (it is `flowchart-v2`). Include the first 200 characters of the source, so a
  screen reader gets the content.
- Set `aria-busy="true"` on the wrapper until the first drawing succeeds or fails. The print view waits
  for it.
- A very wide diagram shrinks to the column. Make a click on an **Enlarge** button open it in a `Modal`.

### 5. Slash menu

In `src/web/slash.ts`, add *Diagram*, with the hint *Flowchart, sequence, Gantt (Mermaid)* and the
keywords `mermaid flowchart graph chart`. It inserts this block with the cursor inside:

```
flowchart LR
  A[Start] --> B[End]
```

### 6. Tell the AIs

In `INSTRUCTIONS` in `src/server/tools.ts`, under *Writing*: a `mermaid` code block is shown as a diagram.

### 7. README

**The wiki → Editing:** diagrams. **Security:** diagrams are drawn as images and cannot run scripts or
load anything.

## Tests

`src/shared/markdown.test.ts`: a `mermaid` fence with `-->`, `|yes|`, `<br>` and `%%{init: …}%%` comes out
of `normalize` unchanged.

Browser tests:

- A page with a flowchart shows an image with `naturalWidth > 0`. After two seconds `rev` is unchanged.
- Click the diagram, edit the source: the preview's `src` changes and the new source is saved.
- A syntax error shows a message and the source, and the page still saves.
- Two diagrams on one page both appear.
- Switching to dark changes the `src`.
- A hostile diagram: `A["<img src=x onerror=alert(1)>"]`, `click A "javascript:alert(1)"` and
  `%%{init: {"securityLevel":"loose"}}%%`. No dialog opens, no request leaves the origin, and the page
  contains no `<svg>` from the diagram.
- A page without diagrams loads no Mermaid file (watch the requests).
- The print view calls `window.print` only after the image is there.

## Done when

- [ ] The states in the table work with mouse and keyboard.
- [ ] Opening a page with diagrams creates no version.
- [ ] The Content Security Policy is unchanged.
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

A visual diagram editor, SVG or PNG export, and clickable links in diagrams.
