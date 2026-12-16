/**
 * Clean-up passes on Tiptap JSON docs: `repair` after parsing (so the editor accepts the doc)
 * and `prepareForSerialize` before serializing (so the output reads back the same).
 */

import type { JSONContent } from '@tiptap/core'
import { autolinkForm } from './markdown-extensions.ts'

/** Node types whose content must start with a paragraph (`paragraph block*`). */
const NEEDS_LEADING_PARAGRAPH = new Set(['listItem', 'taskItem'])
/** Node types that hold blocks and must not be empty (`block+`). */
const NEEDS_CONTENT = new Set(['doc', 'blockquote', 'tableCell', 'tableHeader'])
const BLOCK_CONTAINERS = new Set([...NEEDS_LEADING_PARAGRAPH, ...NEEDS_CONTENT])
const INLINE = new Set(['text', 'hardBreak', 'image'])
const LISTS = new Set(['bulletList', 'orderedList', 'taskList'])
const LIST_ITEMS = new Set(['listItem', 'taskItem'])
const TEXTBLOCKS = new Set(['paragraph', 'heading'])

const isEmptyTextblock = (node: JSONContent) =>
  TEXTBLOCKS.has(node.type ?? '') && !node.content?.length

/**
 * Makes a parsed doc valid for the editor schema, for the few inputs where Tiptap's parser is
 * not: an empty list item (`1. `) without its paragraph, which the serializer also crashes on;
 * text directly in a list item; `~~a ~~b~~ c~~`, which puts the strike mark twice on the text.
 */
export function repair(node: JSONContent): JSONContent {
  const type = node.type ?? ''
  if (node.marks && new Set(node.marks.map(mark => mark.type)).size < node.marks.length) {
    const byType = new Map(node.marks.map(mark => [mark.type, mark]))
    return { ...node, marks: [...byType.values()] }
  }
  if (!BLOCK_CONTAINERS.has(type)) {
    return node.content ? { ...node, content: node.content.map(repair) } : node
  }
  // Wrap runs of inline nodes in paragraphs.
  const content: JSONContent[] = []
  let wrapper: JSONContent[] | undefined
  for (const child of (node.content ?? []).map(repair)) {
    if (!INLINE.has(child.type ?? '')) {
      content.push(child)
      wrapper = undefined
    } else if (wrapper) {
      wrapper.push(child)
    } else {
      wrapper = [child]
      content.push({ type: 'paragraph', content: wrapper })
    }
  }
  const needsParagraph =
    (NEEDS_LEADING_PARAGRAPH.has(type) && content[0]?.type !== 'paragraph') ||
    (NEEDS_CONTENT.has(type) && content.length === 0)
  return { ...node, content: needsParagraph ? [{ type: 'paragraph' }, ...content] : content }
}

/**
 * Removes what has no Markdown form, or would read back differently:
 * - empty paragraphs and headings (the editor creates them), except the leading paragraph a list
 *   item or table cell needs;
 * - list items without content, and lists and quotes left empty; an empty leading paragraph of
 *   a list item when a paragraph follows;
 * - the boundary between two lists of the same kind: in Markdown they read back as one list;
 * - in paragraphs and headings, see `prepareTextblock`.
 */
export function prepareForSerialize(node: JSONContent): JSONContent {
  if (!node.content) {
    return node
  }
  if (TEXTBLOCKS.has(node.type ?? '')) {
    return { ...node, content: prepareTextblock(node.content, node.type === 'heading') }
  }
  const content: JSONContent[] = []
  for (const [index, original] of node.content.entries()) {
    const child = prepareForSerialize(original)
    const type = child.type ?? ''
    const previous = content.at(-1)
    const keepEmpty =
      (index === 0 && NEEDS_LEADING_PARAGRAPH.has(node.type ?? '')) ||
      node.type === 'tableCell' ||
      node.type === 'tableHeader'
    const emptyItem =
      LIST_ITEMS.has(type) &&
      child.content?.length === 1 &&
      isEmptyTextblock(child.content[0] as JSONContent)
    const emptyContainer = (LISTS.has(type) || type === 'blockquote') && !child.content?.length
    if ((isEmptyTextblock(child) && !keepEmpty) || emptyItem || emptyContainer) {
      continue
    }
    if (previous && LISTS.has(type) && previous.type === type) {
      content[content.length - 1] = {
        ...previous,
        content: [...(previous.content ?? []), ...(child.content ?? [])],
      }
      continue
    }
    content.push(child)
  }
  // `-` followed by a blank line ends the item, so an item whose text is empty cannot have a
  // second paragraph: that paragraph moves up to the marker line.
  if (
    LIST_ITEMS.has(node.type ?? '') &&
    isEmptyTextblock(content[0] ?? {}) &&
    content[1]?.type === 'paragraph'
  ) {
    content.shift()
  }
  return { ...node, content }
}

