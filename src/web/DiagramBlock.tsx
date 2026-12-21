/**
 * A code block in the language `mermaid`, drawn as its diagram. The block stays an ordinary
 * fence; only the view differs. With the cursor inside, the source shows above a live preview.
 */

import type { Editor } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'
import {
  NodeViewContent,
  NodeViewWrapper,
  type ReactNodeViewProps,
  useEditorState,
} from '@tiptap/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { type Diagram, DiagramError, drawDiagram } from './diagram.ts'
import { languageOf } from './highlight.ts'
import { useResolvedTheme } from './theme.ts'
import { Modal } from './ui.tsx'

/** Wait after the last keystroke before drawing again. */
const DRAW_DELAY_MS = 300

export const isDiagram = (info: unknown) => languageOf(info as string | null) === 'mermaid'

/**
 * Puts the cursor after the block at `pos`. Adds a paragraph when nothing follows it, or when
 * another diagram does: the cursor would open that one's source instead.
 */
export function leaveBlock(editor: Editor, pos: number): boolean {
  const node = editor.state.doc.nodeAt(pos)
  if (!node) return false
  const after = pos + node.nodeSize
  return editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      const next = tr.doc.resolve(after).nodeAfter
      if (!next || (next.type.name === 'codeBlock' && isDiagram(next.attrs.language))) {
        tr.insert(after, state.schema.nodes.paragraph!.create())
      }
      tr.setSelection(Selection.near(tr.doc.resolve(after), 1)).scrollIntoView()
      return true
    })
    .run()
}

/** Escape in a diagram's source: back to the page, the diagram drawn. */
export function leaveDiagram(editor: Editor): boolean {
  const { $from } = editor.state.selection
  const block = $from.parent
  if (block.type.name !== 'codeBlock' || !isDiagram(block.attrs.language)) return false
  return leaveBlock(editor, $from.before())
}

/**
 * Arrow keys into a diagram next to the cursor. Its source is hidden, so the browser would move
 * the caret past it. `dir` is 1 for down and right, -1 for up and left.
 */
export function enterDiagram(editor: Editor, dir: 1 | -1, vertical: boolean): boolean {
  const { selection, doc } = editor.state
  const { $head } = selection
  if (!selection.empty || !$head.parent.isTextblock || $head.depth === 0) return false
  const atEdge = vertical
    ? editor.view.endOfTextblock(dir > 0 ? 'down' : 'up')
    : $head.parentOffset === (dir > 0 ? $head.parent.content.size : 0)
  if (!atEdge) return false
  const $edge = doc.resolve(dir > 0 ? $head.after() : $head.before())
  const block = dir > 0 ? $edge.nodeAfter : $edge.nodeBefore
  if (block?.type.name !== 'codeBlock' || !isDiagram(block.attrs.language)) return false
  // Into the source: its start going down, its end going up.
  return editor.commands.setTextSelection(dir > 0 ? $edge.pos + 1 : $edge.pos - 1)
}

type Props = ReactNodeViewProps & {
  /** The code block's header (language picker, Copy) with `extra` at its end. */
  header: (extra: ReactNode, onPickerOpen: (open: boolean) => void) => ReactNode
}

