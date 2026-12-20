/**
 * The page editor: the shared Markdown schema plus UI only (placeholder, slash menu,
 * selection toolbar, table toolbar, drag handle, Markdown paste, file paste and drop).
 * Read-only, it is the schema alone, like the print view.
 */

import { type Editor, Extension } from '@tiptap/core'
import DragHandle from '@tiptap/extension-drag-handle-react'
import { Placeholder } from '@tiptap/extensions'
import { Slice } from '@tiptap/pm/model'
import { NodeSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parse } from '../shared/markdown.ts'
import { api, errorText } from './api.ts'
import { renderExtensions } from './blocks.tsx'
import { createSlash, type SlashItem, type SlashMenuState, slashItems } from './slash.ts'
import { notify } from './ui.tsx'

/** Underline has no Markdown form, so Mod-U must not create one out of habit. */
const NoUnderline = Extension.create({
  name: 'noUnderline',
  priority: 1000,
  addKeyboardShortcuts: () => ({ 'Mod-u': () => true, 'Mod-U': () => true }),
})

/** Upload files and put them into the page: images inline, other files as links. */
async function insertFiles(editor: Editor, files: File[], at?: number): Promise<void> {
  for (const file of files) {
    try {
      const uploaded = await api.upload(file)
      if (editor.isDestroyed) return
      const content = uploaded.mime.startsWith('image/')
        ? // In a paragraph of its own: inserting it splits the paragraph at the cursor.
          {
            type: 'paragraph',
            content: [{ type: 'image', attrs: { src: uploaded.url, alt: uploaded.name } }],
          }
        : {
            type: 'text',
            text: uploaded.name,
            marks: [{ type: 'link', attrs: { href: uploaded.url } }],
          }
      const size = editor.state.doc.content.size
      const pos = at === undefined || at > size ? editor.state.selection.to : at
      editor.chain().focus().insertContentAt(pos, content).run()
      at = undefined
    } catch (error) {
      notify(`${file.name} could not be uploaded: ${errorText(error)}`, { error: true })
    }
  }
}

function pickImage(editor: Editor) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = () => {
    if (input.files?.length) void insertFiles(editor, [...input.files])
  }
  input.click()
}

/**
 * Creates the editor for one page. The Markdown and `editable` are read once, on creation.
 * Not editable, it has none of the editing UI and takes no pasted or dropped files.
 */
export function usePageEditor(markdown: string, onChange: () => void, editable = true) {
  const [slash, setSlash] = useState<(SlashMenuState & { index: number }) | null>(null)
  const slashRef = useRef(slash)
  slashRef.current = slash
  const changeRef = useRef(onChange)
  changeRef.current = onChange

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once, see above
  const extensions = useMemo(() => {
    if (!editable) return renderExtensions
    const items = slashItems(pickImage)
    return [
      ...renderExtensions,
      NoUnderline,
      Placeholder.configure({
        placeholder: ({ node }) =>
          node.type.name === 'heading' ? 'Heading' : 'Write, or type / for blocks',
      }),
      createSlash(items, {
        show: state => setSlash(state ? { ...state, index: 0 } : null),
        key: event => {
          const open = slashRef.current
          if (!open?.items.length) return false
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const step = event.key === 'ArrowDown' ? 1 : -1
            const index = (open.index + step + open.items.length) % open.items.length
            setSlash({ ...open, index })
            return true
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            const item = open.items[open.index]
            if (item) open.choose(item)
            return true
          }
          if (event.key === 'Escape') {
            setSlash(null)
            return true
          }
          return false
        },
      }),
    ]
  }, [])

  const editor = useEditor({
    extensions,
    content: parse(markdown),
    editable,
    editorProps: {
      attributes: { class: 'prose', 'aria-label': 'Page text', spellcheck: String(editable) },
      // Pasted plain text is read as Markdown, and ProseMirror fits it in at the cursor as it
      // does pasted HTML. It does not ask in code blocks or when HTML is pasted. For Ctrl+Shift+V
      // (`plain`) and blank text we return nothing, which keeps ProseMirror's own plain-text
      // paste (the type says Slice, but it checks for none).
      clipboardTextParser: (text, _context, plain, view) => {
        const doc = plain ? null : view.state.schema.nodeFromJSON(parse(text))
        return (doc?.childCount ? new Slice(doc.content, 0, 0) : null) as Slice
      },
      handlePaste: (view, event) => {
        const files = [...(event.clipboardData?.files ?? [])]
        if (!editable || !files.length) return false
        void insertFiles(editorRef.current!, files, view.state.selection.from)
        return true
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = [...(event.dataTransfer?.files ?? [])]
        if (!editable || moved || !files.length) return false
        event.preventDefault()
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
        void insertFiles(editorRef.current!, files, at)
        return true
      },
    },
    onUpdate: ({ transaction }) => {
      // Menus send option updates as transactions; only text changes count.
      if (transaction.docChanged) changeRef.current()
    },
  })
  const editorRef = useRef(editor)
  editorRef.current = editor

  return { editor, editable, slash, setSlash }
}

