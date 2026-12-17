/**
 * Escaping of plain text for the Markdown serializer.
 *
 * Tiptap's own escaper backslash-escapes every `* _ [ ] ~ ` and turns `& < >` into entities.
 * That is safe but noisy: an AI's `Tom & Jerry`, `a -> b` or `snake_case` would be rewritten on
 * the first save, and the stored diff would show changes nobody made. It also never escapes
 * block syntax at the start of a line, so `line\` + `\# x` turned into a heading after one round.
 *
 * Here we escape a character only where it could start or end Markdown syntax. Inline rules work
 * on one text node at a time; anything at a node boundary counts as risky, because the neighbour
 * may be a mark delimiter. Block rules run on the rendered lines of a whole paragraph.
 */

import type { JSONContent } from '@tiptap/core'

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/
const WORD_CHAR = /[\p{L}\p{N}]/u
const SPACE = /\s/

/** Entities that the parser decodes, so a literal one in text must keep its `&` escaped. */
const DECODED_ENTITY = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|lt|gt|quot|amp);/

const isSpace = (c: string | undefined) => c !== undefined && SPACE.test(c)
const isWord = (c: string | undefined) => c !== undefined && WORD_CHAR.test(c)

export type InlineEscapeContext = {
  /** The text sits inside link text, where brackets must stay balanced. */
  inLink: boolean
  /** The paragraph has other tildes or strikethrough, so `~` could pair up with them. */
  tildes: boolean
}

/** Escapes inline Markdown syntax in the text of one text node. */
export function escapeInline(text: string, context: InlineEscapeContext): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i] as string
    const prev = text[i - 1]
    const next = text[i + 1]
    switch (c) {
      case '\\':
        // A backslash is literal unless punctuation or a line break follows. At the end of the
        // node we cannot see what follows, and whitespace may be dropped, so we escape it there.
        out += next === undefined || isSpace(next) || ASCII_PUNCTUATION.test(next) ? '\\\\' : c
        break
      case '`':
        out += '\\`'
        break
      case '*':
        // `2 * 3`: an asterisk with spaces on both sides can neither open nor close emphasis.
        out += isSpace(prev) && isSpace(next) ? c : '\\*'
        break
      case '_':
        // `snake_case`: underscores inside a word never form emphasis.
        out += (isWord(prev) && isWord(next)) || (isSpace(prev) && isSpace(next)) ? c : '\\_'
        break
      case '~':
        out += context.tildes ? '\\~' : c
        break
      case '[':
        // `[^1]` would become a footnote reference.
        out += context.inLink || next === '^' ? '\\[' : c
        break
      case ']':
        // Only `](` turns brackets into a link: reference definitions are kept as raw blocks, so
        // the parser never knows any labels and `[a][b]` stays text.
        out += context.inLink || next === '(' ? '\\]' : c
        break
      case '<':
        // `<b>`, `</b>`, `<!--`, `<?`, `<https://…>` would become HTML or an autolink.
        out += next !== undefined && /[A-Za-z/!?]/.test(next) ? '&lt;' : c
        break
      case '&':
        out += DECODED_ENTITY.test(text.slice(i, i + 12)) ? '&amp;' : c
        break
      default:
        out += c
    }
  }
  return out
}

/**
 * Escapes block syntax at the start of each rendered line of a paragraph: after a hard break or
 * a soft line break, text like `# x`, `- x`, `1. x` or `> x` would otherwise become a heading, a
 * list or a quote. Also drops whitespace at line edges, which the parser ignores anyway (and
 * which as trailing double space would turn into a hard break).
 */
export function escapeLineStarts(markdown: string): string {
  return markdown
    .split('\n')
    .map((rawLine, index) => {
      const line = rawLine.replace(/^[ \t]+/, '').replace(/(?<!\\)[ \t]+$/, '')
      if (/^(?:#{1,6}|[-+*]|>)(?:[ \t]|$)/.test(line) || /^>/.test(line)) {
        return `\\${line}`
      }
      // A line of only `=` or `-` underlines the line before it as a heading.
      if (/^(?:=+|-+)$/.test(line)) {
        return `\\${line}`
      }
      const ordered = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(line)
      if (ordered) {
        const digits = ordered[1] as string
        return `${digits}\\${line.slice(digits.length)}`
      }
      // `[ ] x` as the first line of a list item would become a task.
      if (index === 0 && /^\[[ xX]\](?:[ \t]|$)/.test(line)) {
        return `\\${line}`
      }
      // `[TOC]` alone on a line would become a table of contents.
      if (/^\[TOC\]$/.test(line)) {
        return `\\${line}`
      }
      // `[label]: x` would become a link or footnote definition.
      if (/^\[[^\]]*\]:/.test(line)) {
        return `\\${line}`
      }
      return line
    })
    .join('\n')
}

/** Whether a `~` in this paragraph could pair with another tilde or a strikethrough. */
const tildeRisk = new WeakMap<JSONContent, boolean>()

export function paragraphHasTildeRisk(parent: JSONContent | undefined): boolean {
  if (!parent) {
    return true
  }
  const cached = tildeRisk.get(parent)
  if (cached !== undefined) {
    return cached
  }
  let tildes = 0
  let strike = false
  for (const child of parent.content ?? []) {
    tildes += (child.text?.match(/~/g) ?? []).length
    strike ||= child.marks?.some(mark => mark.type === 'strike') ?? false
  }
  const risk = strike || tildes > 1
  tildeRisk.set(parent, risk)
  return risk
}
