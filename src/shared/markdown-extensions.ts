/**
 * The document schema shared by the editor and the server, with the Markdown fixes Athena needs.
 *
 * Everything here is plain Tiptap extensions: no React, and no DOM access at import time.
 */

import {
  type AnyExtension,
  flattenExtensions,
  type JSONContent,
  Mark,
  type MarkdownParseHelpers,
  type MarkdownRendererHelpers,
  type MarkdownToken,
  type MarkdownTokenizer,
  Node,
  type RenderContext,
} from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { renderTableToMarkdown, Table, TableKit } from '@tiptap/extension-table'
import StarterKit from '@tiptap/starter-kit'
import { escapeLineStarts } from './markdown-escape.ts'

/**
 * A Markdown HTML block, kept verbatim. The editor shows its source as text and never renders
 * it as live HTML.
 */
export const RawHtml = Node.create({
  name: 'rawHtml',
  group: 'block',
  atom: true,
  addAttributes() {
    return { source: { default: '' } }
  },
  parseHTML() {
    // The rule priority (not the extension's, which would make this the schema's default block)
    // wins over the code block's `pre` rule when HTML is pasted.
    return [
      {
        tag: 'pre[data-raw-html]',
        priority: 60,
        getAttrs: element => ({ source: element.textContent }),
      },
    ]
  },
  renderHTML({ node }) {
    return ['pre', { 'data-raw-html': '' }, node.attrs.source]
  },
  markdownTokenName: 'html',
  parseMarkdown: (token, h) =>
    token.block ? h.createNode('rawHtml', { source: rawSource(token) }) : [],
  renderMarkdown: node => node.attrs?.source ?? '',
})

/**
 * Markdown the editor has no node for, kept verbatim: footnote definitions (`[^1]: text`) and
 * link reference definitions (`[label]: https://…`). marked would otherwise turn the latter into
 * invisible link targets and drop them, and treat the former as text that gets escaped.
 */
export const RawMarkdown = Node.create({
  name: 'rawMarkdown',
  group: 'block',
  atom: true,
  addAttributes() {
    return { source: { default: '' } }
  },
  parseHTML() {
    return [
      { tag: 'pre[data-raw-markdown]', getAttrs: element => ({ source: element.textContent }) },
    ]
  },
  renderHTML({ node }) {
    return ['pre', { 'data-raw-markdown': '' }, node.attrs.source]
  },
  markdownTokenName: 'rawMarkdown',
  parseMarkdown: (token, h) => h.createNode('rawMarkdown', { source: rawSource(token) }),
  renderMarkdown: node => node.attrs?.source ?? '',
  markdownTokenizer: {
    name: 'rawMarkdown',
    level: 'block',
    // Never cut a paragraph short: like in CommonMark, a definition cannot interrupt one.
    start: () => -1,
    tokenize: src => {
      const raw = matchDefinitions(src)
      return raw ? { type: 'rawMarkdown', raw, text: raw } : undefined
    },
  },
})

const LINK_DEFINITION =
  /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(?:<[^>\n]*>|\S+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*(?:\n|$)/
const FOOTNOTE_DEFINITION = /^ {0,3}\[\^[^\]\s]+\]:/

/** Matches a run of definitions at the start of `src`, so a list of them stays one block. */
function matchDefinitions(src: string): string | undefined {
  let rest = src
  let raw = ''
  for (;;) {
    const link = LINK_DEFINITION.exec(rest)
    if (link) {
      raw += link[0]
      rest = rest.slice(link[0].length)
      continue
    }
    if (FOOTNOTE_DEFINITION.test(rest)) {
      const footnote = matchFootnote(rest)
      raw += footnote
      rest = rest.slice(footnote.length)
      continue
    }
    return raw || undefined
  }
}

/**
 * A footnote runs until a blank line, except that indented lines after a blank line still belong
 * to it (a footnote with several paragraphs). It ends before the next definition.
 */
function matchFootnote(src: string): string {
  const lines = src.split('\n')
  let end = 1
  while (end < lines.length) {
    const line = lines[end] as string
    if (line.trim() === '') {
      let next = end
      while (next < lines.length && (lines[next] as string).trim() === '') next += 1
      if (next < lines.length && /^(?: {2,}|\t)/.test(lines[next] as string)) {
        end = next + 1
        continue
      }
      break
    }
    if (FOOTNOTE_DEFINITION.test(line) || LINK_DEFINITION.test(line)) {
      break
    }
    end += 1
  }
  const taken = lines.slice(0, end).join('\n')
  return end < lines.length ? `${taken}\n` : taken
}

