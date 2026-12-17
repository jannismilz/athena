/**
 * Mermaid diagrams, drawn in the browser only. This is the only file that imports Mermaid, and
 * it does so on first use, so a page without diagrams never loads it.
 *
 * Diagrams can come from an AI, so they are untrusted. The SVG is shown as an `<img>` from a
 * `data:` URL: an SVG image cannot run scripts, load anything or restyle the page.
 */

type Mermaid = typeof import('mermaid').default

export type Diagram = { src: string; width: number; height: number; type: string }

/** A diagram that cannot be drawn. The message is for the reader. */
export class DiagramError extends Error {}

/** Longer sources are refused: laying out a huge diagram would freeze the tab. */
export const MAX_DIAGRAM_CHARS = 20_000
const CACHE_SIZE = 50

let loading: Promise<Mermaid> | undefined

function load(): Promise<Mermaid> {
  loading ??= import('mermaid').then(
    module => module.default,
    error => {
      // Forget the failure, so the next drawing tries again (after a deploy, a flaky network).
      loading = undefined
      console.error(error)
      throw new DiagramError('The diagram module could not be loaded.')
    },
  )
  return loading
}

// `initialize` is global: drawings run one after another, so two themes never mix.
let queue: Promise<unknown> = Promise.resolve()
let counter = 0
const cache = new Map<string, Diagram>()

async function draw(source: string, theme: 'light' | 'dark'): Promise<Diagram> {
  const mermaid = await load()
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: theme === 'dark' ? 'dark' : 'default',
  })
  try {
    counter += 1
    const result = await mermaid.render(`diagram-${counter}`, source)
    return {
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svg)}`,
      width: result.width,
      height: result.height,
      // `flowchart-v2` is a flowchart.
      type: result.diagramType.replace(/-v\d+$/, ''),
    }
  } catch (error) {
    throw new DiagramError(error instanceof Error ? error.message : String(error))
  }
}

/** Draws a Mermaid source as an SVG image. Rejects with a `DiagramError`. */
export function drawDiagram(source: string, theme: 'light' | 'dark'): Promise<Diagram> {
  if (source.length > MAX_DIAGRAM_CHARS) {
    return Promise.reject(
      new DiagramError(
        `This diagram is too long to draw (${source.length.toLocaleString('en')} characters, at most ${MAX_DIAGRAM_CHARS.toLocaleString('en')}).`,
      ),
    )
  }
  const key = `${theme}\n${source}`
  const cached = cache.get(key)
  if (cached) {
    // Most recently used goes last; the oldest is the first to go.
    cache.delete(key)
    cache.set(key, cached)
    return Promise.resolve(cached)
  }
  const result = queue.then(() => draw(source, theme))
  queue = result.catch(() => undefined)
  return result.then(diagram => {
    cache.set(key, diagram)
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string)
    return diagram
  })
}
