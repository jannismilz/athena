/**
 * Splitting a page into passages for the vector index.
 *
 * Passages are cut at headings rather than at a fixed size, so each one knows
 * where it sits in the page (`Servers > Network > DNS`). That breadcrumb goes
 * into the embedded text and comes back with search hits.
 */

export type Chunk = {
  index: number
  /** Breadcrumb, outermost first, starting with the page title. */
  headings: string[]
  content: string
}

/** Small enough for e5's 512 token window, large enough to keep a thought together. */
export const MAX_CHUNK_CHARS = 1200

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
/** The table of contents marker: the page shows a list of its headings there, not content. */
const TOC = /^ {0,3}\[TOC\][ \t]*$/

export function chunkMarkdown(
  markdown: string,
  title: string,
  maxChars = MAX_CHUNK_CHARS,
): Chunk[] {
  const sections: Array<{ headings: string[]; body: string }> = []
  const open: Array<{ level: number; text: string }> = []
  let buffer: string[] = []
  // A `#` line inside a code block is code, often a shell comment, never a heading.
  let fence: string | null = null

  const flush = () => {
    const body = buffer.join('\n').trim()
    buffer = []
    if (body) sections.push({ headings: [title, ...open.map(h => h.text)], body })
  }

  for (const line of markdown.split('\n')) {
    if (fence) {
      const close = FENCE_CLOSE.exec(line)?.[1]
      // CommonMark: the closing fence uses the same character and is at least as long.
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = null
      buffer.push(line)
      continue
    }
    const opening = FENCE_OPEN.exec(line)?.[1]
    if (opening) {
      fence = opening
      buffer.push(line)
      continue
    }
    if (TOC.test(line)) continue
    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      const level = heading[1]!.length
      while (open.length && open[open.length - 1]!.level >= level) open.pop()
      open.push({ level, text: heading[2]!.trim() })
      continue
    }
    buffer.push(line)
  }
  flush()

  const chunks: Chunk[] = []
  for (const { headings, body } of sections) {
    for (const content of splitLong(body, maxChars)) {
      chunks.push({ index: chunks.length, headings, content })
    }
  }
  return chunks
}

/** What gets embedded: the breadcrumb gives a short passage the context it lacks on its own. */
export function passageText(chunk: Chunk): string {
  return `${chunk.headings.join(' > ')}\n\n${chunk.content}`
}

/** Split on paragraphs; cut inside one only when a single paragraph is too long. */
function splitLong(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text]
  const parts: string[] = []
  let current = ''
  for (const paragraph of text.split(/\n{2,}/)) {
    if (current && current.length + 2 + paragraph.length > maxChars) {
      parts.push(current)
      current = ''
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph
    while (current.length > maxChars) {
      const space = current.lastIndexOf(' ', maxChars)
      const cut = space > maxChars / 2 ? space : maxChars
      parts.push(current.slice(0, cut).trim())
      current = current.slice(cut).trim()
    }
  }
  if (current) parts.push(current)
  return parts.filter(Boolean)
}
