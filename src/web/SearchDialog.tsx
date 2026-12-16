/**
 * ⌘K / Ctrl+K: jump to a page by title at once, and search the text of every page as you
 * type. Arrow keys move, Enter opens.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type PageSummary, type SearchHit } from './api.ts'
import { navigate, pageHref } from './router.tsx'
import { Modal } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

type Result = { key: string; path: string; title: string; detail: string; snippet?: string }

export function SearchDialog({ onClose }: { onClose: () => void }) {
  const { spaces } = useWorkspace()
  const [query, setQuery] = useState('')
  const [all, setAll] = useState<PageSummary[]>([])
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [index, setIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  // Titles of every space, for instant jumps.
  useEffect(() => {
    Promise.all(spaces.map(s => api.pages(s.id).catch(() => []))).then(lists =>
      setAll(lists.flat()),
    )
  }, [spaces])

  // The text search, a moment after you stop typing.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setHits([])
      setSearching(false)
      return
    }
    setSearching(true)
    const controller = new AbortController()
    const timer = setTimeout(() => {
      api.search(q, controller.signal).then(
        found => {
          setHits(Array.isArray(found) ? found : [])
          setSearching(false)
        },
        () => setSearching(false),
      )
    }, 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  const results = useMemo<Result[]>(() => {
    const q = query.trim().toLowerCase()
    const spaceName = new Map(spaces.map(s => [s.slug, s.name]))
    const where = (path: string) => {
      const [space, ...rest] = path.split('/')
      return [spaceName.get(space!) ?? space, ...rest.slice(0, -1)].join(' / ')
    }
    const titles = q
      ? all
          .filter(p => p.title.toLowerCase().includes(q))
          .sort(
            (a, b) =>
              Number(!a.title.toLowerCase().startsWith(q)) -
                Number(!b.title.toLowerCase().startsWith(q)) || a.title.length - b.title.length,
          )
          .slice(0, 8)
      : [...all].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8)
    // A page found by title and by text shows once, with the text's snippet.
    const byPage = new Map(hits.map(h => [h.pageId, h]))
    return [
      ...titles.map(p => ({
        key: `t${p.id}`,
        path: p.path,
        title: p.title,
        detail: where(p.path),
        snippet: byPage.get(p.id)?.snippet,
      })),
      ...hits
        .filter(h => !titles.some(p => p.id === h.pageId))
        .map(h => ({
          key: `h${h.pageId}-${h.headings.join('/')}`,
          path: h.path,
          title: h.title,
          detail: [where(h.path), ...h.headings].filter(Boolean).join(' / '),
          snippet: h.snippet,
        })),
    ]
  }, [all, hits, query, spaces])

  // A new search starts at the top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the query changes
  useEffect(() => setIndex(0), [query])
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  })

  const open = (result: Result | undefined) => {
    if (!result) return
    onClose()
    navigate(pageHref(result.path))
  }

  const titleCount = results.filter(r => r.key.startsWith('t')).length
  return (
    <Modal label="Search" onClose={onClose} className="search">
      <div className="search-input">
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <input
          // biome-ignore lint/a11y/noAutofocus: the dialog exists to type a search
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="search-results"
          aria-activedescendant={results[index] ? `result-${index}` : undefined}
          aria-label="Search pages"
          placeholder="Search pages…"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setIndex(i => (results.length ? (i + step + results.length) % results.length : 0))
            } else if (event.key === 'Enter') {
              event.preventDefault()
              open(results[index])
            }
          }}
        />
        {searching && <span className="spinner" role="status" aria-label="Searching" />}
      </div>
      <div
        className="search-results"
        id="search-results"
        role="listbox"
        aria-label="Results"
        ref={listRef}
      >
        {results.map((result, i) => (
          <div
            key={result.key}
            id={`result-${i}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === index}
            className={i === titleCount && i > 0 ? 'group-start' : ''}
            onMouseMove={() => i !== index && setIndex(i)}
            onClick={() => open(result)}
            onKeyDown={() => {}}
          >
            <span className="result-title">{result.title}</span>
            <span className="result-detail">{result.detail}</span>
            {result.snippet && <span className="result-snippet">{result.snippet}</span>}
          </div>
        ))}
        {!results.length && (
          <div className="search-empty">
            {query.trim() ? (searching ? 'Searching…' : 'Nothing found.') : 'No pages yet.'}
          </div>
        )}
      </div>
      <div className="search-foot">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> to move
        </span>
        <span>
          <kbd>Enter</kbd> to open
        </span>
        <span>
          <kbd>Esc</kbd> to close
        </span>
      </div>
    </Modal>
  )
}
