/** The left column: space switcher, search and commands, page tree and the app's other places. */

import { createPage, PageTree } from './PageTree.tsx'
import { Link, navigate, pageHref, useLocation } from './router.tsx'
import { useSidebarLayout } from './sidebarLayout.ts'
import { createSpace, deleteSpace, leaveSpace, renameSpace } from './spaceActions.ts'
import { Menu, MenuItem } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

export const isMac = navigator.platform.startsWith('Mac')

/** The app's other places. `icon` is the path the compact layout draws in place of the label. */
const FOOT_LINKS = [
  {
    href: '/trash',
    label: 'Trash',
    icon: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.6 9h6.8l.6-9M6.7 7v4M9.3 7v4',
  },
  {
    href: '/stats',
    label: 'Statistics',
    icon: 'M2 13.5h12M3.5 13.5V9h2v4.5M7 13.5v-11h2v11M10.5 13.5V6h2v7.5',
  },
  {
    href: '/settings',
    label: 'Settings',
    icon: 'M6.8 3.6L6.9 1.8L9.1 1.8L9.2 3.6L10.3 4L11.6 2.9L13.1 4.4L12 5.7L12.4 6.8L14.2 6.9L14.2 9.1L12.4 9.2L12 10.3L13.1 11.6L11.6 13.1L10.3 12L9.2 12.4L9.1 14.2L6.9 14.2L6.8 12.4L5.7 12L4.4 13.1L2.9 11.6L4 10.3L3.6 9.2L1.8 9.1L1.8 6.9L3.6 6.8L4 5.7L2.9 4.4L4.4 2.9L5.7 4ZM10 8a2 2 0 1 1-4 0a2 2 0 1 1 4 0',
  },
  {
    href: '/users',
    label: 'Users',
    icon: 'M8.5 5a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0M1.5 13.5v-1a3 3 0 0 1 3-3h3a3 3 0 0 1 3 3v1M10.5 2.6a2.5 2.5 0 0 1 0 4.8M12 9.6a3 3 0 0 1 2.5 2.9v1',
    admin: true,
  },
]

export function Sidebar({ onClose }: { onClose: () => void }) {
  const { user, spaces, space, canWrite, reloadSpaces, reloadPages, openPalette, openMembers } =
    useWorkspace()
  const location = useLocation()
  const compact = useSidebarLayout() === 'compact'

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
          {space && <MenuItem onSelect={() => openMembers(space)}>Members</MenuItem>}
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

      <div className={`sidebar-foot ${compact ? 'compact' : ''}`}>
        {FOOT_LINKS.filter(link => !link.admin || user.role === 'admin').map(
          ({ href, label, icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={here === href ? 'page' : undefined}
              aria-label={compact ? label : undefined}
              title={compact ? label : undefined}
            >
              {compact ? (
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path d={icon} fill="none" stroke="currentColor" strokeWidth="1.4" />
                </svg>
              ) : (
                label
              )}
            </Link>
          ),
        )}
      </div>
    </nav>
  )
}
