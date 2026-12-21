/**
 * Syntax highlighting for code blocks, in the browser only: the server never highlights.
 *
 * A fence's info string (` ```ts title="a.ts" `) is stored whole in the code block's `language`
 * attribute. Its first word is the language; the rest is kept as it is.
 */

import hljs from 'highlight.js/lib/core'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import nginx from 'highlight.js/lib/languages/nginx'
import powershell from 'highlight.js/lib/languages/powershell'
import { common, createLowlight } from 'lowlight'

/** Longer blocks stay plain: every keystroke highlights the whole block again. */
export const MAX_HIGHLIGHT_CHARS = 20_000

const grammars = { ...common, dockerfile, nginx, powershell }
const base = createLowlight(grammars)

/**
 * The languages the picker offers. `value` goes into the fence, so it is the usual short form.
 * Mermaid is not highlighted: its block shows the diagram (DiagramBlock.tsx).
 */
export const LANGUAGES: { value: string; label: string }[] = [
  { value: 'arduino', label: 'Arduino' },
  { value: 'bash', label: 'Bash' },
  { value: 'c', label: 'C' },
  { value: 'cpp', label: 'C++' },
  { value: 'csharp', label: 'C#' },
  { value: 'css', label: 'CSS' },
  { value: 'diff', label: 'Diff' },
  { value: 'dockerfile', label: 'Dockerfile' },
  { value: 'go', label: 'Go' },
  { value: 'graphql', label: 'GraphQL' },
  { value: 'html', label: 'HTML' },
  { value: 'ini', label: 'INI' },
  { value: 'java', label: 'Java' },
  { value: 'js', label: 'JavaScript' },
  { value: 'json', label: 'JSON' },
  { value: 'kotlin', label: 'Kotlin' },
  { value: 'less', label: 'Less' },
  { value: 'lua', label: 'Lua' },
  { value: 'makefile', label: 'Makefile' },
  { value: 'md', label: 'Markdown' },
  { value: 'mermaid', label: 'Mermaid' },
  { value: 'nginx', label: 'Nginx' },
  { value: 'objectivec', label: 'Objective-C' },
  { value: 'perl', label: 'Perl' },
  { value: 'php', label: 'PHP' },
  { value: 'powershell', label: 'PowerShell' },
  { value: 'python', label: 'Python' },
  { value: 'r', label: 'R' },
  { value: 'ruby', label: 'Ruby' },
  { value: 'rust', label: 'Rust' },
  { value: 'scss', label: 'SCSS' },
  { value: 'console', label: 'Shell session' },
  { value: 'sql', label: 'SQL' },
  { value: 'swift', label: 'Swift' },
  { value: 'toml', label: 'TOML' },
  { value: 'ts', label: 'TypeScript' },
  { value: 'vbnet', label: 'Visual Basic .NET' },
  { value: 'wasm', label: 'WebAssembly' },
  { value: 'xml', label: 'XML' },
  { value: 'yaml', label: 'YAML' },
].sort((a, b) => a.label.localeCompare(b.label))

/** The language of an info string: its first word, in lower case. Empty without one. */
export function languageOf(info: string | null | undefined): string {
  return (info ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
}

/**
 * The info string with another language. Only the first word changes. Plain text (`null`) clears
 * the whole string: a fence cannot have other words without a language.
 */
export function withLanguage(
  info: string | null | undefined,
  language: string | null,
): string | null {
  if (!language) return null
  const rest = (info ?? '').trim().replace(/^\S*/, '')
  return `${language}${rest}`
}

let names: Map<string, string> | undefined

/** highlight.js's name for a language or alias (`ts` and `typescript` are both `typescript`). */
function canonical(language: string): string | undefined {
  // lowlight does not tell, so read the aliases from the grammars, once and only when asked.
  names ??= new Map(
    Object.entries(grammars).flatMap(([name, grammar]) => [
      [name, name] as const,
      ...(grammar(hljs).aliases ?? []).map(alias => [alias, name] as const),
    ]),
  )
  return names.get(language)
}

/**
 * The picker entry for an info string: its own value, or another name for the same language
 * (` ```typescript ` is TypeScript). Undefined for plain text and for languages not in the list.
 */
export function entryOf(info: string | null | undefined) {
  const language = languageOf(info)
  if (!language) return undefined
  const exact = LANGUAGES.find(entry => entry.value === language)
  if (exact) return exact
  const name = canonical(language)
  return name ? LANGUAGES.find(entry => canonical(entry.value) === name) : undefined
}

const plain = (value: string) => ({
  type: 'root' as const,
  children: [{ type: 'text' as const, value }],
  data: { language: undefined, relevance: 0 },
})

/** What `CodeBlockLowlight` calls, given the whole info string instead of a language name. */
export const highlighter = {
  ...base,
  registered: (info: string) => base.registered(languageOf(info)),
  highlight: (info: string, value: string) => {
    const language = languageOf(info)
    return value.length > MAX_HIGHLIGHT_CHARS || !base.registered(language)
      ? plain(value)
      : base.highlight(language, value)
  },
  // Called for blocks without a known language. Guessing colors logs and plain text at random.
  highlightAuto: plain,
}
