/** Addresses: slugs from titles, and paths as people and AIs type them. */

const GERMAN: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' }

/** `Größe & Gewicht` becomes `groesse-gewicht`. Never empty. */
export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[äöüß]/g, char => GERMAN[char] ?? char)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '')
  return slug || 'untitled'
}

/** First free slug among siblings: `dns`, then `dns-2`, `dns-3`. */
export function uniqueSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * Path segments from what a caller typed: `work/servers/dns`, `/p/work/servers/dns`
 * or a full URL all give `['work', 'servers', 'dns']`.
 */
export function pathSegments(input: string): string[] {
  let path = input.trim()
  try {
    if (/^https?:\/\//i.test(path)) path = new URL(path).pathname
  } catch {
    // Not a URL after all: treat it as a path.
  }
  path = path.split(/[?#]/)[0] ?? ''
  const segments = path.split('/').filter(Boolean)
  if (segments[0] === 'p') segments.shift()
  return segments.map(segment => {
    try {
      return decodeURIComponent(segment).toLowerCase()
    } catch {
      return segment.toLowerCase()
    }
  })
}
