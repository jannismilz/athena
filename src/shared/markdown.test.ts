import { describe, expect, test } from 'bun:test'
import { getSchema, type JSONContent } from '@tiptap/core'
import { markdownExtensions, NormalizeError, normalize, parse, serialize } from './markdown.ts'

const schema = getSchema(markdownExtensions)

/** Hand-written samples. With `out`, normalize must give exactly that; otherwise the input. */
const samples: { name: string; in: string; out?: string }[] = [
  { name: 'headings', in: '# One\n\n## Two\n\n###### Six\n' },
  { name: 'setext headings', in: 'One\n===\n\nTwo\n---\n', out: '# One\n\n## Two\n' },
  { name: 'trailing hashes', in: '## Title ##\n\n### C \\#\n', out: '## Title\n\n### C \\#\n' },
  { name: 'emphasis', in: 'Some *em*, **strong**, ***both***, ~~gone~~ and *a **b** c*.\n' },
  { name: 'underscore emphasis', in: '_em_ and __strong__\n', out: '*em* and **strong**\n' },
  {
    name: 'intraword underscores',
    in: 'snake_case and __init__ and file_name.md\n',
    out: 'snake_case and **init** and file_name.md\n',
  },
  {
    name: 'links',
    in: '[Tiptap](https://tiptap.dev "Title") and [wiki](https://en.wikipedia.org/wiki/A_(b))\n',
  },
  { name: 'link with spaces', in: '[t](<a b.md>)\n' },
  {
    name: 'autolinks',
    in: '<https://example.com/a_b?x=1&y=2>, https://foo.bar/x. www.example.org <me@example.com>\n',
    out: '<https://example.com/a_b?x=1&y=2>, <https://foo.bar/x>. <http://www.example.org> <me@example.com>\n',
  },
  { name: 'images', in: '![alt text](img.png "A title") and inline ![x](a.png) here\n' },
  {
    name: 'linked image badge',
    in: '[![build](https://img.shields.io/b.svg)](https://ci.example.com)\n',
  },
  {
    name: 'nested lists',
    in: '* one\n* two\n  * nested\n    * deeper\n* three\n',
    out: '- one\n- two\n  - nested\n    - deeper\n- three\n',
  },
  { name: 'plus list', in: '+ a\n+ b\n', out: '- a\n- b\n' },
  { name: 'ordered list renumbered', in: '1. a\n1. b\n1. c\n', out: '1. a\n2. b\n3. c\n' },
  { name: 'ordered list start', in: '3. three\n4. four\n' },
  { name: 'ordered paren list', in: '1) a\n2) b\n', out: '1. a\n2. b\n' },
  { name: 'nested ordered list', in: '1. a\n   - inner\n2. b\n' },
  { name: 'task list', in: '- [ ] todo\n- [x] done\n  - [ ] nested\n' },
  {
    name: 'table with alignment and pipes',
    in: '| Left | Center | Right |\n|:--|:-:|--:|\n| a \\| b | `x|y` | **c** |\n',
    out: '| Left   | Center | Right |\n| :------ | :------: | -----: |\n| a \\| b | `x\\|y` | **c** |\n',
  },
  {
    name: 'table between paragraphs',
    in: 'before\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nafter\n',
    out: 'before\n\n| a   | b   |\n| --- | --- |\n| 1   | 2   |\n\nafter\n',
  },
  { name: 'code blocks', in: '```ts\nconst x = 1\n\n\nconst y = 2\n```\n\n```\nplain\n```\n' },
  {
    name: 'tilde and indented code',
    in: '~~~py\nx = 1\n~~~\n\n    indented\n',
    out: '```py\nx = 1\n```\n\n```\nindented\n```\n',
  },
  {
    name: 'code in ordered list',
    in: '1. Clone:\n   ```bash\n   git clone x\n     cd repo\n   ```\n2. Next\n   1. nested *em*\n',
  },
  {
    name: 'indented fence',
    in: '  ```js\n  const x = 1\n  ```\n',
    out: '```js\nconst x = 1\n```\n',
  },
  { name: 'nested fences', in: '````md\n```js\nx\n```\n````\n' },
  { name: 'blockquote', in: '> quote\n> more\n>\n> - list\n>\n> > nested\n' },
  { name: 'horizontal rules', in: '***\n\n___\n\n- - -\n', out: '---\n\n---\n\n---\n' },
  { name: 'hard breaks', in: 'one  \ntwo\\\nthree\n', out: 'one\\\ntwo\\\nthree\n' },
  {
    name: 'escaped block syntax after hard break',
    in: 'line\\\n\\# not heading\\\n\\+ not list\\\n1\\. no\\\n\\> no\n',
  },
  {
    name: 'escapes',
    in: 'Escapes: \\* \\_ \\` \\[x\\] \\\\ \\# \\~\n',
    out: 'Escapes: * _ \\` [x] \\\\ # ~\n',
  },
  {
    name: 'plain punctuation',
    in: 'Tom & Jerry -> 5 < 6, 2 * 3, 100% (yes) [no] {x} C:\\Users\\me\n',
  },
  { name: 'entities', in: '&copy; &lt;b&gt; &amp;amp;\n', out: '&copy; &lt;b> &amp;amp;\n' },
  { name: 'raw html block', in: '<div class="note">\n  <b>hi</b>\n</div>\n\nafter\n' },
  { name: 'html details', in: '<details>\n<summary>More</summary>\n\nInner *md*\n\n</details>\n' },
  { name: 'inline html', in: 'Some <span class="x">red</span> text, a<br>b and <!-- note -->.\n' },
  { name: 'html comment block', in: '<!-- hidden -->\n\ntext\n' },
  {
    name: 'front matter',
    in: '---\ntitle: Hello\ntags: [a, b]\n---\n\n# Body\n',
    out: '```yaml\ntitle: Hello\ntags: [a, b]\n```\n\n# Body\n',
  },
  {
    name: 'footnotes',
    in: 'Claim[^1] and another[^long-note].\n\n[^1]: Source one.\n[^long-note]: Two lines,\n    indented.\n\nAfter.\n',
  },
  {
    name: 'reference links',
    in: 'See [docs][1] and [Home].\n\n[1]: https://example.com/docs\n[Home]: <https://x.org> "Home"\n',
  },
  { name: 'german umlauts', in: 'Grüße aus Zürich: Äpfel, Öl, Übermaß und Straße.\n' },
  { name: 'emoji', in: 'Party 🎉, thumbs 👍🏽 and family 👨‍👩‍👧 *🚀*\n' },
  { name: 'tilde as approx', in: 'About ~5 minutes.\n' },
  { name: 'blank lines collapse', in: '\n\n# A\n\n\n\nB\n\n\n', out: '# A\n\nB\n' },
  { name: 'empty', in: '\n\n', out: '' },
  { name: 'crlf', in: '# A\r\n\r\nb\r\n', out: '# A\n\nb\n' },
  { name: 'code with link or bold', in: 'See [`f()`](https://x.dev) and **`npm i`**.\n' },
  { name: 'empty list item', in: '- a\n-\n- b\n', out: '- a\n- b\n' },
  { name: 'adjacent lists merge', in: '- a\n\n* b\n', out: '- a\n- b\n' },
  {
    name: 'list item continuation',
    in: '- one\\\n  \\# two\n- three\n',
  },
]

