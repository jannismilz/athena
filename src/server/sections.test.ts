import { describe, expect, test } from 'bun:test'
import { appendToSection, headingTree } from './sections.ts'

const PAGE = `Intro

## Setup

Install it.

\`\`\`sh
# not a heading
apt install bind9
\`\`\`

### Details

More.

## Usage

Run it.
`

describe('headingTree', () => {
  test('lists headings and ignores # lines inside code fences', () => {
    expect(headingTree(PAGE)).toEqual([
      { level: 2, text: 'Setup' },
      { level: 3, text: 'Details' },
      { level: 2, text: 'Usage' },
    ])
  })

  test('a fence closes only with the same character, at least as long', () => {
    const markdown = '````md\n```\n# inside\n````\n# Outside ##\n~~~\n# also inside\n'
    expect(headingTree(markdown)).toEqual([{ level: 1, text: 'Outside' }])
  })

  test('#hashtag is not a heading', () => {
    expect(headingTree('#hashtag\n#\n')).toEqual([])
  })
})

describe('appendToSection', () => {
  test('adds at the end of the section, after its subsections', () => {
    const { markdown, createdHeading } = appendToSection(PAGE, 'setup', '- New fact')
    expect(createdHeading).toBe(false)
    expect(markdown).toContain('More.\n\n- New fact\n\n## Usage')
    // The rest of the page is untouched.
    expect(markdown).toContain('```sh\n# not a heading\napt install bind9\n```')
  })

  test('appends to the last section at the end of the page', () => {
    const { markdown } = appendToSection(PAGE, '## Usage', 'Or stop it.')
    expect(markdown.endsWith('Run it.\n\nOr stop it.\n')).toBe(true)
  })

  test('a heading inside a code fence does not count', () => {
    const { markdown, createdHeading } = appendToSection(PAGE, 'not a heading', 'Text', 3)
    expect(createdHeading).toBe(true)
    expect(markdown.endsWith('Run it.\n\n### not a heading\n\nText\n')).toBe(true)
  })

  test('works on an empty page', () => {
    expect(appendToSection('', 'Notes', 'First').markdown).toBe('## Notes\n\nFirst\n')
  })
})
