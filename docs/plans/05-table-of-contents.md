# 5. Table of contents block

Needs steps 1 and 5 of [plan 4](04-code-highlighting.md): `renderExtensions` and the new print view.

## Goal

A block that lists the page's headings, updates while you type and jumps to a heading on click, as in
Notion. It can be inserted from the slash menu or written by an AI.

The outline in the right column stays. The block is part of the page, so it also shows on narrow screens
and in the PDF.

## Decisions

- **Only the marker `[TOC]` is stored**, alone on its line. The list is built when the page is shown.
  Storing the list would add a diff to the history for every heading edit, and AIs would let it go stale.
- **Why `[TOC]`:** Python-Markdown and several editors use it, it is easy to type, and elsewhere it is
  still readable. An HTML comment would be invisible in other tools and collide with the raw HTML block.
- **Only upper case counts**, so a sentence with `[toc]` is safe.
- Existing pages with `[TOC]` alone on a line will show a table of contents. That is what it was meant as.

## Steps

### 1. The node, in `src/shared/markdown-extensions.ts`

Tested as written here:

```ts
/**
 * A table of contents, stored as `[TOC]` on a line of its own. The list is built from the headings
 * when the page is shown, so editing a heading never changes this block.
 */
export const TableOfContents = Node.create({
  name: 'tableOfContents',
  group: 'block',
  atom: true,
  parseHTML() {
    return [{ tag: 'nav[data-toc]' }]
  },
  renderHTML() {
    return ['nav', { 'data-toc': '' }]
  },
  markdownTokenName: 'tableOfContents',
  markdownTokenizer: {
    name: 'tableOfContents',
    level: 'block',
    // Never interrupts a paragraph: only a block of its own counts.
    start: () => -1,
    tokenize: (src: string) => {
      const match = /^ {0,3}\[TOC\][ \t]*(?:\n|$)/.exec(src)
      return match ? { type: 'tableOfContents', raw: match[0] } : undefined
    },
  },
  parseMarkdown: (_token, h) => h.createNode('tableOfContents'),
  renderMarkdown: () => '[TOC]',
})
```

Add it to `markdownExtensions`. The server uses the same list, so `normalize` knows it at once.

### 2. Escape literal text

In `escapeLineStarts` in `src/shared/markdown-escape.ts`, before the `[label]: x` rule:

```ts
// `[TOC]` alone on a line would become a table of contents.
if (/^\[TOC\]$/.test(line)) {
  return `\\${line}`
}
```

### 3. Headings in one place

Create `src/web/headings.ts` from code that is in `Outline.tsx` today, and use it in both:

```ts
export type Heading = { level: number; text: string; pos: number }
export function headings(editor: Editor): Heading[]
export function scrollToHeading(editor: Editor, pos: number): void
/** The headings, updated 250 ms after a change. */
export function useHeadings(editor: Editor): Heading[]
```

`useHeadings` must keep the old array when nothing changed, so typing in a paragraph does not redraw the
list. Compare level, text and position: positions move when you type above a heading, and clicks need them.

### 4. The view

Create `src/web/TableOfContents.tsx`, and in `blocks.tsx` replace the node by name:

```ts
if (extension.name === 'tableOfContents')
  return extension.extend({ addNodeView: () => ReactNodeViewRenderer(TableOfContentsView) })
```

- `<NodeViewWrapper className="toc" contentEditable={false}>` with a `<nav aria-label="Table of contents">`
  and a list of buttons. Indent by `level - lowest level`, as the outline does.
- Without headings: *Headings you add show up here.* In print, show nothing.
- In print, entries are plain text without button styling.
- The block can be selected, dragged by its handle and deleted with Backspace. `atom: true` gives that.
  Check that `.ProseMirror-selectednode` is visible while editing and not in print.
- The view never changes the document. It only reads.

### 5. Slash menu

Add *Table of contents* with the hint *Links to the headings of this page* and the keywords
`toc contents outline`.

It must not be offered inside a table, list or quote. In a table cell the marker would read back as plain
text. Add an optional `when?: (editor: Editor) => boolean` to `SlashItem` and apply it in `items`, which
receives the editor. For this item: the cursor's paragraph is directly in the document
(`editor.state.selection.$from.depth === 1`).

### 6. Search and AIs

- `chunkMarkdown` in `src/server/chunks.ts`: skip a line that is only `[TOC]` outside a code fence, so it
  is not embedded as content. Keyword search will still find the word "toc" in those pages, which is
  harmless.
- `INSTRUCTIONS` in `src/server/tools.ts`: `[TOC]` on a line of its own shows a table of contents that
  updates itself. Never write one by hand.

`headingTree` and `appendToSection` look only at headings and need no change.

### 7. README

**The wiki → Editing:** the block and its marker.

## Tests

`src/shared/markdown.test.ts`. Expected results, confirmed with the code above:

| Input | Result | Blocks |
|---|---|---|
| `[TOC]` | unchanged | 1 |
| `a`, blank, `[TOC]`, blank, `b` | unchanged | 1 |
| `> [TOC]` | unchanged | 1 |
| `[TOC]` directly above `text` | a blank line between them | 1 |
| `a` directly above `[TOC]` | `\[TOC]` | 0 |
| `\[TOC]`, `[toc]`, `[TOC] is a thing` | unchanged | 0 |
| `[TOC](/p/x)`, `` `[TOC]` ``, `[TOC]: https://x.y`, in a fence | unchanged | 0 |
| A typed paragraph `[TOC]` | `\[TOC]` | 0 |

For each, a second `normalize` must change nothing. Add the block to the generator for *normalize is
stable and keeps the text on 400 pages*.

`chunks.test.ts`: the marker is in no chunk, and a page with only the marker has none. In a fence it stays.

Browser tests:

- Insert it from the slash menu: the list shows the headings, and the saved Markdown contains `[TOC]`.
- Rename a heading: the list follows, and the history diff shows only the heading.
- Click an entry: the heading is in the viewport.
- Inside a table cell the slash menu does not offer it.
- The print view shows the entries.

## Done when

- [ ] The list is right after adding, renaming, moving and deleting headings, and after undo.
- [ ] Opening a page with the block creates no version.
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

Choosing which levels appear, numbering, page numbers in the PDF, and headings inside quotes or lists.
The outline leaves those headings out as well.
