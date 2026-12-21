/**
 * The table of contents block as the browser draws it: the page's headings, kept current while
 * you type. A click scrolls to the heading. The view only reads the document, it never changes
 * it: the node stays `[TOC]` however the headings change.
 */

import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react'
import { scrollToHeading, useHeadings } from './headings.ts'

export function TableOfContentsView({ editor }: ReactNodeViewProps) {
  const list = useHeadings(editor)
  // On paper the entries are plain text, and an empty list is nothing at all. A page you can
  // only read is not editable either, but its entries still jump to their heading.
  const onPaper = !!editor.view.dom.closest('.print')
  if (onPaper && !list.length) {
    return <NodeViewWrapper className="toc" contentEditable={false} hidden />
  }
  const top = Math.min(...list.map(h => h.level))
  return (
    <NodeViewWrapper className="toc" contentEditable={false}>
      <nav aria-label="Table of contents">
        {list.length ? (
          <ul>
            {list.map(heading => (
              <li key={heading.pos} style={{ paddingLeft: `${(heading.level - top) * 1.25}em` }}>
                {onPaper ? (
                  <span>{heading.text}</span>
                ) : (
                  <button type="button" onClick={() => scrollToHeading(editor, heading.pos)}>
                    {heading.text}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="toc-empty">Headings you add show up here.</p>
        )}
      </nav>
    </NodeViewWrapper>
  )
}
