import { describe, expect, test } from 'bun:test'
import {
  entryOf,
  highlighter,
  LANGUAGES,
  languageOf,
  MAX_HIGHLIGHT_CHARS,
  withLanguage,
} from './highlight.ts'

describe('languageOf', () => {
  test('is the first word in lower case', () => {
    expect(languageOf('ts')).toBe('ts')
    expect(languageOf('TS')).toBe('ts')
    expect(languageOf('ts title="a.ts"')).toBe('ts')
  })

  test('is empty without a language', () => {
    expect(languageOf('')).toBe('')
    expect(languageOf(null)).toBe('')
    expect(languageOf(undefined)).toBe('')
  })
})

describe('withLanguage', () => {
  test('replaces only the first word', () => {
    expect(withLanguage('ts', 'python')).toBe('python')
    expect(withLanguage('TS', 'python')).toBe('python')
    expect(withLanguage('ts title="a.ts"', 'python')).toBe('python title="a.ts"')
  })

  test('sets a language where there was none', () => {
    expect(withLanguage('', 'python')).toBe('python')
    expect(withLanguage(null, 'python')).toBe('python')
  })

  test('plain text clears the whole info string', () => {
    expect(withLanguage('ts title="a.ts"', null)).toBeNull()
    expect(withLanguage('', null)).toBeNull()
    expect(withLanguage(null, null)).toBeNull()
  })
})

describe('entryOf', () => {
  test('finds the entry by value or by another name for the language', () => {
    expect(entryOf('ts title="a.ts"')?.label).toBe('TypeScript')
    expect(entryOf('typescript')?.label).toBe('TypeScript')
    expect(entryOf('Python')?.label).toBe('Python')
    expect(entryOf('toml')?.label).toBe('TOML')
  })

  test('has no entry for plain text or an unknown language', () => {
    expect(entryOf('')).toBeUndefined()
    expect(entryOf(null)).toBeUndefined()
    expect(entryOf('zig')).toBeUndefined()
  })
})

describe('highlighter', () => {
  const plain = (code: string) => [{ type: 'text' as const, value: code }]

  test('colors a known language, whatever follows it in the info string', () => {
    for (const info of ['ts', 'TS', 'ts title="a.ts"']) {
      expect(highlighter.registered(info)).toBe(true)
      const tree = highlighter.highlight(info, 'const a = 1')
      expect(JSON.stringify(tree)).toContain('hljs-keyword')
    }
  })

  test('no language and an unknown language give one plain text node', () => {
    const code = 'const a = 1\nERROR something failed'
    expect(highlighter.registered('')).toBe(false)
    expect(highlighter.registered('zig')).toBe(false)
    expect(highlighter.highlightAuto(code).children).toEqual(plain(code))
    expect(highlighter.highlight('', code).children).toEqual(plain(code))
    expect(highlighter.highlight('zig', code).children).toEqual(plain(code))
  })

  test('a very long block stays plain', () => {
    const code = 'const a = 1\n'.repeat(Math.ceil(MAX_HIGHLIGHT_CHARS / 12) + 1)
    expect(highlighter.highlight('ts', code).children).toEqual(plain(code))
  })

  test('every language in the picker is registered, except Mermaid, which is drawn', () => {
    for (const { value } of LANGUAGES) {
      expect(highlighter.registered(value)).toBe(value !== 'mermaid')
    }
  })

  test('the picker is sorted by label', () => {
    const labels = LANGUAGES.map(entry => entry.label)
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)))
  })
})