/** Asserts that the doc is valid for the editor schema (the editor would reject it otherwise). */
function expectValidDoc(doc: JSONContent) {
  expect(() => schema.nodeFromJSON(doc).check()).not.toThrow()
}

describe('samples', () => {
  for (const sample of samples) {
    test(sample.name, () => {
      const once = normalize(sample.in)
      expect(once).toBe(sample.out ?? sample.in)
      expect(normalize(once)).toBe(once)
      expectValidDoc(parse(sample.in))
    })
  }
})

describe('specific normalizations', () => {
  test('`* item` becomes `- item`', () => {
    expect(normalize('* item\n')).toBe('- item\n')
  })

  test('`__x__` becomes `**x**`', () => {
    expect(normalize('__x__\n')).toBe('**x**\n')
  })

  test('raw HTML is not escaped and renders as text only', () => {
    const doc = parse('<div>\n<script>alert(1)</script>\n</div>\n')
    expect(doc.content?.[0]).toEqual({
      type: 'rawHtml',
      attrs: { source: '<div>\n<script>alert(1)</script>\n</div>' },
    })
    const spec = schema.nodes.rawHtml?.spec.toDOM?.(schema.nodeFromJSON(doc.content![0]!))
    expect(spec).toEqual([
      'pre',
      { 'data-raw-html': '' },
      '<div>\n<script>alert(1)</script>\n</div>',
    ])
  })

  test('escaping does not grow over many rounds', () => {
    const start = 'a \\\\ b \\* c\\_ `x` C:\\dir\\ end\\\\\n'
    let markdown = normalize(start)
    for (let i = 0; i < 5; i += 1) markdown = normalize(markdown)
    expect(markdown).toBe(normalize(start))
  })

  test('a mermaid fence comes out unchanged', () => {
    const diagram = [
      '```mermaid',
      '%%{init: {"theme": "forest"}}%%',
      'flowchart TD',
      '  A[Start<br>here] -->|yes| B{Ok?}',
      '  B -- no --> C["<b>quoted</b> & *not* markdown"]',
      '```',
      '',
    ].join('\n')
    expect(normalize(diagram)).toBe(diagram)
  })

  test('the default block of the doc and table cells is a paragraph', () => {
    expect(schema.topNodeType.contentMatch.defaultType?.name).toBe('paragraph')
    expect(schema.nodes.tableCell?.contentMatch.defaultType?.name).toBe('paragraph')
    expect(schema.nodes.tableHeader?.contentMatch.defaultType?.name).toBe('paragraph')
  })

  test('serialize ends with exactly one newline', () => {
    expect(serialize(parse('a\n\n\n'))).toBe('a\n')
    expect(serialize({ type: 'doc', content: [] })).toBe('')
  })

  test('editor docs: empty paragraphs and edge hard breaks are dropped', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [] },
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: '# not a heading' }] },
      ],
    }
    expect(serialize(doc)).toBe('a\n\n\\# not a heading\n')
  })

  test('text typed in the editor is escaped only where needed', () => {
    const text = '*a* [b](c) <b> &lt; snake_case 2 * 3 `x`'
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
    const markdown = serialize(doc)
    expect(markdown).toBe('\\*a\\* [b\\](c) &lt;b> &amp;lt; snake_case 2 * 3 \\`x\\`\n')
    expect(parse(markdown).content?.[0]?.content).toEqual([{ type: 'text', text }])
  })
})

