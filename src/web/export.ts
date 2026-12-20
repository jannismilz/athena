/** Export a page as a Markdown file, made in the browser from what is on screen. */

import type { JSONContent } from '@tiptap/core'
import { serialize } from '../shared/markdown.ts'

/** The page as a Markdown file: the title as a heading, then the text with full addresses. */
export function markdownFile(
  page: { title: string; slug: string },
  doc: JSONContent,
  origin: string,
): { name: string; text: string } {
  const title = page.title.trim() || 'Untitled'
  const body = serialize(withOrigin(doc, origin.replace(/\/+$/, '')))
  const text = `# ${title}\n\n${body}`.replace(/\n*$/, '\n')
  return { name: `${page.slug}.md`, text }
}

/**
 * A copy of the doc in which local addresses of images and links (`/files/…`, `/p/…`) carry the
 * origin, so they lead somewhere outside the wiki. Code is text, so it is never touched.
 */
function withOrigin(node: JSONContent, origin: string): JSONContent {
  const copy: JSONContent = { ...node }
  if (node.type === 'image' && node.attrs) {
    copy.attrs = { ...node.attrs, src: absolute(node.attrs.src, origin) }
  }
  if (node.marks) {
    copy.marks = node.marks.map(mark =>
      mark.type === 'link' && mark.attrs
        ? { ...mark, attrs: { ...mark.attrs, href: absolute(mark.attrs.href, origin) } }
        : mark,
    )
  }
  if (node.content) {
    copy.content = node.content.map(child => withOrigin(child, origin))
  }
  return copy
}

/** Prefixes the origin to an address that starts with a single `/`. */
function absolute(address: unknown, origin: string): unknown {
  return typeof address === 'string' && /^\/(?!\/)/.test(address) ? origin + address : address
}

/** Hands a text file to the browser as a download. */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.style.display = 'none'
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
