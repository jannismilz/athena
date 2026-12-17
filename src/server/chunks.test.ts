import { describe, expect, test } from 'bun:test'
import { chunkMarkdown, passageText } from './chunks.ts'

describe('chunkMarkdown', () => {
  test('keeps a heading breadcrumb, page title first', () => {
    const chunks = chunkMarkdown(
      [
        'Intro.',
        '## Network',
        'About the network.',
        '### DNS ###',
        'Resolvers.',
        '## Storage',
        'Disks.',
      ].join('\n'),
      'Servers',
    )
    expect(chunks.map(c => [c.headings, c.content])).toEqual([
      [['Servers'], 'Intro.'],
      [['Servers', 'Network'], 'About the network.'],
      [['Servers', 'Network', 'DNS'], 'Resolvers.'],
      [['Servers', 'Storage'], 'Disks.'],
    ])
    expect(chunks.map(c => c.index)).toEqual([0, 1, 2, 3])
    expect(passageText(chunks[2]!)).toBe('Servers > Network > DNS\n\nResolvers.')
  })

  test('a deeper heading after a shallower one does not inherit the old sibling', () => {
    const chunks = chunkMarkdown('### Deep\nA\n# Top\nB\n### Again\nC', 'T')
    expect(chunks.map(c => c.headings)).toEqual([
      ['T', 'Deep'],
      ['T', 'Top'],
      ['T', 'Top', 'Again'],
    ])
  })

  test('# lines inside code fences are code, not headings', () => {
    const markdown = [
      '## Setup',
      '```bash',
      '# install the thing',
      'apt install thing',
      '```',
      '~~~~',
      '# still code',
      '~~~',
      '# and still code, the fence needs four tildes',
      '~~~~',
      '````md',
      '```',
      '# nested fence, still code',
      '```',
      '````',
      '## After',
      'Done.',
    ].join('\n')
    const chunks = chunkMarkdown(markdown, 'Guide')
    expect(chunks.map(c => c.headings)).toEqual([
      ['Guide', 'Setup'],
      ['Guide', 'After'],
    ])
    expect(chunks[0]!.content).toContain('# install the thing')
    expect(chunks[0]!.content).toContain('# nested fence, still code')
  })

  test('#tags and indented # lines are not headings', () => {
    const chunks = chunkMarkdown('#tag line\n    # indented code\n## Real', 'T')
    expect(chunks).toHaveLength(1)
    expect(chunks[0]!.headings).toEqual(['T'])
  })

  test('long sections split on paragraphs, then on words', () => {
    const paragraph = (n: number) => `${'word '.repeat(100).trim()} ${n}`
    const body = Array.from({ length: 6 }, (_, i) => paragraph(i)).join('\n\n')
    const huge = 'x'.repeat(3000)
    const chunks = chunkMarkdown(`## Long\n${body}\n## Huge\n${huge}`, 'T', 1200)
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(1200)
    const long = chunks.filter(c => c.headings[1] === 'Long')
    expect(long.length).toBe(3)
    // No paragraph is cut in two.
    expect(long.map(c => c.content.split('\n\n').length)).toEqual([2, 2, 2])
    expect(
      chunks
        .filter(c => c.headings[1] === 'Huge')
        .map(c => c.content)
        .join(''),
    ).toBe(huge)
  })

  test('an empty page has no chunks', () => {
    expect(chunkMarkdown('', 'T')).toEqual([])
    expect(chunkMarkdown('## Only a heading\n\n', 'T')).toEqual([])
  })

  test('the table of contents marker is not content', () => {
    const chunks = chunkMarkdown('[TOC]\n\n## A\n\nText.\n\n  [TOC]  \n\nMore.', 'T')
    expect(chunks.map(c => c.content.replace(/\n+/g, ' '))).toEqual(['Text. More.'])
    expect(chunkMarkdown('[TOC]\n', 'T')).toEqual([])
  })

  test('the marker in a code fence stays', () => {
    const chunks = chunkMarkdown('```md\n[TOC]\n```', 'T')
    expect(chunks.map(c => c.content)).toEqual(['```md\n[TOC]\n```'])
  })
})
