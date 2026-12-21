import { describe, expect, test } from 'bun:test'
import { parse } from '../shared/markdown.ts'
import { markdownFile } from './export.ts'

const origin = 'https://wiki.example.com'
const page = { title: 'DNS setup', slug: 'dns-setup' }
const file = (markdown: string, title = page.title) =>
  markdownFile({ ...page, title }, parse(markdown), origin)

describe('markdownFile', () => {
  test('starts with the title, an empty line and the text', () => {
    expect(file('Some **bold** text.\n\n# Own heading\n').text).toBe(
      '# DNS setup\n\nSome **bold** text.\n\n# Own heading\n',
    )
  })

  test('an empty title gives Untitled', () => {
    expect(file('Text.\n', '  ').text).toBe('# Untitled\n\nText.\n')
  })

  test('an empty page ends with one newline', () => {
    expect(file('').text).toBe('# DNS setup\n')
  })

  test('local addresses of images and links get the origin', () => {
    const { text } = file('![pic](/files/abc/pic.png) and [DNS](/p/work/dns)\n')
    expect(text).toContain('![pic](https://wiki.example.com/files/abc/pic.png)')
    expect(text).toContain('[DNS](https://wiki.example.com/p/work/dns)')
  })

  test('other addresses are unchanged', () => {
    const markdown =
      '[a](https://example.com) [b](//example.com) [c](mailto:a@b.c) [d](#top) ![e](pic.png)\n'
    expect(file(markdown).text).toBe(`# DNS setup\n\n${markdown}`)
  })

  test('code is unchanged', () => {
    const markdown = '```\nGET /files/abc\n```\n\nSee `/p/work/dns`.\n'
    expect(file(markdown).text).toBe(`# DNS setup\n\n${markdown}`)
  })

  test('does not modify the document passed in', () => {
    const doc = parse('![pic](/files/abc/pic.png) [DNS](/p/work/dns)\n')
    const before = structuredClone(doc)
    markdownFile(page, doc, origin)
    expect(doc).toEqual(before)
  })

  test('is named after the slug', () => {
    expect(file('').name).toBe('dns-setup.md')
  })
})