/** How many table of contents blocks a doc has, at any depth. */
function countToc(doc: JSONContent): number {
  return (
    (doc.type === 'tableOfContents' ? 1 : 0) +
    (doc.content ?? []).reduce((sum, child) => sum + countToc(child), 0)
  )
}

describe('table of contents', () => {
  const cases: { name: string; in: string; out?: string; blocks: number }[] = [
    { name: 'alone', in: '[TOC]\n', blocks: 1 },
    { name: 'between paragraphs', in: 'a\n\n[TOC]\n\nb\n', blocks: 1 },
    { name: 'in a quote', in: '> [TOC]\n', blocks: 1 },
    { name: 'directly above text', in: '[TOC]\ntext\n', out: '[TOC]\n\ntext\n', blocks: 1 },
    { name: 'directly below text', in: 'a\n[TOC]\n', out: 'a\n\\[TOC]\n', blocks: 0 },
    { name: 'escaped', in: '\\[TOC]\n', blocks: 0 },
    { name: 'lower case', in: '[toc]\n', blocks: 0 },
    { name: 'in a sentence', in: '[TOC] is a thing\n', blocks: 0 },
    { name: 'as link text', in: '[TOC](/p/x)\n', blocks: 0 },
    { name: 'as code', in: '`[TOC]`\n', blocks: 0 },
    { name: 'as a link definition', in: '[TOC]: https://x.y\n', blocks: 0 },
    { name: 'in a fence', in: '```\n[TOC]\n```\n', blocks: 0 },
  ]
  for (const sample of cases) {
    test(sample.name, () => {
      const once = normalize(sample.in)
      expect(once).toBe(sample.out ?? sample.in)
      expect(normalize(once)).toBe(once)
      const doc = parse(sample.in)
      expectValidDoc(doc)
      expect(countToc(doc)).toBe(sample.blocks)
    })
  }

  test('a typed paragraph `[TOC]` stays text', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '[TOC]' }] }],
    }
    const markdown = serialize(doc)
    expect(markdown).toBe('\\[TOC]\n')
    expect(normalize(markdown)).toBe(markdown)
    expect(countToc(parse(markdown))).toBe(0)
  })

  test('the block is stored as the marker only', () => {
    expect(serialize({ type: 'doc', content: [{ type: 'tableOfContents' }] })).toBe('[TOC]\n')
  })
})

