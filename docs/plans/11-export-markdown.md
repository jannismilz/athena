# 11. Export a page as Markdown

Independent of the other plans. Do it first, before [multi-user](README.md#multi-user).

## Goal

*Export Markdown* in the page menu and the command palette downloads the open page as an `.md` file.

Today the menu has *Export PDF* and *Copy as Markdown* (`copyMarkdown` in `PageView.tsx`), which puts
`serialize(editor.getJSON())` on the clipboard, without the title.

## Decisions

- **The file is made in the browser, from what is on screen.** Markdown is the stored format, and the
  editor already serializes it for *Copy as Markdown*. No server route is needed, and text you typed a
  second ago is in the file even before it is saved.
- **The file starts with the title as `# Title`**, then an empty line, then the text. The title is stored
  apart from the text, and a file without it would not say what it is. The text itself is unchanged,
  also when it has first-level headings of its own.
- **The file is named after the page's address**: `dns-setup.md` for `work/servers/dns-setup`. The slug is
  already safe as a file name on every system.
- **Local addresses become full ones.** An image is stored as `/files/<id>/<name>` and a link to another
  page as `/p/…`. Outside the wiki those point nowhere, so the export writes them with the wiki's
  origin: `https://wiki.example.com/files/…`. They still need a login to open.
- **Addresses are changed in the document, not in the text.** A search and replace over the Markdown
  would also change a `/files/…` inside a code block.
- **One page per export.** Subpages are not included.

## Steps

### 1. Building the file

Create `src/web/export.ts`:

```ts
/** The page as a Markdown file: the title as a heading, then the text with full addresses. */
export function markdownFile(
  page: { title: string; slug: string },
  doc: JSONContent,
  origin: string,
): { name: string; text: string }

/** Hands a text file to the browser as a download. */
export function downloadText(name: string, text: string): void
```

`markdownFile`:

- Copy `doc` and walk it. For an `image` node, and for a `link` mark, prefix `origin` when the address
  starts with a single `/`. Leave `//host`, `https:`, `mailto:` and `#anchor` alone. Check the node and
  attribute names against `src/shared/markdown-doc.ts`.
- `text` is `# ${title}\n\n${serialize(copy)}`. An empty title becomes `Untitled`, as in the editor. The
  text ends with exactly one newline.
- `name` is `${slug}.md`.

`downloadText`: a `Blob` of type `text/markdown;charset=utf-8`, `URL.createObjectURL`, a temporary
`<a download>` that is clicked and removed, then `URL.revokeObjectURL`. The Content Security Policy in
`app.ts` does not stand in the way: a download is not a script, an image or a connection.

### 2. The command

`PageView.tsx`: add a command after `export-pdf` in the `commands` list. The page menu and the palette
both read that list, so it appears in both.

```ts
{
  id: 'export-markdown',
  group: 'This page',
  title: 'Export Markdown',
  keywords: 'md download file save',
  run: () => {
    const file = markdownFile({ title, slug: saver.page.slug }, editor.getJSON(), location.origin)
    downloadText(file.name, file.text)
  },
},
```

Use the `title` state, not `saver.page.title`, so a title that is still being typed is the one exported.

### 3. README

**Day to day**: one sentence next to *Export PDF*.

## Tests

`src/web/export.test.ts`, for `markdownFile`:

- The title is the first line, followed by an empty line and the text.
- An empty title gives `# Untitled`.
- `/files/abc/pic.png` in an image and `/p/work/dns` in a link get the origin. `https://example.com`,
  `//example.com`, `mailto:a@b.c` and `#top` are unchanged.
- A code block that contains `/files/abc` is unchanged.
- The document passed in is not modified.
- The name is the slug with `.md`.

Browser test in `tests/e2e/wiki.e2e.ts`: open a page with a heading, a list and a link to another page,
type a word without waiting for the save, choose *Export Markdown* from the page menu, and read the file
from Playwright's `download` event. It has the suggested name `<slug>.md`, starts with the title, and
contains the typed word and the full address of the link. Run the command once more from the palette.

## Done when

- [ ] The page menu and the palette both offer *Export Markdown*.
- [ ] The file opens in another Markdown editor with its title, text and working links for someone who
      is logged in.
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

Exporting a page with its subpages or a whole space as an archive, packing the images into the
download, exporting an old version from the history, and importing a Markdown file.
