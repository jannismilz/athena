/**
 * The page tree of a space: expand and collapse, add a subpage, and drag and drop to reorder
 * or to move a page under another one. In a space you can only read, only the first.
 * A click on a page's title opens the page and shows its subpages; only the arrow hides them.
 */

import { type DragEvent, useEffect, useMemo, useState } from 'react'
import { api, errorText, type PageSummary } from './api.ts'
import { Link, navigate, pageHref, pathFromHref, useLocation } from './router.tsx'
import { notify } from './ui.tsx'
import { freshPage, useWorkspace } from './workspace.ts'

const EXPANDED_KEY = 'athena.expanded'
const DRAG_TYPE = 'application/x-athena-page'

type Zone = 'before' | 'inside' | 'after'

function loadExpanded(): Set<number> {
  try {
    return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]') as number[])
  } catch {
    return new Set()
  }
}

/**
 * Create a page and open it. Without a title it is "Untitled" with the title selected, to type
 * the name; with one the cursor goes into the text.
 */
export async function createPage(
  target: { spaceId: number; parentId: number | null },
  reload: () => Promise<void>,
  title?: string,
): Promise<void> {
  try {
    const page = await api.createPage({ ...target, title: title ?? 'Untitled' })
    freshPage.id = page.id
    freshPage.focus = title ? 'text' : 'title'
    await reload()
    navigate(pageHref(page.path))
  } catch (error) {
    notify(errorText(error), { error: true })
  }
}

