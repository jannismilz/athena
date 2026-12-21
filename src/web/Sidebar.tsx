/** The left column: space switcher, search and commands, page tree and the app's other places. */

import { createPage, PageTree } from './PageTree.tsx'
import { Link, navigate, pageHref, useLocation } from './router.tsx'
import { createSpace, deleteSpace, leaveSpace, renameSpace } from './spaceActions.ts'
import { Menu, MenuItem } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

export const isMac = navigator.platform.startsWith('Mac')

export function Sidebar({ onClose }: { onClose: () => void }) {
  const { user, spaces, space, canWrite, reloadSpaces, reloadPages, openPalette, openMembers } =
    useWorkspace()
  const location = useLocation()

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
          {space && <MenuItem onSelect={() => openMembers(space)}>Members…</MenuItem>}
          <MenuItem onSelect={() => createSpace(reloadSpaces)}>New space…</MenuItem>
          {space?.owner && (
            <>
              <MenuItem onSelect={() => renameSpace(space, reloadSpaces)}>
                Rename “{space.name}”…
              </MenuItem>
              <MenuItem danger onSelect={() => deleteSpace(space, reloadSpaces)}>
                Delete “{space.name}”…
              </MenuItem>
            </>
          )}
          {space && !space.owner && (
            <MenuItem
              danger
              onSelect={() => leaveSpace(space, { userId: user.id, spaces, reload: reloadSpaces })}
            >
              Leave “{space.name}”…
            </MenuItem>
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

      <button type="button" className="search-button" onClick={openPalette}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span>Search or command</span>
        <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
      </button>

      {space && (
        <>
          <div className="tree-head">
            <span>Pages</span>
            {canWrite && (
              <button
                type="button"
                className="icon-button"
                aria-label="New page"
                title="New page"
                onClick={() => createPage({ spaceId: space.id, parentId: null }, reloadPages)}
              >
                +
              </button>
            )}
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
        {user.role === 'admin' && (
          <Link href="/users" aria-current={here === '/users' ? 'page' : undefined}>
            Users
          </Link>
        )}
      </div>
    </nav>
  )
}
