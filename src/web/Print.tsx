/**
 * `?view=print`: the page rendered for paper, always in the light theme, and the browser's
 * print dialog (save as PDF) opens by itself.
 *
 * The page is a read-only editor with the same blocks as the editor, so code is highlighted
 * here as well. The schema renders text as text: raw HTML blocks show their source and never run.
 */

import { EditorContent, useEditor } from '@tiptap/react'
import { useEffect, useRef } from 'react'
import { parse } from '../shared/markdown.ts'
import type { Page } from './api.ts'
import { renderExtensions } from './blocks.tsx'
import { Link, pageHref } from './router.tsx'

/** Longest wait for blocks that draw themselves later (diagrams). */
const BUSY_TIMEOUT_MS = 10_000

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve))
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Resolves once everything inside `element` is drawn: node views (they appear a little after
 * the editor), blocks marked `aria-busy="true"` (for at most ten seconds) and images. Without
 * waiting, the PDF would have holes.
 */
export async function whenDrawn(element: HTMLElement, signal?: AbortSignal): Promise<void> {
  await nextFrame()
  await nextFrame()
  const until = Date.now() + BUSY_TIMEOUT_MS
  while (element.querySelector('[aria-busy="true"]') && Date.now() < until) {
    if (signal?.aborted) return
    await sleep(50)
  }
  const images = [...element.querySelectorAll('img')]
  await Promise.all(images.map(img => (img.complete ? null : img.decode().catch(() => null))))
}

export function Print({ page }: { page: Page }) {
  const ref = useRef<HTMLDivElement>(null)
  const editor = useEditor(
    {
      extensions: renderExtensions,
      content: parse(page.markdown),
      editable: false,
      editorProps: { attributes: { class: 'prose' } },
    },
    [page.markdown],
  )

  useEffect(() => {
    const root = document.documentElement
    const before = root.dataset.theme
    root.dataset.theme = 'light'
    const title = document.title
    document.title = page.title
    return () => {
      root.dataset.theme = before ?? 'system'
      document.title = title
    }
  }, [page.title])

  useEffect(() => {
    const element = ref.current
    if (!editor || !element) return
    const controller = new AbortController()
    whenDrawn(element, controller.signal).then(() => {
      if (!controller.signal.aborted) window.print()
    })
    return () => controller.abort()
  }, [editor])

  return (
    <div className="print">
      <div className="print-bar">
        <Link className="button" href={pageHref(page.path)}>
          Back to page
        </Link>
        <button type="button" className="button primary" onClick={() => window.print()}>
          Print or save as PDF
        </button>
      </div>
      <article className="print-page">
        <h1 className="print-title">{page.title}</h1>
        <div ref={ref}>
          <EditorContent editor={editor} />
        </div>
      </article>
    </div>
  )
}