/**
 * Inline Markdown kept verbatim: inline HTML (`<span>…</span>`, `<br>`) and footnote references
 * (`[^1]`). As a mark, its text stays editable in the editor and is never escaped.
 */
export const RawInline = Mark.create({
  name: 'rawInline',
  code: true,
  inclusive: false,
  parseHTML() {
    // Wins over the code mark's `code` rule.
    return [{ tag: 'code[data-raw-inline]', priority: 60 }]
  },
  renderHTML() {
    return ['code', { 'data-raw-inline': '' }, 0]
  },
  markdownTokenName: 'footnoteReference',
  parseMarkdown: (token, h) => h.applyMark('rawInline', [{ type: 'text', text: token.raw ?? '' }]),
  renderMarkdown: (node, h) => h.renderChildren(node),
  markdownTokenizer: {
    name: 'footnoteReference',
    level: 'inline',
    start: src => src.indexOf('[^'),
    tokenize: src => {
      const match = /^\[\^[^\]\s]+\]/.exec(src)
      return match ? { type: 'footnoteReference', raw: match[0], text: match[0] } : undefined
    },
  },
})

/**
 * A table of contents, stored as `[TOC]` on a line of its own. The list is built from the headings
 * when the page is shown, so editing a heading never changes this block.
 */
export const TableOfContents = Node.create({
  name: 'tableOfContents',
  group: 'block',
  atom: true,
  parseHTML() {
    return [{ tag: 'nav[data-toc]' }]
  },
  renderHTML() {
    return ['nav', { 'data-toc': '' }]
  },
  markdownTokenName: 'tableOfContents',
  markdownTokenizer: {
    name: 'tableOfContents',
    level: 'block',
    // Never interrupts a paragraph: only a block of its own counts.
    start: () => -1,
    tokenize: (src: string) => {
      // Upper case only, so a sentence with `[toc]` stays text.
      const match = /^ {0,3}\[TOC\][ \t]*(?:\n|$)/.exec(src)
      return match ? { type: 'tableOfContents', raw: match[0] } : undefined
    },
  },
  parseMarkdown: (_token, h) => h.createNode('tableOfContents'),
  renderMarkdown: () => '[TOC]',
})

/** The text of a raw block token without the blank lines marked appends to it. */
function rawSource(token: MarkdownToken): string {
  return (token.raw ?? token.text ?? '').replace(/\s+$/, '')
}

/** The longest run of `char` at the start of any line of `text`. */
function longestFenceRun(text: string, char: '`' | '~'): number {
  const pattern = char === '`' ? /^ {0,3}(`+)/gm : /^ {0,3}(~+)/gm
  let longest = 0
  for (const match of text.matchAll(pattern)) {
    longest = Math.max(longest, (match[1] as string).length)
  }
  return longest
}

/** A fence longer than any fence inside `text`, so nested fences cannot close it. */
export function fenceFor(text: string, char: '`' | '~' = '`'): string {
  return char.repeat(Math.max(3, longestFenceRun(text, char) + 1))
}

/** Wraps a link or image destination in `<…>` when it would otherwise break the syntax. */
function destination(href: string): string {
  let depth = 0
  for (const c of href) {
    depth += c === '(' ? 1 : c === ')' ? -1 : 0
    if (depth < 0) break
  }
  if (href === '' || (!/[\s<>]/.test(href) && depth === 0)) {
    return href
  }
  return `<${href.replace(/[<>]/g, c => (c === '<' ? '%3C' : '%3E'))}>`
}

function titlePart(title: unknown): string {
  return typeof title === 'string' && title ? ` "${title.replace(/(["\\])/g, '\\$1')}"` : ''
}

/**
 * Whether a link with this text was an autolink: `<https://x>` and `<a@b.c>` give 'angle',
 * a bare `www.x.org` gives 'www'.
 */
export function autolinkForm(href: string, text: string): 'angle' | 'www' | undefined {
  if (!text || /[\s<>]/.test(href)) return undefined
  if (/^[a-z][a-z0-9+.-]{1,31}:/i.test(href) && (text === href || `mailto:${text}` === href)) {
    return 'angle'
  }
  if (/^www\./i.test(text) && `http://${text}` === href) return 'www'
  return undefined
}

