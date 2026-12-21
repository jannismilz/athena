/**
 * Writes design/tokens.json into the places that use it: `bun run tokens`.
 *
 * Nothing imports the tokens at run time. The website is one file without a build, and the
 * server pages inline their CSS under a strict Content Security Policy. So this script writes
 * the values between two marker comments in each target and touches nothing else. It also
 * writes the drawings in design/ in both themes.
 *
 * scripts/tokens.test.ts fails when a file differs from what this script would write.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
export const START = '/* tokens:start */'
export const END = '/* tokens:end */'

type Values = Record<string, string>
export type Tokens = {
  palette: Values
  color: { light: Values; dark: Values }
  shadow: { light: Values; dark: Values }
  type: { app: Values; web: Values }
  space: Values
  radius: Values
  font: Values
}

export async function loadTokens(): Promise<Tokens> {
  return JSON.parse(await readFile(join(ROOT, 'design/tokens.json'), 'utf8')) as Tokens
}

/**
 * Replaces `{name}` with the palette's hex value and `{name} / 0.1` with that color at 10%
 * opacity, anywhere in a value. A shadow may hold several.
 */
export function resolve(value: string, palette: Values): string {
  return value.replace(/\{([\w-]+)\}(?: \/ ([\d.]+))?/g, (_, name: string, alpha?: string) => {
    const hex = palette[name]
    if (!hex) throw new Error(`tokens.json: no palette color named "${name}"`)
    if (!alpha) return hex
    const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16))
    return `rgb(${r} ${g} ${b} / ${alpha})`
  })
}

/** The colors and shadows of one theme, resolved, as CSS custom properties. */
export function themeValues(tokens: Tokens, theme: 'light' | 'dark'): Values {
  const out: Values = {}
  for (const [name, value] of Object.entries({ ...tokens.color[theme], ...tokens.shadow[theme] }))
    out[`--${name}`] = resolve(value, tokens.palette)
  return out
}

/** The values that are the same in both themes. */
function fixedValues(tokens: Tokens, type: 'app' | 'web'): Values {
  const out: Values = {}
  for (const group of [tokens.type[type], tokens.space, tokens.radius, tokens.font])
    for (const [name, value] of Object.entries(group)) out[`--${name}`] = value
  return out
}

function pick(values: Values, only?: string[]): Values {
  if (!only) return values
  return Object.fromEntries(
    only.map(name => {
      const value = values[`--${name}`]
      if (value === undefined) throw new Error(`tokens.json: no token named "${name}"`)
      return [`--${name}`, value]
    }),
  )
}

const NOTE = '/* Written by "bun run tokens" from design/tokens.json. Change it there. */'

function declarations(values: Values, indent: string): string {
  return Object.entries(values)
    .map(([name, value]) => `${indent}${name}: ${value};`)
    .join('\n')
}

/** Light as the base, dark under the OS setting and again under an explicit choice. */
function switchableBlock(tokens: Tokens, type: 'app' | 'web'): string {
  const light = { ...themeValues(tokens, 'light'), ...fixedValues(tokens, type) }
  const dark = themeValues(tokens, 'dark')
  return `${START}
${NOTE}
:root {
  color-scheme: light;
${declarations(light, '  ')}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
${declarations(dark, '    ')}
  }
}

:root[data-theme="dark"] {
  color-scheme: dark;
${declarations(dark, '  ')}
}
${END}`
}

/** The server pages have no theme switch: dark follows the OS setting only. */
const SERVER_COLORS = [
  'bg',
  'surface',
  'border',
  'border-control',
  'text',
  'text-2',
  'accent',
  'accent-ink',
  'on-accent',
  'critical',
  'hover',
  'shadow-pop',
]
const SERVER_FIXED = [
  'text-sm',
  'text-md',
  'text-base',
  'text-lg',
  'space-1',
  'space-2',
  'space-3',
  'space-4',
  'space-5',
  'radius',
  'radius-lg',
  'sans',
  'mono',
]

function serverBlock(tokens: Tokens): string {
  const light = {
    ...pick(themeValues(tokens, 'light'), SERVER_COLORS),
    ...pick(fixedValues(tokens, 'app'), SERVER_FIXED),
  }
  const dark = pick(themeValues(tokens, 'dark'), SERVER_COLORS)
  return `${START}
${NOTE}
:root {
  color-scheme: light dark;
${declarations(light, '  ')}
}
@media (prefers-color-scheme: dark) {
  :root {
${declarations(dark, '    ')}
  }
}
${END}`
}

export const TARGETS: { file: string; block: (tokens: Tokens) => string }[] = [
  { file: 'src/web/styles.css', block: tokens => switchableBlock(tokens, 'app') },
  { file: 'website/index.html', block: tokens => switchableBlock(tokens, 'web') },
  { file: 'src/server/html.ts', block: serverBlock },
]

/**
 * The drawings. Each design/<name>.src.svg uses the tokens as `var(--name)`. The README shows a
 * drawing as an image, where no stylesheet reaches, so it gets one file for each theme with the
 * values written in. The website shows the architecture source itself, inline, between markers.
 */
const DRAWING = 'design/architecture.src.svg'
const DRAWINGS = ['architecture', 'example']
export const DRAWING_START = '<!-- architecture:start -->'
export const DRAWING_END = '<!-- architecture:end -->'

function drawingFor(source: string, values: Values): string {
  return source.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
    const value = values[name]
    if (value === undefined) throw new Error(`drawing: no token named "${name}"`)
    return value
  })
}

/** Every file this script writes, as it should be on disk. `before` is null for a new file. */
export async function expected(): Promise<
  { file: string; before: string | null; after: string }[]
> {
  const tokens = await loadTokens()
  const read = (file: string) => readFile(join(ROOT, file), 'utf8')
  const drawing = await read(DRAWING)
  const out: { file: string; before: string | null; after: string }[] = []
  for (const { file, block } of TARGETS) {
    const before = await read(file)
    let after = withBlock(before, block(tokens), file)
    if (file === 'website/index.html') {
      const start = after.indexOf(DRAWING_START)
      const end = after.indexOf(DRAWING_END)
      // A page without the markers does not show the drawing.
      if (start >= 0 && end > start)
        after = `${after.slice(0, start + DRAWING_START.length)}\n${drawing.trim()}\n${after.slice(end)}`
    }
    out.push({ file, before, after })
  }
  for (const name of DRAWINGS) {
    const source = await read(`design/${name}.src.svg`)
    for (const [file, theme] of [
      [`design/${name}.svg`, 'light'],
      [`design/${name}-dark.svg`, 'dark'],
    ] as const) {
      out.push({
        file,
        before: await read(file).catch(() => null),
        after: drawingFor(source, themeValues(tokens, theme)),
      })
    }
  }
  return out
}

/** The file's text with the part between the markers replaced. */
export function withBlock(text: string, block: string, file: string): string {
  const start = text.indexOf(START)
  const end = text.indexOf(END)
  if (start < 0 || end < start) throw new Error(`${file}: the token markers are missing`)
  return text.slice(0, start) + block + text.slice(end + END.length)
}

if (import.meta.main) {
  for (const { file, before, after } of await expected()) {
    if (before === after) {
      console.log(`unchanged  ${file}`)
      continue
    }
    await writeFile(join(ROOT, file), after)
    console.log(`written    ${file}`)
  }
}
