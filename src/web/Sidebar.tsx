/** The left column: space switcher, search, page tree and the app's other places. */

import { api, errorText, type Space } from './api.ts'
import { createPage, PageTree } from './PageTree.tsx'
import { Link, navigate, pageHref, pathFromHref, useLocation } from './router.tsx'
import { confirm, Menu, MenuItem, notify, prompt } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

export const isMac = navigator.platform.startsWith('Mac')

export async function createSpace(reload: () => Promise<void>): Promise<void> {
  const name = await prompt('New space', { action: 'Create' })
  if (!name) return
  try {
    const space = await api.createSpace(name)
    await reload()
    navigate(pageHref(space.slug))
  } catch (error) {
    notify(errorText(error), { error: true })
  }
}

export function Sidebar({ onClose }: { onClose: () => void }) {
  const { spaces, space, reloadSpaces, reloadPages, openSearch } = useWorkspace()
  const location = useLocation()

  const renameSpace = async (target: Space) => {
    const name = await prompt('Rename space', { value: target.name, action: 'Rename' })
    if (!name || name === target.name) return
    try {
      const renamed = await api.updateSpace(target.id, { name })
      await reloadSpaces()
      const path = pathFromHref(location.path)
      if (path && (path === target.slug || path.startsWith(`${target.slug}/`))) {
        const query = location.query.size ? `?${location.query}` : ''
        navigate(pageHref(renamed.slug + path.slice(target.slug.length)) + query, {
          replace: true,
        })
      }
    } catch (error) {
      notify(errorText(error), { error: true })
    }
  }

  const deleteSpace = async (target: Space) => {
    const ok = await confirm(
      `Delete “${target.name}”?`,
      'Only an empty space can be deleted, with nothing of it in the trash either.',
      { action: 'Delete space', danger: true },
    )
    if (!ok) return
    try {
      await api.deleteSpace(target.id)
      await reloadSpaces()
      notify('Space deleted')
      navigate('/')
    } catch (error) {
      notify(errorText(error), { error: true })
    }
  }

  const here = location.path
  return (
    <nav className="sidebar" aria-label="Wiki">
      <div className="sidebar-top">
        <Menu
          label="Switch space"
          className="space-switcher"
          button={
            <>
              <span className="space-mark" aria-hidden="true">
                {(space?.name ?? 'A').slice(0, 1).toUpperCase()}
              </span>
              <span className="space-name">{space?.name ?? 'Athena'}</span>
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </>
          }
        >
          {spaces.map(s => (
            <MenuItem key={s.id} onSelect={() => navigate(pageHref(s.slug))}>
              <span className={s.id === space?.id ? 'menu-check' : 'menu-nocheck'}>{s.name}</span>
            </MenuItem>
          ))}
          <hr />
          <MenuItem onSelect={() => createSpace(reloadSpaces)}>New space…</MenuItem>
          {space && (
            <>
              <MenuItem onSelect={() => renameSpace(space)}>Rename “{space.name}”…</MenuItem>
              <MenuItem danger onSelect={() => deleteSpace(space)}>
                Delete “{space.name}”…
              </MenuItem>
            </>
          )}
        </Menu>
        <button
          type="button"
          className="icon-button sidebar-close"
          aria-label="Close sidebar"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <button type="button" className="search-button" onClick={openSearch}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span>Search</span>
        <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
      </button>

      {space && (
        <>
          <div className="tree-head">
            <span>Pages</span>
            <button
              type="button"
              className="icon-button"
              aria-label="New page"
              title="New page"
              onClick={() => createPage({ spaceId: space.id, parentId: null }, reloadPages)}
            >
              +
            </button>
          </div>
          <PageTree />
        </>
      )}

      <div className="sidebar-foot">
        <Link href="/trash" aria-current={here === '/trash' ? 'page' : undefined}>
          Trash
        </Link>
        <Link href="/stats" aria-current={here === '/stats' ? 'page' : undefined}>
          Statistics
        </Link>
        <Link href="/settings" aria-current={here === '/settings' ? 'page' : undefined}>
          Settings
        </Link>
      </div>
    </nav>
  )
}
