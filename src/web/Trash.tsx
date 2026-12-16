/** `/trash`: pages you deleted, with their subpages. Restore them or delete them for good. */

import { useCallback, useEffect, useState } from 'react'
import { api, errorText, type TrashItem } from './api.ts'
import { confirm, fullTime, notify, timeAgo } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

export function Trash() {
  const { reloadPages } = useWorkspace()
  const [items, setItems] = useState<TrashItem[] | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(() => api.trash().then(setItems, e => setError(errorText(e))), [])
  useEffect(() => {
    void load()
  }, [load])

  const act = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work()
      notify(done)
      await Promise.all([load(), reloadPages()])
    } catch (e) {
      notify(errorText(e), { error: true })
    }
  }

  const restore = (item: TrashItem) =>
    act(async () => {
      const page = await api.restoreTrash(item.id)
      notify(`Restored to ${page.path}`)
    }, 'Restored')

  const purge = async (item: TrashItem) => {
    const ok = await confirm(
      'Delete for good?',
      `“${item.title}”${item.subpages ? ` and its ${item.subpages} subpage${item.subpages === 1 ? '' : 's'}` : ''} and the whole history will be gone. This cannot be undone.`,
      { action: 'Delete for good', danger: true },
    )
    if (ok) await act(() => api.purgeTrash(item.id), 'Deleted for good')
  }

  const empty = async () => {
    const ok = await confirm(
      'Empty the trash?',
      'Every page in the trash and its history will be gone. This cannot be undone.',
      { action: 'Empty trash', danger: true },
    )
    if (ok) await act(() => api.emptyTrash(), 'Trash emptied')
  }

  return (
    <div className="plain-page">
      <header className="plain-head">
        <h1>Trash</h1>
        {!!items?.length && (
          <button type="button" className="button danger" onClick={empty}>
            Empty trash
          </button>
        )}
      </header>
      {error && <p className="error">{error}</p>}
      {!items && !error && <p className="muted">Loading…</p>}
      {items?.length === 0 && <p className="empty">The trash is empty.</p>}
      {!!items?.length && (
        <ul className="list">
          {items.map(item => (
            <li key={item.id} className="list-row">
              <div className="list-main">
                <span className="list-title">{item.title}</span>
                <span className="list-detail">
                  {item.spaceName} · was at {item.path}
                  {item.subpages
                    ? ` · with ${item.subpages} subpage${item.subpages === 1 ? '' : 's'}`
                    : ''}{' '}
                  · <span title={fullTime(item.deletedAt)}>deleted {timeAgo(item.deletedAt)}</span>
                </span>
              </div>
              <div className="list-actions">
                <button type="button" className="button" onClick={() => restore(item)}>
                  Restore
                </button>
                <button type="button" className="button danger-quiet" onClick={() => purge(item)}>
                  Delete for good
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">
        Deleted pages stay here until you delete them. AI clients can move pages to the trash but
        never empty it.
      </p>
    </div>
  )
}
