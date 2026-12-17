/**
 * The shared schema with its browser rendering: highlighted code, and later diagrams and the
 * table of contents. The editor and the print view both use this list, so a page looks the same
 * in both. Parsing and serializing stay in src/shared.
 */

import type { AnyExtension } from '@tiptap/core'
import { markdownExtensions } from '../shared/markdown.ts'
import { HighlightedCodeBlock } from './CodeBlock.tsx'

// Replaced by name: a second `codeBlock` next to the shared one would register the node twice.
export const renderExtensions: AnyExtension[] = markdownExtensions.map(extension => {
  if (extension.name === 'codeBlock') return HighlightedCodeBlock
  return extension
})
