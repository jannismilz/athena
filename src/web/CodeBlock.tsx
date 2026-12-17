/**
 * The code block as the browser draws it: highlighted code under a header with the language
 * picker and a Copy button. The node, its attributes and its Markdown are the shared ones.
 */

import type { KeyboardShortcutCommand, Node } from '@tiptap/core'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import {
  NodeViewContent,
  NodeViewWrapper,
  type ReactNodeViewProps,
  ReactNodeViewRenderer,
} from '@tiptap/react'
import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { markdownExtensions } from '../shared/markdown.ts'
import { DiagramView, enterDiagram, isDiagram, leaveDiagram } from './DiagramBlock.tsx'
import { entryOf, highlighter, LANGUAGES, languageOf, withLanguage } from './highlight.ts'
import { copyText } from './ui.tsx'

const shared = markdownExtensions.find(extension => extension.name === 'codeBlock') as Node

export const HighlightedCodeBlock = CodeBlockLowlight.extend({
  // Athena's Markdown for code blocks, in case anything asks the editor for Markdown.
  parseMarkdown: shared.config.parseMarkdown,
  renderMarkdown: shared.config.renderMarkdown,
  addNodeView: () => ReactNodeViewRenderer(CodeBlockView),
  addKeyboardShortcuts() {
    const parent = this.parent?.() ?? {}
    const arrow =
      (key: string, dir: 1 | -1, vertical: boolean): KeyboardShortcutCommand =>
      props =>
        enterDiagram(props.editor, dir, vertical) || (parent[key]?.(props) ?? false)
    return {
      ...parent,
      Escape: ({ editor }) => leaveDiagram(editor),
      ArrowDown: arrow('ArrowDown', 1, true),
      ArrowRight: arrow('ArrowRight', 1, false),
      ArrowUp: arrow('ArrowUp', -1, true),
      ArrowLeft: arrow('ArrowLeft', -1, false),
    }
  },
}).configure({ lowlight: highlighter })

/** The language as the header names it: the picker's label, or the fence's word as written. */
function languageLabel(info: string | null): string {
  return entryOf(info)?.label ?? (info ?? '').trim().split(/\s+/)[0] ?? ''
}

function CodeBlockView(props: ReactNodeViewProps) {
  const { node, editor, getPos, updateAttributes } = props
  const info = (node.attrs.language as string | null) ?? null
  const label = languageLabel(info)

  // Back into the code: where the cursor was if it was in this block, else at its start.
  const returnToCode = () => {
    const pos = getPos()
    const { from } = editor.state.selection
    if (typeof pos === 'number' && (from <= pos || from >= pos + node.nodeSize)) {
      editor.commands.focus(pos + 1)
    } else {
      editor.commands.focus()
    }
  }

  const header = (extra?: ReactNode, onPickerOpen?: (open: boolean) => void) => (
    <div className="code-block-header" contentEditable={false}>
      <LanguagePicker
        info={info}
        label={label || 'Plain text'}
        onOpenChange={onPickerOpen}
        onChoose={language => {
          const next = withLanguage(info, language)
          // Choosing the language it already has is not an edit.
          if ((next ?? '') !== (info ?? '')) updateAttributes({ language: next })
          returnToCode()
        }}
        onCancel={returnToCode}
      />
      <span className="code-block-actions">
        <button
          type="button"
          className="code-block-copy"
          onMouseDown={event => event.preventDefault()}
          onClick={() => copyText(node.textContent)}
        >
          Copy
        </button>
        {extra}
      </span>
    </div>
  )

  // Mermaid draws its diagram; choosing another language turns it back into code.
  if (isDiagram(info)) return <DiagramView {...props} header={header} />

  return (
    <NodeViewWrapper className="code-block">
      {editor.isEditable
        ? header()
        : // Read-only (the print view): the language as text, nothing to click.
          label && (
            <div className="code-block-header" contentEditable={false}>
              <span className="code-block-language">{label}</span>
            </div>
          )}
      <pre>
        {/* Tiptap sets pre-wrap inline. Long lines scroll as in a plain <pre>; print wraps them. */}
        <NodeViewContent<'code'> as="code" style={{ whiteSpace: 'var(--code-wrap, pre)' }} />
      </pre>
    </NodeViewWrapper>
  )
}

type Option = { value: string | null; label: string }

const PLAIN: Option = { value: null, label: 'Plain text' }

