/**
 * The slash menu: type `/` to insert a block. The extension only reports what to show; the
 * editor component draws the menu, so it is ordinary React.
 */

import { type Editor, Extension, type Range } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import Suggestion, { type SuggestionKeyDownProps } from '@tiptap/suggestion'

export type SlashItem = {
  title: string
  hint: string
  keywords: string
  /** Whether the item fits where the cursor is. Without it, it fits everywhere. */
  when?: (editor: Editor) => boolean
  run: (editor: Editor, range: Range) => void
}

export type SlashMenuState = {
  items: SlashItem[]
  rect: DOMRect | null
  choose: (item: SlashItem) => void
}

/** Receives the menu state (null when closed) and keys while it is open. */
export type SlashListener = {
  show: (state: SlashMenuState | null) => void
  key: (event: KeyboardEvent) => boolean
}

const DIAGRAM_EXAMPLE = 'flowchart LR\n  A[Start] --> B[End]'

export function slashItems(pickImage: (editor: Editor) => void): SlashItem[] {
  const block = (
    title: string,
    hint: string,
    keywords: string,
    apply: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>,
  ): SlashItem => ({
    title,
    hint,
    keywords,
    run: (editor, range) => apply(editor.chain().focus().deleteRange(range)).run(),
  })
  return [
    block('Text', 'Plain paragraph', 'paragraph p', c => c.setParagraph()),
    block('Heading 1', 'Big section heading', 'h1 title', c => c.setHeading({ level: 1 })),
    block('Heading 2', 'Medium section heading', 'h2 subtitle', c => c.setHeading({ level: 2 })),
    block('Heading 3', 'Small section heading', 'h3', c => c.setHeading({ level: 3 })),
    block('Bullet list', 'A simple list', 'ul unordered', c => c.toggleBulletList()),
    block('Numbered list', 'A list with numbers', 'ol ordered', c => c.toggleOrderedList()),
    block('Task list', 'A list with checkboxes', 'todo checkbox', c => c.toggleTaskList()),
    block('Quote', 'A quotation', 'blockquote citation', c => c.toggleBlockquote()),
    block('Code block', 'Code with a fence', 'pre fence snippet', c => c.toggleCodeBlock()),
    {
      title: 'Diagram',
      hint: 'Flowchart, sequence, Gantt (Mermaid)',
      keywords: 'mermaid flowchart graph chart',
      run: (editor, range) =>
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .setCodeBlock({ language: 'mermaid' })
          // As text: the cursor ends inside the block, so its source is open for editing.
          .command(({ tr }) => {
            tr.insertText(DIAGRAM_EXAMPLE)
            return true
          })
          .run(),
    },
    block('Table', '3 × 3 with a header row', 'grid', c =>
      c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
    ),
    block('Divider', 'A horizontal line', 'hr rule separator', c => c.setHorizontalRule()),
    {
      title: 'Table of contents',
      hint: 'Links to the headings of this page',
      keywords: 'toc contents outline',
      // Only directly in the page: in a table cell the marker would read back as plain text,
      // and in a list or quote it would be out of place.
      when: editor => editor.state.selection.$from.depth === 1,
      run: (editor, range) =>
        editor.chain().focus().deleteRange(range).insertContent({ type: 'tableOfContents' }).run(),
    },
    {
      title: 'Image',
      hint: 'Upload a picture',
      keywords: 'picture photo upload file',
      run: (editor, range) => {
        editor.chain().focus().deleteRange(range).run()
        pickImage(editor)
      },
    },
  ]
}

export function filterItems(items: SlashItem[], query: string): SlashItem[] {
  const q = query.toLowerCase().trim()
  if (!q) return items
  return items.filter(item => `${item.title} ${item.keywords}`.toLowerCase().includes(q))
}

export function createSlash(items: SlashItem[], listener: SlashListener) {
  return Extension.create({
    name: 'slashMenu',
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashItem, SlashItem>({
          pluginKey: new PluginKey('slashMenu'),
          editor: this.editor,
          char: '/',
          // Not inside code, where a slash is just a slash.
          allow: ({ editor }) => !editor.isActive('codeBlock') && !editor.isActive('code'),
          items: ({ query, editor }) =>
            filterItems(
              items.filter(item => item.when?.(editor) ?? true),
              query,
            ),
          command: ({ editor, range, props }) => props.run(editor, range),
          render: () => {
            const show = (props: {
              items: SlashItem[]
              clientRect?: (() => DOMRect | null) | null
              command: (item: SlashItem) => void
            }) =>
              listener.show({
                items: props.items,
                rect: props.clientRect?.() ?? null,
                choose: props.command,
              })
            return {
              onStart: show,
              onUpdate: show,
              onExit: () => listener.show(null),
              onKeyDown: ({ event }: SuggestionKeyDownProps) => listener.key(event),
            }
          },
        }),
      ]
    },
  })
}