export function DiagramView({ node, editor, getPos, header }: Props) {
  const source = node.textContent
  const theme = useResolvedTheme()
  const editable = editor.isEditable
  // While the language list is open, the editor has lost the focus to its filter.
  const [picking, setPicking] = useState(false)
  const [enlarged, setEnlarged] = useState(false)

  // One rule opens the source: the editor has the focus and the selection is inside the block.
  // Focus and blur are transactions as well (Tiptap's FocusEvents), so this sees them.
  const inside = useEditorState({
    editor,
    selector: ({ editor }) => {
      const pos = getPos()
      const { from, to } = editor.state.selection
      return typeof pos === 'number' && editor.isFocused && from > pos && to < pos + node.nodeSize
    },
  })
  const editing = editable && (inside || picking)

  const { diagram, error, busy } = useDiagram(source, theme)
  const empty = !source.trim()

  // A click on the diagram puts the cursor into the source. A native listener, because
  // ProseMirror handles the mousedown before React would see it. All of it happens before the
  // listener returns, so a key pressed right after the click lands in the source: Tiptap's
  // focus() waits for the next frame, and React would show the source only after the event.
  const figure = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = figure.current
    if (!element || !editable) return
    const down = (event: MouseEvent) => {
      if ((event.target as Element).closest('button') || event.button !== 0) return
      event.preventDefault()
      const pos = getPos()
      const { from, to } = editor.state.selection
      if (typeof pos !== 'number') return
      const end = pos + editor.state.doc.nodeAt(pos)!.nodeSize
      if (editor.isFocused && from > pos && to < end) return
      flushSync(() => {
        editor.commands.setTextSelection(pos + 1)
        editor.view.focus()
      })
    }
    element.addEventListener('mousedown', down)
    return () => element.removeEventListener('mousedown', down)
  }, [editor, getPos, editable])

  const done = () => {
    const pos = getPos()
    if (typeof pos === 'number') leaveBlock(editor, pos)
  }

  // Read-only (print): the drawing, or the source when it cannot be drawn.
  const showSource = editing || (!editable && !!error && !diagram)
  const alt = diagram
    ? `Diagram: ${diagram.type}. ${source.slice(0, 200)}${source.length > 200 ? '…' : ''}`
    : ''

  return (
    <NodeViewWrapper
      className={`code-block diagram-block${showSource ? ' editing' : ''}`}
      aria-busy={busy}
    >
      {editing &&
        header(
          <button
            type="button"
            className="diagram-done"
            onMouseDown={event => event.preventDefault()}
            onClick={done}
          >
            Done
          </button>,
          setPicking,
        )}
      {/* Always in the page, since ProseMirror writes into it; hidden by CSS when not editing. */}
      <pre>
        <NodeViewContent<'code'> as="code" style={{ whiteSpace: 'var(--code-wrap, pre)' }} />
      </pre>
      {(editable || !showSource) && (
        <div
          ref={figure}
          className="diagram"
          contentEditable={false}
          title={editable && !editing ? 'Click to edit' : undefined}
        >
          {empty ? (
            // Nothing on paper for an empty diagram.
            editable && <div className="diagram-placeholder">Empty diagram</div>
          ) : diagram ? (
            <div className={`diagram-image${error ? ' stale' : ''}`}>
              <img src={diagram.src} width={diagram.width} height={diagram.height} alt={alt} />
              {editable && (
                <button
                  type="button"
                  className="diagram-enlarge"
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => setEnlarged(true)}
                >
                  Enlarge
                </button>
              )}
            </div>
          ) : (
            // Holds the place while drawing, so the page does not jump.
            <div className="diagram-placeholder">{busy ? 'Drawing…' : 'No diagram'}</div>
          )}
          {error && !empty && (
            // Polite: while typing, the source is often broken for a moment.
            <div className="diagram-error" aria-live="polite">
              {error}
            </div>
          )}
        </div>
      )}
      {!editable && showSource && error && (
        <div className="diagram-error">This diagram could not be drawn: {error}</div>
      )}
      {enlarged &&
        diagram &&
        // Outside the editor's DOM, so ProseMirror never sees the dialog's clicks and keys.
        createPortal(
          <Modal label="Diagram" className="diagram-modal" onClose={() => setEnlarged(false)}>
            <div className="diagram-modal-body">
              <img src={diagram.src} width={diagram.width} height={diagram.height} alt={alt} />
            </div>
            <div className="actions">
              <button type="button" className="button" onClick={() => setEnlarged(false)}>
                Close
              </button>
            </div>
          </Modal>,
          document.body,
        )}
    </NodeViewWrapper>
  )
}

/**
 * Draws `source`: right away at first and when the theme changes, 300 ms after the last edit
 * otherwise. Keeps the last good drawing next to an error. `busy` until the first drawing
 * succeeds or fails (the print view waits for it).
 */
function useDiagram(source: string, theme: 'light' | 'dark') {
  const [diagram, setDiagram] = useState<Diagram | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(() => !!source.trim())
  const drawnSource = useRef<string | null>(null)

  useEffect(() => {
    if (!source.trim()) {
      setError(null)
      setBusy(false)
      return
    }
    let live = true
    const draw = () =>
      drawDiagram(source, theme).then(
        result => {
          if (!live) return
          setDiagram(result)
          setError(null)
          setBusy(false)
        },
        (reason: unknown) => {
          if (!live) return
          setError(reason instanceof DiagramError ? reason.message : 'The diagram failed.')
          if (!(reason instanceof DiagramError)) console.error(reason)
          setBusy(false)
        },
      )
    // Only an edit waits; the first drawing and a theme change do not.
    const edited = drawnSource.current !== null && drawnSource.current !== source
    drawnSource.current = source
    const timer = setTimeout(draw, edited ? DRAW_DELAY_MS : 0)
    return () => {
      // A newer request, or the view is gone: whatever comes back now is ignored.
      live = false
      clearTimeout(timer)
    }
  }, [source, theme])

  return { diagram, error, busy }
}