describe('guard', () => {
  test('throws when text would be lost', () => {
    expect(() => normalize('See [](https://example.com/hidden) here\n')).toThrow(NormalizeError)
  })

  test('the message says what would change', () => {
    expect(() => normalize('See [](https://example.com/hidden) here\n')).toThrow(
      /"See https example com hidden …" would become "See here"/,
    )
  })
})

/** Seeded PRNG (mulberry32), so failures are reproducible. */
function random(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (max: number) => Math.floor(next() * max)
  const pick = <T>(list: readonly T[]): T => list[int(list.length)] as T
  return { next, int, pick }
}

const WORDS = [
  'alpha',
  'beta',
  'Grüße',
  'Zürich',
  'Straße',
  'naïve',
  'café',
  'Ölkanne',
  '🎉',
  'emoji👍',
  'snake_case',
  'C++',
  'C#',
  '42',
  '3.14',
  'x-y',
  'don’t',
  'e-mail',
  '#tag',
  '100%',
  '(note)',
  '[aside]',
  'a&b',
  'Tom & Jerry',
  '->',
  '5 < 6',
  '2 * 3',
  'C:\\dir',
  'v1.2',
  'end.',
] as const

const INLINE = [
  (w: () => string) => `*${w()}*`,
  (w: () => string) => `_${w()}_`,
  (w: () => string) => `**${w()} ${w()}**`,
  (w: () => string) => `__${w()}__`,
  (w: () => string) => `~~${w()}~~`,
  (w: () => string) => `\`${w()} | x\``,
  (w: () => string) => `[${w()}](https://example.com/${w().replace(/\W/g, '')}_x)`,
  () => '<https://example.com/path>',
  () => 'https://bare.example.org/a',
  (w: () => string) => `![${w()}](img/${w().replace(/\W/g, '')}.png)`,
  (w: () => string) => `<span>${w()}</span>`,
  () => '[^1]',
  () => '\\*not em\\*',
  () => '\\_',
  () => '\\[x]',
  () => '&amp;',
  () => '&copy;',
  (w: () => string) => `<kbd>${w()}</kbd>`,
] as const

