/** Move a page, with its subpages, to another parent or space. */

import { useEffect, useState } from 'react'
import { api, errorText, type Page, type PageSummary } from './api.ts'
import { Modal, notify } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

export function MoveDialog({
  page,
  onClose,
  onMoved,
}: {
  page: Page
  onClose: () => void
  onMoved: (page: Page) => void
}) {
  const { spaces } = useWorkspace()
  // A page can only go where you can write.
  const targets = spaces.filter(s => s.level === 'write')
  const [spaceId, setSpaceId] = useState(page.spaceId)
  const [pages, setPages] = useState<PageSummary[] | null>(null)
  const [parentId, setParentId] = useState<number | null>(page.parentId)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setPages(null)
    api.pages(spaceId).then(setPages, error => notify(errorText(error), { error: true }))
  }, [spaceId])

  // A page cannot move into itself or its subpages.
  const candidates = (pages ?? []).filter(
    p => p.id !== page.id && !p.path.startsWith(`${page.path}/`),
  )
  const depth = (p: PageSummary) => p.path.split('/').length - 2

  const move = async () => {
    setBusy(true)
    try {
      const moved = await api.movePage(page.id, { spaceId, parentId })
      notify('Moved')
      onMoved(moved)
    } catch (error) {
      notify(errorText(error), { error: true })
      setBusy(false)
    }
  }

  return (
    <Modal label="Move page" onClose={onClose} className="ask">
      <form
        onSubmit={event => {
          event.preventDefault()
          void move()
        }}
      >
        <h2>Move “{page.title}”</h2>
        <label className="field">
          <span>Space</span>
          <select
            value={spaceId}
            onChange={event => {
              setSpaceId(Number(event.target.value))
              setParentId(null)
            }}
          >
            {targets.map(space => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Inside</span>
          <select
            value={parentId ?? ''}
            disabled={!pages}
            onChange={event => setParentId(event.target.value ? Number(event.target.value) : null)}
          >
            <option value="">Top level of the space</option>
            {candidates.map(p => (
              <option key={p.id} value={p.id}>
                {'  '.repeat(depth(p))}
                {p.title}
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy || !pages}>
            Move
          </button>
        </div>
      </form>
    </Modal>
  )
}
