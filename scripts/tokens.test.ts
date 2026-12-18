import { expect, test } from 'bun:test'
import { expected, loadTokens, themeValues } from './tokens.ts'

test('the token blocks in the app, the website and the server pages match design/tokens.json', async () => {
  for (const { file, before, after } of await expected()) {
    // On failure: run `bun run tokens`.
    expect(before === after, `${file} is out of date`).toBe(true)
  }
})

type Rgb = [number, number, number]

/** `#rrggbb`, or `rgb(r g b / a)` laid over `under`. */
function color(value: string, under?: Rgb): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1]
  if (hex) return [0, 2, 4].map(i => Number.parseInt(hex.slice(i, i + 2), 16)) as Rgb
  const parts = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(value)
  if (!parts || !under) throw new Error(`cannot read the color ${value}`)
  const alpha = Number(parts[4])
  return [1, 2, 3].map(
    (n, i) => Number(parts[n]) * alpha + under[i as 0 | 1 | 2] * (1 - alpha),
  ) as Rgb
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(v => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The WCAG contrast ratio of two colors. */
function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

const TEXT = 4.5
const EDGE = 3

/** [foreground, backgrounds, limit]. A background may be `a on b`: a tint laid over a color. */
const PAIRS: [string[], string[], number][] = [
  [['text', 'text-2', 'text-3'], ['bg', 'surface', 'surface-2'], TEXT],
  [['accent', 'accent-ink', 'good', 'warning', 'critical'], ['bg', 'surface', 'surface-2'], TEXT],
  // Selected rows and the active outline entry.
  [['text', 'accent-ink'], ['accent-soft on bg', 'accent-soft on surface'], TEXT],
  // Diff lines.
  [['text', 'good'], ['add on bg'], TEXT],
  [['text', 'critical'], ['del on bg'], TEXT],
  [['on-accent'], ['accent', 'accent-ink'], TEXT],
  [['on-critical'], ['critical'], TEXT],
  // A notice is the text color with the surface color on it.
  [['surface'], ['text'], TEXT],
  [
    ['code-keyword', 'code-string', 'code-number', 'code-comment', 'code-title', 'code-attr'],
    ['surface-2'],
    TEXT,
  ],
  // The edge of an input, a select or a secondary button.
  [['border-control'], ['bg', 'surface'], EDGE],
]

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: text reaches 4.5:1 and control edges 3:1`, async () => {
    const values = themeValues(await loadTokens(), theme)
    const get = (name: string, under?: Rgb) => color(values[`--${name}`] ?? '', under)
    const failures: string[] = []
    for (const [foregrounds, backgrounds, limit] of PAIRS) {
      for (const backgroundName of backgrounds) {
        const [tint, base] = backgroundName.split(' on ')
        const background = base ? get(tint!, get(base)) : get(backgroundName)
        for (const name of foregrounds) {
          const ratio = contrast(get(name), background)
          if (ratio < limit)
            failures.push(`${name} on ${backgroundName}: ${ratio.toFixed(2)}, needs ${limit}`)
        }
      }
    }
    expect(failures).toEqual([])
  })
}