export function PageTree() {
  const { pages, space, canWrite, reloadPages } = useWorkspace()
  const location = useLocation()
  const [expanded, setExpanded] = useState(loadExpanded)
  const [dragging, setDragging] = useState<number | null>(null)
  const [drop, setDrop] = useState<{ id: number | null; zone: Zone } | null>(null)

  const children = useMemo(() => {
    const map = new Map<number | null, PageSummary[]>()
    for (const page of pages) map.set(page.parentId, [...(map.get(page.parentId) ?? []), page])
    return map
  }, [pages])
  const byId = useMemo(() => new Map(pages.map(p => [p.id, p])), [pages])

  const currentPath = pathFromHref(location.path)
  const current = pages.find(p => p.path === currentPath)

  // Open the way to the current page.
  useEffect(() => {
    if (!current) return
    setExpanded(old => {
      let changed = false
      const next = new Set(old)
      for (let at = byId.get(current.parentId ?? -1); at; at = byId.get(at.parentId ?? -1)) {
        if (!next.has(at.id)) {
          next.add(at.id)
          changed = true
        }
      }
      return changed ? next : old
    })
  }, [current, byId])

  useEffect(() => {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded]))
  }, [expanded])

  const toggle = (id: number) =>
    setExpanded(old => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  if (!space) return null

  const insideDragged = (id: number | null): boolean => {
    for (let at = id === null ? undefined : byId.get(id); at; at = byId.get(at.parentId ?? -1)) {
      if (at.id === dragging) return true
    }
    return false
  }

  const onDragOver = (event: DragEvent, id: number | null) => {
    if (dragging === null || !event.dataTransfer.types.includes(DRAG_TYPE)) return
    let zone: Zone = 'inside'
    if (id !== null) {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
      const y = (event.clientY - rect.top) / rect.height
      zone = y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'inside'
    }
    if (insideDragged(id)) {
      setDrop(null)
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (drop?.id !== id || drop.zone !== zone) setDrop({ id, zone })
  }

  const onDrop = async (event: DragEvent) => {
    event.preventDefault()
    const moving = dragging
    const target = drop
    setDragging(null)
    setDrop(null)
    if (moving === null || !target) return
    const page = byId.get(moving)
    if (!page) return
    let parentId: number | null
    let position: number | undefined
    if (target.id === null) parentId = null
    else if (target.zone === 'inside') {
      parentId = target.id
      setExpanded(old => new Set(old).add(target.id!))
    } else {
      const over = byId.get(target.id)!
      parentId = over.parentId
      const siblings = (children.get(parentId) ?? []).filter(p => p.id !== moving)
      position = siblings.findIndex(p => p.id === over.id) + (target.zone === 'after' ? 1 : 0)
    }
    try {
      const moved = await api.movePage(moving, { parentId, position })
      await reloadPages()
      // Follow the open page if it moved, itself or as a subpage.
      if (currentPath && moved.path !== page.path) {
        if (currentPath === page.path || currentPath.startsWith(`${page.path}/`)) {
          navigate(pageHref(moved.path + currentPath.slice(page.path.length)), { replace: true })
        }
      }
    } catch (error) {
      notify(errorText(error), { error: true })
    }
  }

  const renderLevel = (parentId: number | null, depth: number) => (
    <ul className="tree-level">
      {(children.get(parentId) ?? []).map(page => {
        const kids = children.get(page.id)
        const open = expanded.has(page.id)
        const zone = drop?.id === page.id ? drop.zone : null
        return (
          <li key={page.id}>
            {/* Dragging is for the mouse; the page menu's Move… does the same from the keyboard. */}
            {/* biome-ignore lint/a11y/noStaticElementInteractions: see above */}
            <div
              className={`tree-row ${page.id === current?.id ? 'current' : ''} ${zone ? `drop-${zone}` : ''} ${dragging === page.id ? 'dragging' : ''}`}
              style={{ paddingLeft: `${depth * 14 + 4}px` }}
              draggable={canWrite}
              onDragStart={event => {
                event.dataTransfer.setData(DRAG_TYPE, String(page.id))
                event.dataTransfer.effectAllowed = 'move'
                setDragging(page.id)
              }}
              onDragEnd={() => {
                setDragging(null)
                setDrop(null)
              }}
              onDragOver={event => onDragOver(event, page.id)}
              onDrop={onDrop}
            >
              {kids ? (
                <button
                  type="button"
                  className="tree-toggle"
                  aria-expanded={open}
                  aria-label={open ? `Collapse ${page.title}` : `Expand ${page.title}`}
                  onClick={() => toggle(page.id)}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="12"
                    height="12"
                    aria-hidden="true"
                    className={open ? 'open' : ''}
                  >
                    <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                </button>
              ) : (
                <span className="tree-toggle" aria-hidden="true" />
              )}
              <Link
                href={pageHref(page.path)}
                className="tree-link"
                aria-current={page.id === current?.id ? 'page' : undefined}
                draggable={false}
                // Opening a page shows what is in it. Only the arrow hides it again.
                onClick={() => {
                  if (kids && !open) setExpanded(old => new Set(old).add(page.id))
                }}
              >
                {page.title}
              </Link>
              {canWrite && (
                <button
                  type="button"
                  className="tree-add"
                  aria-label={`Add a subpage to ${page.title}`}
                  title="Add a subpage"
                  onClick={() => {
                    setExpanded(old => new Set(old).add(page.id))
                    void createPage({ spaceId: space.id, parentId: page.id }, reloadPages)
                  }}
                >
                  +
                </button>
              )}
            </div>
            {kids && open && renderLevel(page.id, depth + 1)}
          </li>
        )
      })}
    </ul>
  )

  return (
    <div className="tree">
      {pages.length ? renderLevel(null, 0) : <p className="tree-empty">No pages yet.</p>}
      {/* Dropping here moves a page to the top level, at the end. */}
      {canWrite && (
        // biome-ignore lint/a11y/noStaticElementInteractions: a drop target for the mouse
        <div
          className={`tree-root-drop ${drop?.id === null ? 'active' : ''}`}
          onDragOver={event => onDragOver(event, null)}
          onDragLeave={() => drop?.id === null && setDrop(null)}
          onDrop={onDrop}
        >
          {dragging !== null ? 'Move to top level' : ''}
        </div>
      )}
    </div>
  )
}
