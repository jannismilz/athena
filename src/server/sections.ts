/**
 * Headings and sections of a Markdown page, for the MCP tools.
 *
 * Plain line scanning instead of a full parse: the stored Markdown is already
 * normalized, so ATX headings (`## Title`) are the only kind left. The one
 * trap is a `#` line inside a fenced code block, such as a shell comment,
 * which v1 mistook for a heading. Fences are tracked here for that reason.
 */

export type Heading = { level: number; text: string }

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
const FENCE = /^ {0,3}(`{3,}|~{3,})/

/**
 * For each line, the heading it is, or null. A fence closes with the same
 * character, at least as many times, and nothing else on the line.
 */
function scanHeadings(lines: string[]): Array<Heading | null> {
  let fence: string | null = null
  return lines.map(line => {
    const marker = FENCE.exec(line)?.[1]
    if (fence) {
      if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        !line.trim().slice(marker.length).trim()
      ) {
        fence = null
      }
      return null
    }
    if (marker) {
      fence = marker
      return null
    }
    const match = HEADING.exec(line)
    if (!match) return null
    return { level: match[1]!.length, text: (match[2] ?? '').trim() }
  })
}

/** The outline of a page, top to bottom. Headings in code blocks are not headings. */
export function headingTree(markdown: string): Heading[] {
  return scanHeadings(markdown.split('\n')).filter((h): h is Heading => h !== null && !!h.text)
}

/** `## Setup ` and `setup` name the same heading. */
function headingKey(text: string): string {
  return text
    .replace(/^#+\s*/, '')
    .trim()
    .toLowerCase()
}

/**
 * Add text at the end of the section under `heading` (matched case-insensitively,
 * at any level, first match wins). The section runs to the next heading of the
 * same or a higher level, so the text goes after its own subsections. A missing
 * heading is added at the end of the page at `level`.
 *
 * This exists so an AI adding one fact sends only that fact, instead of
 * rewriting the page and risking the rest of it.
 */
export function appendToSection(
  markdown: string,
  heading: string,
  addition: string,
  level = 2,
): { markdown: string; createdHeading: boolean } {
  const text = markdown.replace(/\r\n?/g, '\n')
  const body = addition.replace(/\r\n?/g, '\n').trim()
  const wanted = headingKey(heading)
  const lines = text.split('\n')
  const headings = scanHeadings(lines)

  const start = headings.findIndex(h => h !== null && headingKey(h.text) === wanted)
  if (start === -1) {
    const hashes = '#'.repeat(Math.min(Math.max(Math.trunc(level), 1), 6))
    const title = heading.replace(/^#+\s*/, '').trim()
    const before = text.trim() ? `${text.trimEnd()}\n\n` : ''
    return { markdown: `${before}${hashes} ${title}\n\n${body}\n`, createdHeading: true }
  }

  const startLevel = headings[start]!.level
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const h = headings[i]
    if (h && h.level <= startLevel) {
      end = i
      break
    }
  }

  // Trailing blank lines of the section move below the addition.
  let last = end
  while (last > start + 1 && !lines[last - 1]!.trim()) last--
  const merged = [...lines.slice(0, last), '', ...body.split('\n')]
  const rest = lines.slice(end)
  const result = rest.length ? [...merged, '', ...rest] : merged
  return { markdown: `${result.join('\n').trimEnd()}\n`, createdHeading: false }
}
