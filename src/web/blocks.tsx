/**
 * The shared schema with its browser rendering: highlighted code, diagrams and the table of
 * contents. The editor and the print view both use this list, so a page looks the same
 * in both. Parsing and serializing stay in src/shared.
 */

import type { AnyExtension, Node } from '@tiptap/core'
import { ReactNodeViewRenderer } from '@tiptap/react'
import { markdownExtensions } from '../shared/markdown.ts'
import { HighlightedCodeBlock } from './CodeBlock.tsx'
import { TableOfContentsView } from './TableOfContents.tsx'

// Replaced by name: a second `codeBlock` next to the shared one would register the node twice.
export const renderExtensions: AnyExtension[] = markdownExtensions.map(extension => {
  if (extension.name === 'codeBlock') return HighlightedCodeBlock
  if (extension.name === 'tableOfContents') {
    return (extension as Node).extend({
      addNodeView: () => ReactNodeViewRenderer(TableOfContentsView),
    })
  }
  return extension
})