// The configured StarterKit parts, so we can extend the ones we change without depending on
// their packages directly (they come with the kit).
const kitParts = flattenExtensions([StarterKit])
function fromKit(name: string): AnyExtension {
  const extension = kitParts.find(part => part.name === name)
  if (!extension) throw new Error(`StarterKit has no ${name} extension`)
  return extension
}

const Document = fromKit('doc').extend({
  // Skip blocks that render to nothing (an empty heading), which left extra blank lines.
  renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) =>
    (node.content ?? [])
      .map((child, index) => h.renderChild?.(child, index) ?? h.renderChildren([child]))
      .filter(block => block.trim() !== '')
      .join('\n\n'),
})

const Paragraph = fromKit('paragraph').extend({
  // Images are inline, so a paragraph with only an image stays a paragraph (Tiptap unwraps it,
  // which put an inline node directly into the document).
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => {
    const content = h.parseInline(token.tokens ?? [])
    const onlyNbsp = content.length === 1 && /^(?:&nbsp;|\u00A0)$/.test(content[0]?.text ?? '')
    return h.createNode('paragraph', undefined, onlyNbsp ? [] : content)
  },
  // Empty paragraphs are dropped before serializing, see `prepareForSerialize`.
  renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) =>
    node.content?.length ? escapeLineStarts(h.renderChildren(node.content)) : '',
})

const Heading = fromKit('heading').extend({
  renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) => {
    if (!node.content?.length) return ''
    const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1))
    // Line breaks are already spaces here, see `prepareTextblock`. A trailing ` ##` would be
    // read as the optional closing sequence and dropped.
    const text = h
      .renderChildren(node.content)
      .trim()
      .replace(/(^|[ \t])(#+)$/, '$1\\$2')
    return `${'#'.repeat(level)} ${text}`
  },
})

const CodeBlock = fromKit('codeBlock').extend({
  // Tiptap drops fences indented by one to three spaces (it checks that the raw token starts
  // with the fence), and with them the code.
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) =>
    h.createNode(
      'codeBlock',
      { language: token.lang || null },
      token.text ? [h.createTextNode(token.text)] : [],
    ),
  // A fence longer than any fence inside, so a ```` block can show ``` examples.
  renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) => {
    const code = node.content ? h.renderChildren(node.content) : ''
    // marked reads backslash escapes in the info string, so a literal backslash needs one too.
    const language = String(node.attrs?.language ?? '').replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
    // A backtick fence cannot have backticks in its info string, a tilde fence can.
    const fence = language.includes('`') ? fenceFor(code, '~') : fenceFor(code)
    return `${fence}${language}\n${code}${code ? '\n' : ''}${fence}`
  },
})

const ListItem = fromKit('listItem').extend({
  renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers, ctx: RenderContext) {
    const markdown = this.parent?.(node, h, ctx) ?? ''
    // marked reads `- ` with a trailing space as text, but `-` alone as an empty list item.
    if (/^\S+ (?:\n|$)/.test(markdown)) {
      return markdown.replace(' ', '')
    }
    // Tiptap leaves later lines of the item's first paragraph unindented (lazy continuation),
    // which its own list parser then sometimes reads as a new paragraph. Indent them.
    const first = node.content?.[0]
    const lines = first?.type === 'paragraph' ? h.renderChildren([first]).split('\n').length : 1
    const width = (/^\S+ /.exec(markdown)?.[0] ?? '').length
    return markdown
      .split('\n')
      .map((line, i) => (i > 0 && i < lines && line ? ' '.repeat(width) + line : line))
      .join('\n')
  },
})

// Tiptap's task list start() matches at offset 0 of whatever marked passes, and marked passes
// the paragraph text from its second character: `#- [ ] x` was cut into `#` and a task list.
// Like Tiptap's ordered list, rely on marked's own list interruption instead.
const MarkdownTaskList = TaskList.extend({
  markdownTokenizer: {
    ...(TaskList.config.markdownTokenizer as MarkdownTokenizer),
    start: () => -1,
  },
})

