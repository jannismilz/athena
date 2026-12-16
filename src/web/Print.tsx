/**
 * `?view=print`: the page rendered for paper, always in the light theme, and the browser's
 * print dialog (save as PDF) opens by itself.
 */

import { generateHTML } from '@tiptap/core'
import { useEffect, useMemo, useRef } from 'react'
import { markdownExtensions, parse } from '../shared/markdown.ts'
import type { Page } from './api.ts'
import { Link, pageHref } from './router.tsx'

export function Print({ page }: { page: Page }) {
  const ref = useRef<HTMLDivElement>(null)
  // The schema renders text as text: raw HTML blocks show their source and never run.
  const html = useMemo(() => generateHTML(parse(page.markdown), markdownExtensions), [page])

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
    let cancelled = false
    const images = [...(ref.current?.querySelectorAll('img') ?? [])]
    // Print once the pictures are in, or the PDF would have holes.
    Promise.all(images.map(img => (img.complete ? null : img.decode().catch(() => null)))).then(
      () => {
        if (!cancelled) setTimeout(() => window.print(), 50)
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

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
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: generated from the schema, not from page HTML */}
        <div className="prose" ref={ref} dangerouslySetInnerHTML={{ __html: html }} />
      </article>
    </div>
  )
}
