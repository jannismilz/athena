# 3. Code highlighting and language picker

Needs [plan 1](01-clipboard.md) for the copy button. [Mermaid](05-mermaid.md) and the
[table of contents](06-table-of-contents.md) build on steps 1 and 5.

## Goal

Each code block shows its language, lets you choose another one, colors the code and has a copy button.
The same colors appear in the PDF.

## Decisions

- **The format stays the same.** The language is already stored in the fence (` ```ts `) as the
  `language` attribute. No migration, and AIs already write it.
- **lowlight with Tiptap's `CodeBlockLowlight`.** It is synchronous and needs no WebAssembly, so it works
  under the Content Security Policy.
- **Browser only.** `src/shared` keeps its code block, and the server never highlights.
- **No guessing.** The extension guesses when there is no language, which colors logs and plain text at
  random. No language, or an unknown one, means plain text.
- **The print view becomes a read-only editor.** Today it uses `generateHTML`, which knows no
  highlighting, diagrams or live table of contents. One rendering path for both avoids building each
  block twice.

## Steps

### 1. One list of extensions that draw a page

Create `src/web/blocks.tsx`:

```ts
/**
 * The shared schema with its browser rendering: highlighted code, and later diagrams and the
 * table of contents. The editor and the print view both use this list, so a page looks the same
 * in both. Parsing and serializing stay in src/shared.
 */
export const renderExtensions: AnyExtension[] = markdownExtensions.map(extension => {
  if (extension.name === 'codeBlock') return HighlightedCodeBlock
  return extension
})
```

Replace by name. Adding a second `codeBlock` next to the shared one would register the node twice.
`Editor.tsx` uses `...renderExtensions` instead of `...markdownExtensions`.

### 2. Highlighting

```bash
bun add -d --exact @tiptap/extension-code-block-lowlight@3.35.2 lowlight@3.3.0 highlight.js@11.13.0
```

They are development dependencies because only the Vite build needs them. The Docker build stage
installs those, and the final image stays smaller. The Tiptap version must match the other packages.

Create `src/web/highlight.ts`:

- `createLowlight(common)`, plus `dockerfile`, `nginx` and `powershell` from `highlight.js/lib/languages/`.
- `LANGUAGES: { value: string; label: string }[]` for the picker, sorted by label. `value` is what goes
  into the fence, so use the common short form (`ts`, `bash`, `yaml`).
- `languageOf(info)`: the first word of the fence's info string in lower case. ` ```ts title="a.ts" ` is
  TypeScript.
- `withLanguage(info, language)`: replaces only that first word and keeps the rest. Plain text (`null`)
  clears the whole string, since a fence cannot have other words without a language.
- The object given to the extension:

```ts
const base = createLowlight(common)
const plain = (value: string) => ({ type: 'root' as const, children: [{ type: 'text' as const, value }] })

export const highlighter = {
  ...base,
  registered: (info: string) => base.registered(languageOf(info)),
  highlight: (info: string, value: string) =>
    value.length > MAX_HIGHLIGHT_CHARS ? plain(value) : base.highlight(languageOf(info), value),
  // Called for blocks without a known language. Guessing colors plain text at random.
  highlightAuto: plain,
}
```

`MAX_HIGHLIGHT_CHARS = 20_000` keeps typing fast in a very long block, since each keystroke highlights
it again.

### 3. The block

Create `src/web/CodeBlock.tsx`:

```ts
export const HighlightedCodeBlock = CodeBlockLowlight.extend({
  addNodeView: () => ReactNodeViewRenderer(CodeBlockView),
}).configure({ lowlight: highlighter })
```

`CodeBlockView` renders, inside `<NodeViewWrapper className="code-block">`:

1. A header with `contentEditable={false}`: the language picker on the left, a **Copy** button on the
   right that calls `copyText(node.textContent)`.
2. `<pre><NodeViewContent<'code'> as="code" /></pre>`.

Points to get right:

- Tiptap sets `white-space: pre-wrap` inline on the content element. Long lines should scroll as they do
  now, so override it: `.code-block code { white-space: pre !important; }`. Print keeps `pre-wrap`.
- Without `editor.isEditable`, show the language as text, with neither picker nor copy button.
- Choosing a language calls `updateAttributes({ language })`. That is a normal edit: it autosaves, can be
  undone and shows in the history.
- **Opening a page must not change it.** Never set a language from the view.

### 4. The language picker

A button with the current language opens a small popover with a filter field and a list.

- Filter by label and value, so `ts` and `typescript` both find TypeScript. *Plain text* comes first.
- A language from the fence that is not in the list is shown as written and stays until you choose
  another. Offer what you typed as the last entry: *Use "zig"*.
- Arrow keys, Enter and Escape work. Afterwards the cursor returns to the code.
- Use `role="combobox"` and `role="listbox"` as `SearchDialog.tsx` does, and the look of `.slash-menu`.
- Open upwards when there is no room below, as the slash menu does.

### 5. The print view

Rewrite the body of `src/web/Print.tsx`:

- `useEditor({ extensions: renderExtensions, content: parse(page.markdown), editable: false,
  editorProps: { attributes: { class: 'prose' } } })` and `<EditorContent>`. Remove `generateHTML` and
  `dangerouslySetInnerHTML`.
- Print once everything is drawn. Node views appear slightly after the editor, so:
  1. wait for the editor and two animation frames,
  2. wait until nothing inside has `aria-busy="true"` (diagrams set it in plan 5), at most 10 seconds,
  3. wait for the images as today, then call `window.print()`.
- Put that into `whenDrawn(element): Promise<void>` in the same file, and cancel it when the view closes.
- The first block can carry the class `ProseMirror-selectednode`. Nothing selected may be visible on
  paper.

Raw HTML blocks must still show their source. They do, because the same schema draws them.

### 6. Colors

Add tokens to **all three** theme blocks in `styles.css` (light, dark by system, dark by choice):
`--code-keyword`, `--code-string`, `--code-number`, `--code-comment`, `--code-title`, `--code-attr`.

Map highlight.js classes to them under `.code-block`, for example `.hljs-keyword`, `.hljs-built_in` and
`.hljs-literal` to the keyword color. Do not import a highlight.js theme: it would ignore Athena's dark
mode. Every color needs a contrast of 4.5:1 on `--surface-2`.

### 7. README

In **The wiki → Editing**, mention the language picker.

## Tests

Unit tests for `highlight.ts` (no DOM needed):

- `languageOf` and `withLanguage` with `ts`, `TS`, `ts title="a.ts"`, an empty string and `null`.
- No language and an unknown language give one plain text node.
- Every `LANGUAGES` value is registered.

Browser tests:

- A page with a `ts` block, one without a language and one with an unknown language: only the first has
  `.hljs-keyword`. After two seconds the page's `rev` is unchanged.
- Choose Python: the API's Markdown starts with ` ```python `, and a reload keeps it.
- Change the language of ` ```ts title="a.ts" `: the title part survives.
- Type into a block: the text is saved exactly, without the header's text.
- **Copy** gives only the code.
- The existing print test passes, and the print view has a `.hljs-keyword`.

## Done when

- [ ] The points above work in light, dark and print.
- [ ] Opening a page with code creates no version.
- [ ] The size of `dist/assets/index-*.js` before and after is in the commit message (1009 KB before).
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

Line numbers, highlighted lines, and highlighting in the history diff.