// Tiptap's own ordered list tokenizer strips one space too few from continuation lines
// (`1. ` is three wide), so a code block in an ordered list item gained a space on every round.
// We let marked parse ordered lists like bullet lists (CommonMark), so the tokenizer never
// matches, and parse the items like bullet list items (Tiptap's version skips inline Markdown
// for marked's tokens).
const OrderedList = fromKit('orderedList').extend({
  markdownTokenizer: {
    name: 'orderedList',
    level: 'block',
    start: () => -1,
    tokenize: () => undefined,
  },
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => {
    if (token.type !== 'list' || !token.ordered) return []
    const start = typeof token.start === 'number' ? token.start : 1
    return h.createNode(
      'orderedList',
      start === 1 ? undefined : { start },
      h.parseChildren(token.items ?? []),
    )
  },
})

// Code may share text with other marks, so `[`f()`](url)` and `**`x`**` keep their link or bold
// (Tiptap's code mark excludes all marks, which made such docs invalid for the editor).
const Code = fromKit('code').extend({ excludes: 'code' })

const HardBreak = fromKit('hardBreak').extend({
  // A backslash instead of two trailing spaces: visible, and editors do not strip it.
  renderMarkdown: () => '\\\n',
})

const Link = fromKit('link').extend({
  // Tiptap applies the link mark only to text, so a linked image (a badge) lost its link.
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => {
    const attrs = { href: token.href, title: token.title || null }
    const content = h
      .parseInline(token.tokens ?? [])
      .map(child =>
        child.type === 'text'
          ? child
          : { ...child, marks: [...(child.marks ?? []), { type: 'link', attrs }] },
      )
    return h.applyMark('link', content, attrs)
  },
  renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers, ctx: RenderContext) => {
    const href = String(node.attrs?.href ?? '')
    const text = typeof ctx?.meta?.markText === 'string' ? ctx.meta.markText : ''
    const children = h.renderChildren(node)
    // Keep autolinks short. Their text is not escaped, see `encodeTextForMarkdown`.
    const form = node.attrs?.title ? undefined : autolinkForm(href, text)
    if (form === 'angle') return `<${children}>`
    // A bare `www.` link ends wherever the parser decides (a following `\~` extends it), so it
    // gets the explicit form. The guard in `normalize` ignores the added `http://`.
    if (form === 'www') return `<http://${children}>`
    return `[${children}](${destination(href)}${titlePart(node.attrs?.title)})`
  },
})

/** Backslash escapes, which marked leaves in the alt text of an image. */
const BACKSLASH_ESCAPE = /\\([!-/:-@[-`{-~])/g

const InlineImage = Image.configure({ inline: true }).extend({
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) =>
    h.createNode('image', {
      src: token.href,
      title: token.title || null,
      alt: (token.text ?? '').replace(BACKSLASH_ESCAPE, '$1'),
    }),
  renderMarkdown: (node: JSONContent) => {
    const alt = String(node.attrs?.alt ?? '')
      .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
      .replace(/[[\]]/g, '\\$&')
    const image = `![${alt}](${destination(String(node.attrs?.src ?? ''))}${titlePart(node.attrs?.title)})`
    // Tiptap does not render marks on inline nodes, which would drop the link of a badge.
    const link = node.marks?.find(mark => mark.type === 'link')
    return link ? `[${image}](${destination(String(link.attrs?.href ?? ''))})` : image
  },
})

const MarkdownTable = Table.extend({
  renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) =>
    renderTableToMarkdown(node, h)
      // Tiptap wraps the table in line breaks, which added blank lines on every round.
      .trim()
      // Cells are one line, so Tiptap turns line breaks into `<br>`; our hard break is `\`+newline.
      .replace(/(?<!\\)((?:\\\\)*)\\<br>/g, '$1<br>'),
})

/** The document extensions (schema) shared by editor and server. */
export const markdownExtensions: AnyExtension[] = [
  StarterKit.configure({
    document: false,
    paragraph: false,
    heading: false,
    codeBlock: false,
    hardBreak: false,
    link: false,
    listItem: false,
    orderedList: false,
    code: false,
  }),
  Document,
  Paragraph,
  Heading,
  CodeBlock,
  HardBreak,
  Link,
  ListItem,
  OrderedList,
  Code,
  TableKit.configure({ table: false }),
  MarkdownTable,
  MarkdownTaskList,
  TaskItem.configure({ nested: true }),
  InlineImage,
  RawHtml,
  RawMarkdown,
  RawInline,
  TableOfContents,
]