export function PageEditor({
  editor,
  editable,
  slash,
  setSlash,
}: ReturnType<typeof usePageEditor>) {
  if (!editable) {
    return (
      <div className="editor read-only">
        <EditorContent editor={editor} />
      </div>
    )
  }
  return (
    <div className="editor">
      <DragHandle editor={editor}>
        <div className="drag-grip" title="Drag to move">
          <svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">
            <circle cx="2.5" cy="3" r="1.3" />
            <circle cx="7.5" cy="3" r="1.3" />
            <circle cx="2.5" cy="8" r="1.3" />
            <circle cx="7.5" cy="8" r="1.3" />
            <circle cx="2.5" cy="13" r="1.3" />
            <circle cx="7.5" cy="13" r="1.3" />
          </svg>
        </div>
      </DragHandle>
      <SelectionToolbar editor={editor} />
      <TableToolbar editor={editor} />
      <EditorContent editor={editor} />
      {slash && (
        <SlashMenu
          state={slash}
          onHover={index => setSlash({ ...slash, index })}
          onChoose={(item: SlashItem) => slash.choose(item)}
        />
      )}
    </div>
  )
}

function SlashMenu({
  state,
  onHover,
  onChoose,
}: {
  state: SlashMenuState & { index: number }
  onHover: (index: number) => void
  onChoose: (item: SlashItem) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  })
  if (!state.rect) return null
  const below = state.rect.bottom + 320 < window.innerHeight
  const style = below
    ? { left: state.rect.left, top: state.rect.bottom + 6 }
    : { left: state.rect.left, bottom: window.innerHeight - state.rect.top + 6 }
  return (
    <div className="slash-menu" style={style} ref={ref} role="listbox" aria-label="Insert block">
      {state.items.length === 0 && <div className="slash-empty">No matching block</div>}
      {state.items.map((item, index) => (
        <div
          key={item.title}
          role="option"
          tabIndex={-1}
          aria-selected={index === state.index}
          className="slash-item"
          onMouseEnter={() => onHover(index)}
          onMouseDown={event => {
            event.preventDefault()
            onChoose(item)
          }}
        >
          <span className="slash-title">{item.title}</span>
          <span className="slash-hint">{item.hint}</span>
        </div>
      ))}
    </div>
  )
}

/*
 * Menu props are module-level or memoized: a menu re-configures itself with a transaction
 * whenever one of them changes identity.
 */
const TABLE_OPTIONS = { placement: 'top-start' } as const

type ShowProps = { editor: Editor; from: number; to: number }

const showSelectionToolbar = ({ editor, from, to }: ShowProps) =>
  from !== to &&
  editor.isEditable &&
  !editor.isActive('codeBlock') &&
  !editor.isActive('image') &&
  !(editor.state.selection instanceof NodeSelection) &&
  !(editor.state.selection instanceof CellSelection)

const showTableToolbar = ({ editor, from, to }: ShowProps) =>
  editor.isEditable && editor.isActive('table') && (from === to || !editor.isFocused)

