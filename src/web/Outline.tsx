/** The page outline: its headings, kept current while you type. A click scrolls there. */

import type { Editor } from '@tiptap/core'
import { useEffect, useState } from 'react'
import { headingElement, scrollToHeading, useHeadings } from './headings.ts'

export function Outline({ editor }: { editor: Editor }) {
  const list = useHeadings(editor)
  const [active, setActive] = useState<number | null>(null)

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
              onClick={() => scrollToHeading(editor, heading.pos)}
            >
              {heading.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}