function page(seed: number): string {
  const r = random(seed)
  const word = () => r.pick(WORDS)
  const inline = () => (r.next() < 0.3 ? r.pick(INLINE)(word) : word())
  const sentence = (n = 3 + r.int(8)) => Array.from({ length: n }, inline).join(' ')
  const breakLine = () => r.pick(['\\\n', '  \n', '\n'])
  const lineStart = () => r.pick(['', '', '', '\\# ', '\\- ', '\\+ ', '1\\. ', '\\> '])

  const blocks: (() => string)[] = [
    () => sentence(),
    () => `${sentence()}${breakLine()}${lineStart()}${sentence()}`,
    () => `${'#'.repeat(1 + r.int(6))} ${sentence(1 + r.int(4))}`,
    () => `${sentence(2)}\n${r.pick(['===', '---'])}`,
    () => {
      const marker = r.pick(['*', '-', '+'])
      return Array.from({ length: 1 + r.int(4) }, () =>
        r.next() < 0.3
          ? `${marker} ${sentence(2)}\n  ${marker} ${sentence(2)}`
          : `${marker} ${sentence(3)}`,
      ).join('\n')
    },
    () =>
      Array.from({ length: 1 + r.int(4) }, (_, i) =>
        r.next() < 0.5 ? `1. ${sentence(3)}` : `${i + 1}) ${sentence(3)}`,
      ).join('\n'),
    () =>
      Array.from(
        { length: 1 + r.int(3) },
        () =>
          `- [${r.pick([' ', 'x'])}] ${sentence(2)}${r.next() < 0.3 ? `\n  - [ ] ${word()}` : ''}`,
      ).join('\n'),
    () => {
      const columns = 1 + r.int(3)
      const row = () =>
        `| ${Array.from({ length: columns }, () => sentence(1 + r.int(2))).join(' | ')} |`
      const align = Array.from({ length: columns }, () => r.pick(['---', ':--', '--:', ':-:']))
      return [row(), `| ${align.join(' | ')} |`, row(), row()].join('\n')
    },
    () =>
      `\`\`\`${r.pick(['', 'ts', 'python', 'md'])}\n${word()} = ${word()}\n\n  ${word()}\n\`\`\``,
    () => `\`\`\`\`md\n\`\`\`js\n${word()}\n\`\`\`\n\`\`\`\``,
    () =>
      `1. ${sentence(2)}\n   \`\`\`sh\n   ${word()}\n     ${word()}\n   \`\`\`\n2. ${sentence(2)}\n   1. ${sentence(2)}`,
    () => `> ${sentence()}\n> ${sentence()}`,
    () => `> - ${sentence(2)}\n> - ${sentence(2)}`,
    () => r.pick(['---', '***', '___']),
    () => `<div class="box">\n  <p>${word()}</p>\n</div>`,
    () => `<!-- ${word()} -->`,
    () => `[^1]: ${sentence()}`,
    () => `[ref]: https://example.com/${word().replace(/\W/g, '')}`,
    () => '[TOC]',
  ]

  const parts = Array.from({ length: 3 + r.int(10) }, () => r.pick(blocks)())
  const front = r.next() < 0.1 ? `---\ntitle: ${word()}\ntags: [a, b]\n---\n\n` : ''
  return `${front}${parts.join(r.pick(['\n\n', '\n\n', '\n\n\n']))}\n`
}

describe('generated pages', () => {
  test('normalize is stable and keeps the text on 400 pages', { timeout: 30_000 }, () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const markdown = page(seed)
      let once: string
      try {
        once = normalize(markdown)
      } catch (error) {
        throw new Error(`seed ${seed} threw: ${(error as Error).message}\n${markdown}`)
      }
      const twice = normalize(once)
      if (twice !== once) {
        throw new Error(`seed ${seed} is not stable:\n${once}\n---\n${twice}`)
      }
      expectValidDoc(parse(markdown))
    }
  })
})

describe('speed', () => {
  test('normalizing a 30 KB page stays well under 0.5 s', () => {
    let markdown = ''
    for (let seed = 1000; markdown.length < 30_000; seed += 1) {
      markdown += `${page(seed)}\n`
    }
    normalize(markdown) // warm up the manager
    const start = performance.now()
    normalize(markdown)
    const ms = performance.now() - start
    console.log(`normalize: ${(markdown.length / 1024).toFixed(1)} KB in ${ms.toFixed(0)} ms`)
    expect(ms).toBeLessThan(500)
  })
})