function SelectionToolbar({ editor }: { editor: Editor }) {
  const [linking, setLinking] = useState<string | null>(null)
  const selectionOptions = useMemo(
    () => ({ placement: 'top' as const, onHide: () => setLinking(null) }),
    [],
  )
  const marks = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      strike: editor.isActive('strike'),
      code: editor.isActive('code'),
      link: editor.isActive('link'),
      href: String(editor.getAttributes('link').href ?? ''),
    }),
  })
  const applyLink = () => {
    const href = (linking ?? '').trim()
    const chain = editor.chain().focus().extendMarkRange('link')
    if (href) chain.setLink({ href }).run()
    else chain.unsetLink().run()
    setLinking(null)
  }
  const button = (
    label: string,
    active: boolean,
    run: () => void,
    content: React.ReactNode,
    shortcut: string,
  ) => (
    <button
      type="button"
      className={active ? 'active' : ''}
      aria-pressed={active}
      aria-label={label}
      title={`${label} (${shortcut})`}
      onMouseDown={event => event.preventDefault()}
      onClick={run}
    >
      {content}
    </button>
  )
  const mod = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="selectionToolbar"
      className="toolbar"
      options={selectionOptions}
      shouldShow={showSelectionToolbar}
    >
      {linking === null ? (
        <>
          {button(
            'Bold',
            marks.bold,
            () => editor.chain().focus().toggleBold().run(),
            <b>B</b>,
            `${mod}B`,
          )}
          {button(
            'Italic',
            marks.italic,
            () => editor.chain().focus().toggleItalic().run(),
            <i>I</i>,
            `${mod}I`,
          )}
          {button(
            'Strikethrough',
            marks.strike,
            () => editor.chain().focus().toggleStrike().run(),
            <s>S</s>,
            `${mod}Shift+S`,
          )}
          {button(
            'Code',
            marks.code,
            () => editor.chain().focus().toggleCode().run(),
            <code>{'<>'}</code>,
            `${mod}E`,
          )}
          {button(
            'Link',
            marks.link,
            () => setLinking(marks.href),
            <span>Link</span>,
            'paste a URL',
          )}
        </>
      ) : (
        <form
          className="link-form"
          onSubmit={event => {
            event.preventDefault()
            applyLink()
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: opened on purpose to type the address
            autoFocus
            aria-label="Link address"
            placeholder="https://… or /p/…"
            value={linking}
            onChange={event => setLinking(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                setLinking(null)
                editor.commands.focus()
              }
            }}
          />
          <button type="submit">{linking.trim() ? 'Apply' : 'Remove'}</button>
        </form>
      )}
    </BubbleMenu>
  )
}

function TableToolbar({ editor }: { editor: Editor }) {
  // The toolbar sits above the whole table, not above the cursor.
  const tableAnchor = useCallback(() => {
    const { $from } = editor.state.selection
    for (let depth = $from.depth; depth > 0; depth--) {
      if ($from.node(depth).type.name === 'table') {
        const dom = editor.view.nodeDOM($from.before(depth)) as HTMLElement | null
        if (dom) return { getBoundingClientRect: () => dom.getBoundingClientRect() }
      }
    }
    return null
  }, [editor])
  const run = (label: string, command: () => boolean) => (
    <button
      type="button"
      onMouseDown={event => event.preventDefault()}
      onClick={() => command()}
      title={label}
    >
      {label}
    </button>
  )
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="tableToolbar"
      className="toolbar table-toolbar"
      options={TABLE_OPTIONS}
      shouldShow={showTableToolbar}
      getReferencedVirtualElement={tableAnchor}
    >
      {run('+ Row', () => editor.chain().focus().addRowAfter().run())}
      {run('+ Column', () => editor.chain().focus().addColumnAfter().run())}
      {run('− Row', () => editor.chain().focus().deleteRow().run())}
      {run('− Column', () => editor.chain().focus().deleteColumn().run())}
      {run('Header', () => editor.chain().focus().toggleHeaderRow().run())}
      {run('Delete table', () => editor.chain().focus().deleteTable().run())}
    </BubbleMenu>
  )
}
