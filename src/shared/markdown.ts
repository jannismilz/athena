/**
 * Markdown is the only stored page format. The editor and the server share this one parse and
 * one serialize function, and the server normalizes every write with them: an AI's `* item` is
 * stored as `- item`, and a later small edit in the editor shows up in the diff as only that edit.
 *
 * We use Tiptap's MarkdownManager headless (no DOM needed) and fix what does not round-trip:
 * see the extensions in `markdown-extensions.ts`, the escaping in `markdown-escape.ts`, and the
 * few manager methods replaced in `createManager` below.
 */

import { type AnyExtension, decodeHtmlEntities, type JSONContent } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { prepareForSerialize, repair } from './markdown-doc.ts'
import { escapeInline, paragraphHasTildeRisk } from './markdown-escape.ts'
import { autolinkForm, fenceFor, markdownExtensions } from './markdown-extensions.ts'

export { markdownExtensions }

/** Thrown by `normalize` when normalizing would change the words of a page, not just syntax. */
export class NormalizeError extends Error {
  override name = 'NormalizeError'
}

/** Markdown -> Tiptap JSON doc. */
export function parse(markdown: string): JSONContent {
  return parseSource(prepareSource(markdown))
}

/** Tiptap JSON doc -> Markdown, ending with exactly one newline (an empty doc gives ""). */
export function serialize(doc: JSONContent): string {
  const markdown = manager().serialize(prepareForSerialize(doc)).trim()
  // trim() only removes outer blank lines and spaces here: leading spaces of a first line are
  // never significant in our output (paragraphs drop them, code is fenced).
  return markdown ? `${markdown}\n` : ''
}

/**
 * serialize(parse(markdown)), but throws NormalizeError if that would change the text itself:
 * the sequence of words must stay the same, only the syntax around them may change.
 */
export function normalize(markdown: string): string {
  const source = prepareSource(markdown)
  const output = serialize(parseSource(source))
  const before = words(source)
  const after = words(output)
  const length = Math.max(before.length, after.length)
  for (let i = 0; i < length; i += 1) {
    if (before[i] !== after[i]) {
      throw new NormalizeError(
        `Normalizing the Markdown would change the text at word ${i + 1}: ` +
          `"${context(before, i)}" would become "${context(after, i)}"`,
      )
    }
  }
  return output
}

/** A few words around index `i`, for error messages. */
function context(list: string[], i: number): string {
  const start = Math.max(0, i - 3)
  return `${start > 0 ? '… ' : ''}${list.slice(start, i + 4).join(' ')}${i + 4 < list.length ? ' …' : ''}`
}

/**
 * The words of a page, for the guard in `normalize`. List markers, ordered-list numbers and task
 * checkboxes at line starts are not words (renumbering a list is fine), also when escaped (text
 * like `2024.` on its own line becomes `2024\.`), and neither are entities.
 */
function words(markdown: string): string[] {
  const text = markdown
    // Bare `www.` links are stored as `<http://www.…>`.
    .replace(/\bhttp:\/\/(?=www\.)/g, ' ')
    .replace(
      /^[ \t>]*(?:(?:\\?[-+*]|\d{1,9}\\?[.)])(?:[ \t]+|$))+(?:\\?\[[ xX]\](?:[ \t]+|$))?/gm,
      ' ',
    )
  // Escapes and entities may change form (`\&lt;` becomes `&amp;lt;`), so read them as the
  // parser does and drop the entities it leaves as they are (`&copy;`).
  const decoded = decodeHtmlEntities(text.replace(/\\([!-/:-@[-`{-~])/g, '$1'))
  return (
    decoded
      .replace(/&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/g, ' ')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}

/**
 * Steps before parsing: unify line endings, and turn front matter into a `yaml` code block.
 * The editor has no front matter node, and as a code block the YAML stays visible and editable.
 */
function prepareSource(markdown: string): string {
  const source = markdown.replace(/\r\n?/g, '\n')
  // The YAML must start right after the opening line and hold a `key:` line. Otherwise this is
  // a thematic break, and our own output (`---` followed by a blank line) would turn into front
  // matter on the next round.
  const frontMatter = /^---[ \t]*\n(\S[\s\S]*?\n)---[ \t]*(?:\n|$)/.exec(source)
  const yaml = frontMatter?.[1]
  if (!frontMatter || !yaml || !/^[^\s:#][^:\n]*:(?:[ \t]|$)/m.test(yaml)) {
    return source
  }
  const fence = fenceFor(yaml)
  return `${fence}yaml\n${yaml}${fence}\n${source.slice(frontMatter[0].length)}`
}

function parseSource(source: string): JSONContent {
  return repair(manager().parse(source))
}

/** The parts of MarkdownManager we replace. They are private there, so we set them per instance. */
type ManagerInternals = {
  encodeTextForMarkdown: (text: string, node: JSONContent, parent?: JSONContent) => string
  parseHTMLToken: (token: { raw?: string; text?: string; block?: boolean }) => JSONContent | null
  createImplicitEmptyParagraphsFromSpace: () => JSONContent[]
}

let instance: MarkdownManager | undefined

/** The manager is built once, on first use, so importing this module stays cheap. */
function manager(): MarkdownManager {
  instance ??= createManager(markdownExtensions)
  return instance
}

function createManager(extensions: AnyExtension[]): MarkdownManager {
  const created = new MarkdownManager({ extensions })
  const internals = created as unknown as ManagerInternals

  // Our own escaping, see markdown-escape.ts. Code, raw inline Markdown and autolinks are kept
  // as they are.
  internals.encodeTextForMarkdown = (text, node, parent) => {
    if (parent?.type === 'codeBlock') {
      return text
    }
    const marks = node.marks ?? []
    if (marks.some(mark => mark.type === 'code' || mark.type === 'rawInline')) {
      return text
    }
    const link = marks.find(mark => mark.type === 'link')
    if (link && !link.attrs?.title && autolinkForm(String(link.attrs?.href ?? ''), text)) {
      return text
    }
    return escapeInline(text, { inLink: !!link, tildes: paragraphHasTildeRisk(parent) })
  }

  // HTML never goes through the DOM: in the browser Tiptap would parse recognized tags into
  // nodes and marks, on the server keep them as text, so the two would disagree. Block HTML
  // becomes a raw block, inline HTML raw inline text.
  internals.parseHTMLToken = token => {
    const html = (token.raw ?? token.text ?? '').toString()
    if (!html.trim()) {
      return null
    }
    if (token.block) {
      return { type: 'rawHtml', attrs: { source: html.replace(/\s+$/, '') } }
    }
    return { type: 'text', text: html, marks: [{ type: 'rawInline' }] }
  }

  // Extra blank lines between blocks are not content: do not turn them into empty paragraphs.
  internals.createImplicitEmptyParagraphsFromSpace = () => []

  return created
}