/** The options for a filter: plain text first, then the languages, then what was typed. */
function optionsFor(query: string): Option[] {
  const q = query.trim().toLowerCase()
  const matches = (option: Option) =>
    !q || option.label.toLowerCase().includes(q) || (option.value ?? 'text').includes(q)
  const options = [PLAIN, ...LANGUAGES].filter(matches)
  // A language the list does not have, such as `zig`: one word, as the fence needs.
  const typed = q.split(/\s+/)[0] ?? ''
  if (typed && !entryOf(typed)) {
    options.push({ value: typed, label: `Use "${typed}"` })
  }
  return options
}

function LanguagePicker({
  info,
  label,
  onOpenChange,
  onChoose,
  onCancel,
}: {
  info: string | null
  label: string
  onOpenChange?: (open: boolean) => void
  onChoose: (language: string | null) => void
  onCancel: () => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [place, setPlace] = useState<React.CSSProperties>({})
  const button = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const id = useId()
  const options = useMemo(() => optionsFor(query), [query])
  // Told in the same handler that opens or closes the list, so a diagram keeps its header
  // while the filter, not the editor, has the focus.
  const openChange = useRef(onOpenChange)
  openChange.current = onOpenChange
  const setShown = (shown: boolean) => {
    setOpen(shown)
    openChange.current?.(shown)
  }

  const show = () => {
    const rect = button.current?.getBoundingClientRect()
    if (!rect) return
    // Like the slash menu: below the button, or above it when there is no room below.
    setPlace(
      rect.bottom + 320 < window.innerHeight
        ? { left: rect.left, top: rect.bottom + 4 }
        : { left: rect.left, bottom: window.innerHeight - rect.top + 4 },
    )
    const current = entryOf(info)?.value ?? (languageOf(info) ? undefined : null)
    setQuery('')
    setIndex(
      Math.max(
        0,
        optionsFor('').findIndex(option => option.value === current),
      ),
    )
    setShown(true)
  }

  const close = () => setShown(false)
  const choose = (option: Option | undefined) => {
    if (!option) return
    close()
    onChoose(option.value)
  }
  const cancel = () => {
    close()
    onCancel()
  }

  // A click elsewhere, scrolling the page or resizing the window closes the list.
  useEffect(() => {
    if (!open) return
    const hide = () => {
      setOpen(false)
      openChange.current?.(false)
    }
    const outside = (event: Event) => {
      const target = event.target as globalThis.Node
      if (!popover.current?.contains(target) && !button.current?.contains(target)) hide()
    }
    document.addEventListener('mousedown', outside, true)
    window.addEventListener('scroll', outside, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('mousedown', outside, true)
      window.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', hide)
    }
  }, [open])

  useLayoutEffect(() => {
    if (open)
      popover.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  })

  return (
    <>
      <button
        type="button"
        ref={button}
        className="code-block-language"
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Language"
        onMouseDown={event => event.preventDefault()}
        onClick={() => (open ? close() : show())}
      >
        {label}
        <svg viewBox="0 0 10 6" width="8" height="5" aria-hidden="true">
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open &&
        createPortal(
          <div className="slash-menu language-menu" style={place} ref={popover}>
            <input
              // biome-ignore lint/a11y/noAutofocus: opened on purpose to type a language
              autoFocus
              role="combobox"
              aria-label="Language"
              aria-expanded="true"
              aria-controls={`${id}-list`}
              aria-activedescendant={options[index] ? `${id}-${index}` : undefined}
              placeholder="Language…"
              value={query}
              onChange={event => {
                setQuery(event.target.value)
                setIndex(0)
              }}
              onKeyDown={event => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  const step = event.key === 'ArrowDown' ? 1 : -1
                  setIndex(i => (options.length ? (i + step + options.length) % options.length : 0))
                } else if (event.key === 'Enter') {
                  choose(options[index])
                } else if (event.key === 'Escape') {
                  cancel()
                } else if (event.key === 'Tab') {
                  close()
                  return
                } else {
                  return
                }
                event.preventDefault()
                event.stopPropagation()
              }}
            />
            <div id={`${id}-list`} role="listbox" aria-label="Languages">
              {options.map((option, i) => (
                <div
                  key={option.value ?? ''}
                  id={`${id}-${i}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === index}
                  className="slash-item"
                  onMouseMove={() => i !== index && setIndex(i)}
                  onMouseDown={event => {
                    event.preventDefault()
                    choose(option)
                  }}
                >
                  <span className="slash-title">{option.label}</span>
                </div>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
