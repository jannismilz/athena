/**
 * `?view=history`: every version of a page with its author, a line diff against the version
 * before it or against the page as it is now, and a restore button.
 */

import { diffLines } from 'diff'
import { useEffect, useMemo, useState } from 'react'
import { api, errorText, type Page, type Version, type VersionSummary } from './api.ts'
import { Breadcrumbs } from './PageView.tsx'
import { Link, navigate, pageHref } from './router.tsx'
import { confirm, fullTime, notify, timeAgo } from './ui.tsx'
import { canWriteIn, useWorkspace } from './workspace.ts'

const ACTION_TEXT: Record<VersionSummary['action'], string> = {
  create: 'Created',
  edit: 'Edited',
  restore: 'Restored an older version',
  conflict: 'Refused save (conflict)',
}

export function History({ page }: { page: Page }) {
  const workspace = useWorkspace()
  // Restoring writes the page, so a reader only looks.
  const canWrite = canWriteIn(workspace.spaces, page.spaceId)
  const [versions, setVersions] = useState<VersionSummary[] | null>(null)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const [against, setAgainst] = useState<'previous' | 'current'>('previous')
  const [texts, setTexts] = useState<Map<number, Version>>(new Map())

  useEffect(() => {
    api.versions(page.id).then(
      list => {
        // Newest first.
        const sorted = [...list].sort((a, b) => b.id - a.id)
        setVersions(sorted)
        setSelected(sorted[0]?.id ?? null)
      },
      e => setError(errorText(e)),
    )
  }, [page.id])

  const index = versions?.findIndex(v => v.id === selected) ?? -1
  const version = index >= 0 ? versions![index]! : null
  // A refused save never was the page's text, so nothing is compared with it. A refused save
  // itself is compared with the version that won, which shows what you lost.
  const previous =
    index >= 0 ? versions!.slice(index + 1).find(v => v.action !== 'conflict') : undefined

  // Load the texts the diff needs.
  useEffect(() => {
    const wanted = [version?.id, against === 'previous' ? previous?.id : undefined].filter(
      (id): id is number => id !== undefined && !texts.has(id),
    )
    if (!wanted.length) return
    Promise.all(wanted.map(id => api.version(id))).then(
      loaded =>
        setTexts(old => {
          const next = new Map(old)
          for (const v of loaded) next.set(v.id, v)
          return next
        }),
      e => setError(errorText(e)),
    )
  }, [version?.id, previous?.id, against, texts])

  const current = version ? texts.get(version.id) : undefined
  const base =
    against === 'current'
      ? { title: page.title, markdown: page.markdown }
      : previous
        ? texts.get(previous.id)
        : { title: '', markdown: '' }

  const restore = async () => {
    if (!version) return
    const ok = await confirm(
      'Restore this version?',
      `The page gets the text from ${fullTime(version.updatedAt)} as a new version. Nothing in the history is lost.`,
      { action: 'Restore' },
    )
    if (!ok) return
    try {
      const restored = await api.restoreVersion(page.id, version.id)
      notify('Version restored')
      workspace.patchPage(restored)
      navigate(pageHref(restored.path))
    } catch (e) {
      notify(errorText(e), { error: true })
    }
  }

  return (
    <div className="page-shell">
      <header className="page-bar">
        <Breadcrumbs pages={workspace.pages} pageId={page.id} path={page.path} title={page.title} />
        <Link className="button" href={pageHref(page.path)}>
          Back to page
        </Link>
      </header>
      <div className="history">
        <div className="history-list">
          <h1>History</h1>
          {error && <p className="error">{error}</p>}
          {!versions && !error && <p className="muted">Loading…</p>}
          <ul>
            {versions?.map(v => (
              <li key={v.id}>
                <button
                  type="button"
                  aria-pressed={v.id === selected}
                  className={v.id === selected ? 'selected' : ''}
                  onClick={() => setSelected(v.id)}
                >
                  <span className="version-head">
                    <span className={`who ${v.authorKind}`}>{v.author}</span>
                    {v.authorKind === 'ai' && <span className="tag">AI</span>}
                    <span className="when" title={fullTime(v.updatedAt)}>
                      {timeAgo(v.updatedAt)}
                    </span>
                  </span>
                  <span className={`version-action ${v.action}`}>{ACTION_TEXT[v.action]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="history-diff">
          {version && (
            <>
              <div className="diff-bar">
                <fieldset className="segmented">
                  <legend className="visually-hidden">Compare with</legend>
                  <button
                    type="button"
                    aria-pressed={against === 'previous'}
                    onClick={() => setAgainst('previous')}
                  >
                    Changes in this version
                  </button>
                  <button
                    type="button"
                    aria-pressed={against === 'current'}
                    onClick={() => setAgainst('current')}
                  >
                    Compared with the page now
                  </button>
                </fieldset>
                {canWrite && (
                  <button type="button" className="button primary" onClick={restore}>
                    Restore this version
                  </button>
                )}
              </div>
              {current && base ? (
                <Diff
                  before={base}
                  after={current}
                  reverse={against === 'current'}
                  empty={emptyText(version, current, against)}
                />
              ) : (
                <p className="muted">Loading…</p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

type Text = { title: string; markdown: string }

/** What an empty diff means depends on what was compared. */
function emptyText(version: VersionSummary, text: Text, against: 'previous' | 'current'): string {
  if (against === 'current') return 'This version is the same as the page now.'
  if (version.action === 'create' && !text.markdown) return 'Created as an empty page.'
  if (version.action === 'restore') return 'Same text as the version before.'
  return 'No changes to the text.'
}

/** A line diff with long unchanged stretches folded. `reverse` shows the version as the old side. */
function Diff({
  before,
  after,
  reverse,
  empty,
}: {
  before: Text
  after: Text
  reverse: boolean
  empty: string
}) {
  const [oldText, newText] = reverse ? [after, before] : [before, after]
  const parts = useMemo(
    () => diffLines(oldText.markdown, newText.markdown),
    [oldText.markdown, newText.markdown],
  )
  const titleChanged = oldText.title !== newText.title && oldText.title !== ''
  const changed = parts.some(p => p.added || p.removed)
  const rows: { kind: 'add' | 'del' | 'same' | 'fold'; text: string; key: string }[] = []
  parts.forEach((part, i) => {
    const lines = part.value.replace(/\n$/, '').split('\n')
    if (part.added || part.removed) {
      lines.forEach((text, j) => {
        rows.push({ kind: part.added ? 'add' : 'del', text, key: `${i}-${j}` })
      })
      return
    }
    const context = 3
    if (lines.length <= context * 2 + 1) {
      lines.forEach((text, j) => {
        rows.push({ kind: 'same', text, key: `${i}-${j}` })
      })
      return
    }
    const head = i === 0 ? [] : lines.slice(0, context)
    const tail = i === parts.length - 1 ? [] : lines.slice(-context)
    head.forEach((text, j) => {
      rows.push({ kind: 'same', text, key: `${i}-h${j}` })
    })
    rows.push({
      kind: 'fold',
      text: `${lines.length - head.length - tail.length} unchanged lines`,
      key: `${i}-f`,
    })
    tail.forEach((text, j) => {
      rows.push({ kind: 'same', text, key: `${i}-t${j}` })
    })
  })
  return (
    <div className="diff">
      {titleChanged && (
        <p className="diff-title">
          Title: <del>{oldText.title}</del> → <ins>{newText.title}</ins>
        </p>
      )}
      {!changed && !titleChanged ? (
        <p className="muted">{empty}</p>
      ) : (
        <pre className="diff-lines">
          {rows.map(row => (
            <div key={row.key} className={`line ${row.kind}`}>
              <span className="mark" aria-hidden="true">
                {row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '}
              </span>
              {row.kind === 'add' && <span className="visually-hidden">Added: </span>}
              {row.kind === 'del' && <span className="visually-hidden">Removed: </span>}
              {row.text || ' '}
            </div>
          ))}
        </pre>
      )}
    </div>
  )
}
