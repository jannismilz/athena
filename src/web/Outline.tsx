/** The page outline: its headings, kept current while you type. A click scrolls there. */

import type { Editor } from '@tiptap/core'
import { useEffect, useState } from 'react'

type Heading = { level: number; text: string; pos: number }

function headings(editor: Editor): Heading[] {
  const list: Heading[] = []
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name === 'heading' && node.textContent.trim()) {
      list.push({ level: Number(node.attrs.level), text: node.textContent, pos: offset })
    }
  })
  return list
}

function headingElement(editor: Editor, pos: number): HTMLElement | null {
  const dom = editor.view.nodeDOM(pos)
  return dom instanceof HTMLElement ? dom : null
}

export function Outline({ editor }: { editor: Editor }) {
  const [list, setList] = useState<Heading[]>(() => headings(editor))
  const [active, setActive] = useState<number | null>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = () => {
      clearTimeout(timer)
      timer = setTimeout(() => setList(headings(editor)), 250)
    }
    editor.on('update', update)
    return () => {
      clearTimeout(timer)
      editor.off('update', update)
    }
  }, [editor])

  // The heading you are reading: the last one above the upper fifth of the window.
  useEffect(() => {
    let frame = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let current: number | null = null
        for (const heading of list) {
          const element = headingElement(editor, heading.pos)
          if (element && element.getBoundingClientRect().top < window.innerHeight / 5) {
            current = heading.pos
          }
        }
        setActive(current)
      })
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
    }
  }, [editor, list])

  if (list.length < 2) return null
  const top = Math.min(...list.map(h => h.level))
  return (
    <nav className="outline" aria-label="Outline">
      <div className="outline-title">On this page</div>
      <ul>
        {list.map(heading => (
          <li key={heading.pos} style={{ paddingLeft: `${(heading.level - top) * 12}px` }}>
            <button
              type="button"
              className={heading.pos === active ? 'active' : ''}
              onClick={() =>
                headingElement(editor, heading.pos)?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'start',
                })
              }
            >
              {heading.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}
