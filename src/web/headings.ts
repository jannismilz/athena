/**
 * The headings of a page, as the outline and the table of contents list them. Only headings
 * directly in the document count: one inside a quote or a list is not a section.
 */

import type { Editor } from '@tiptap/core'
import { useEffect, useState } from 'react'

export type Heading = { level: number; text: string; pos: number }

/** How long after the last change the list is rebuilt, so typing stays smooth. */
const DELAY_MS = 250

export function headings(editor: Editor): Heading[] {
  const list: Heading[] = []
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name === 'heading' && node.textContent.trim()) {
      list.push({ level: Number(node.attrs.level), text: node.textContent, pos: offset })
    }
  })
  return list
}

export function headingElement(editor: Editor, pos: number): HTMLElement | null {
  const dom = editor.view.nodeDOM(pos)
  return dom instanceof HTMLElement ? dom : null
}

export function scrollToHeading(editor: Editor, pos: number): void {
  headingElement(editor, pos)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** Positions count too: they move when you type above a heading, and clicks need them. */
function same(a: Heading[], b: Heading[]): boolean {
  return (
    a.length === b.length &&
    a.every((h, i) => h.level === b[i]?.level && h.text === b[i]?.text && h.pos === b[i]?.pos)
  )
}

/**
 * The headings, updated 250 ms after a change. The array stays the same while the headings do,
 * so typing in a paragraph does not redraw the list.
 */
export function useHeadings(editor: Editor): Heading[] {
  const [list, setList] = useState<Heading[]>(() => headings(editor))

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () =>
      setList(previous => {
        const next = headings(editor)
        return same(previous, next) ? previous : next
      })
    // Transactions rather than `update`: loading another version replaces the content without
    // an update event.
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return
      clearTimeout(timer)
      timer = setTimeout(refresh, DELAY_MS)
    }
    // A change between the first render and this effect would otherwise be missed.
    refresh()
    editor.on('transaction', onTransaction)
    return () => {
      clearTimeout(timer)
      editor.off('transaction', onTransaction)
    }
  }, [editor])

  return list
}