/**
 * Prepares the inline content of a paragraph or heading:
 * - drops whitespace at line edges and hard breaks at the block edges. The parser drops the
 *   former, and reads a trailing `\` as a literal backslash. Escaping depends on neighbouring
 *   characters, so this must happen before escaping, not on the Markdown afterwards;
 * - turns line breaks in headings into spaces (an ATX heading is one line), and tabs into spaces;
 * - removes other marks from autolinks: `<**https://x**>` is not a link.
 */
function prepareTextblock(nodes: JSONContent[], heading: boolean): JSONContent[] {
  let content = nodes.map(child => {
    if (heading && child.type === 'hardBreak') return { type: 'text', text: ' ' }
    if (child.type !== 'text') return child
    // Tabs become spaces: marked expands them in list items, so they would not survive anyway.
    const text = (child.text ?? '')
      .replace(/[ \t]*\n[ \t]*/g, heading ? ' ' : '\n')
      .replace(/\t/g, ' ')
    return { ...child, text }
  })
  // Trimming can empty a text node and leave a hard break at the edge, so repeat until stable.
  for (let changed = true; changed; ) {
    changed = false
    const isBreak = (i: number) => i < 0 || i >= content.length || content[i]?.type === 'hardBreak'
    content = content.flatMap((child, i) => {
      if (child.type === 'hardBreak' && (i === 0 || i === content.length - 1)) {
        changed = true
        return []
      }
      if (child.type !== 'text') return [child]
      let text = child.text ?? ''
      if (isBreak(i - 1)) text = text.replace(/^\s+/, '')
      if (isBreak(i + 1)) text = text.replace(/\s+$/, '')
      if (text === child.text) return [child]
      changed = true
      return text ? [{ ...child, text }] : []
    })
  }
  stripMarksFromAutolinks(content)
  return mergeTexts(content)
}

/** Merges neighbouring text nodes with the same marks, so escaping sees whole words. */
function mergeTexts(content: JSONContent[]): JSONContent[] {
  const merged: JSONContent[] = []
  for (const child of content) {
    const previous = merged.at(-1)
    if (
      previous?.type === 'text' &&
      child.type === 'text' &&
      JSON.stringify(previous.marks ?? []) === JSON.stringify(child.marks ?? [])
    ) {
      merged[merged.length - 1] = { ...previous, text: `${previous.text}${child.text}` }
    } else {
      merged.push(child)
    }
  }
  return merged
}

/** Finds runs of text with the same link and strips other marks if the run is an autolink. */
function stripMarksFromAutolinks(content: JSONContent[]) {
  const linkOf = (child: JSONContent | undefined) =>
    child?.type === 'text' ? child.marks?.find(mark => mark.type === 'link') : undefined
  let start = 0
  while (start < content.length) {
    const link = linkOf(content[start])
    let end = start + 1
    while (link && end < content.length && linkOf(content[end])?.attrs?.href === link.attrs?.href) {
      end += 1
    }
    const run = content.slice(start, end)
    const text = run.map(child => child.text ?? '').join('')
    if (link && !link.attrs?.title && autolinkForm(String(link.attrs?.href ?? ''), text)) {
      for (const child of run) child.marks = [link]
    }
    start = end
  }
}
