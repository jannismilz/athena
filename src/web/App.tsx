/** The app shell: sidebar, routes and the data every view shares. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError,
  api,
  errorText,
  type PageSummary,
  type Resolved,
  type Space,
  type User,
} from './api.ts'
import { History } from './History.tsx'
import { MembersDialog } from './MembersDialog.tsx'
import { createPage } from './PageTree.tsx'
import { PageView } from './PageView.tsx'
import { Palette } from './Palette.tsx'
import { Print } from './Print.tsx'
import { Link, navigate, pageHref, pathFromHref, useLocation } from './router.tsx'
import { Settings } from './Settings.tsx'
import { Sidebar } from './Sidebar.tsx'
import { Stats } from './Stats.tsx'
import { createSpace } from './spaceActions.ts'
import { Trash } from './Trash.tsx'
import { Users } from './Users.tsx'
import { UiHost } from './ui.tsx'
import { initWidths } from './width.ts'
import {
  canWriteIn,
  LAST_PATH_KEY,
  useWorkspace,
  type Workspace,
  WorkspaceContext,
} from './workspace.ts'

const SPACE_KEY = 'athena.space'

export function App() {
  const location = useLocation()
  const [user, setUser] = useState<User | null>(null)
  const [spaces, setSpaces] = useState<Space[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [pages, setPages] = useState<{ spaceId: number; list: PageSummary[] } | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [membersOf, setMembersOf] = useState<Space | null>(null)
  const lastSpace = useRef<Space | null>(null)

  const reloadSpaces = useCallback(async () => {
    try {
      setSpaces(await api.spaces())
      setLoadError('')
    } catch (error) {
      setLoadError(errorText(error))
    }
  }, [])
  // Someone else may have added you to a space, removed you or changed your level. Coming
  // back to the tab asks again, so that needs no reload.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void reloadSpaces()
    }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [reloadSpaces])
  // Who you are, loaded with the spaces. A username cannot change, so once is enough.
  const loadUser = useCallback(async () => {
    try {
      const session = await api.session()
      // Before the user, so the first page already opens at your width.
      initWidths(session.widths)
      setUser(session.user)
    } catch (error) {
      setLoadError(errorText(error))
    }
  }, [])
  const boot = useCallback(
    () => Promise.all([loadUser(), reloadSpaces()]).then(() => {}),
    [loadUser, reloadSpaces],
  )
  useEffect(() => {
    void boot()
  }, [boot])

  // The sidebar shows the space of the open page, or the one you used last.
  const routeSlug = pathFromHref(location.path)?.split('/')[0]
  const slug = routeSlug ?? localStorage.getItem(SPACE_KEY)
  const space =
    spaces?.find(s => s.slug === slug) ??
    spaces?.find(s => s.id === lastSpace.current?.id) ??
    spaces?.[0] ??
    null
  lastSpace.current = space
  useEffect(() => {
    if (space) localStorage.setItem(SPACE_KEY, space.slug)
  }, [space])

  const spaceId = space?.id
  const reloadPages = useCallback(async () => {
    if (spaceId === undefined) return
    try {
      setPages({ spaceId, list: await api.pages(spaceId) })
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) setLoadError(errorText(error))
    }
  }, [spaceId])
  useEffect(() => {
    void reloadPages()
  }, [reloadPages])

  const patchPage = useCallback((page: PageSummary) => {
    setPages(old => {
      if (!old || old.spaceId !== page.spaceId) return old
      const list = old.list.map(p =>
        p.id === page.id
          ? {
              ...p,
              title: page.title,
              slug: page.slug,
              path: page.path,
              rev: page.rev,
              updatedAt: page.updatedAt,
              updatedBy: page.updatedBy,
            }
          : p,
      )
      // A new address moves the subpages' addresses too.
      const old_ = old.list.find(p => p.id === page.id)
      if (old_ && old_.path !== page.path) {
        for (const p of list) {
          if (p.path.startsWith(`${old_.path}/`))
            p.path = page.path + p.path.slice(old_.path.length)
        }
      }
      return { ...old, list }
    })
  }, [])

  const openPalette = useCallback(() => setPaletteOpen(true), [])
  const openMembers = useCallback((target: Space) => setMembersOf(target), [])

  const workspace = useMemo<Workspace | null>(
    () =>
      user && {
        user,
        spaces: spaces ?? [],
        space,
        canWrite: space?.level === 'write',
        pages: pages && pages.spaceId === space?.id ? pages.list : [],
        reloadSpaces,
        reloadPages,
        patchPage,
        openPalette,
        openMembers,
      },
    [user, spaces, space, pages, reloadSpaces, reloadPages, patchPage, openPalette, openMembers],
  )

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        // Not on top of a confirmation or another dialog.
        if (document.querySelector('dialog[open]:not(.palette)')) return
        setPaletteOpen(open => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // On a narrow screen the sidebar closes when you go somewhere.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every navigation
  useEffect(() => setSidebarOpen(false), [location.href])

  const view = location.query.get('view')
  const pagePath = pathFromHref(location.path)

  if (spaces === null || workspace === null) {
    return loadError ? <FullError message={loadError} retry={boot} /> : <div className="boot" />
  }

  if (pagePath && view === 'print') {
    return (
      <WorkspaceContext.Provider value={workspace}>
        <PageRoute path={pagePath} view="print" />
        <UiHost />
      </WorkspaceContext.Provider>
    )
  }

  let content: React.ReactNode
  if (location.path === '/') content = <Home />
  else if (pagePath)
    content = <PageRoute path={pagePath} view={view === 'history' ? 'history' : 'page'} />
  else if (location.path === '/trash') content = <Trash />
  else if (location.path === '/stats') content = <Stats />
  else if (location.path === '/settings') content = <Settings />
  // A member gets the same answer as for any address that leads nowhere.
  else if (location.path === '/users' && workspace.user.role === 'admin') content = <Users />
  else content = <NotFound />

  return (
    <WorkspaceContext.Provider value={workspace}>
      <div className={`app ${sidebarOpen ? 'sidebar-open' : ''}`}>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <Sidebar onClose={() => setSidebarOpen(false)} />
        <button
          type="button"
          className="scrim"
          aria-label="Close sidebar"
          tabIndex={-1}
          onClick={() => setSidebarOpen(false)}
        />
        <div className="main-wrap">
          <div className="mobile-bar">
            <button
              type="button"
              className="icon-button"
              aria-label="Open sidebar"
              onClick={() => setSidebarOpen(true)}
            >
              <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
                <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </button>
            <span className="mobile-title">{space?.name ?? 'Athena'}</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Search or command"
              onClick={openPalette}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </button>
          </div>
          {loadError && (
            <div className="banner" role="alert">
              <span>{loadError}</span>
              <button
                type="button"
                className="button"
                onClick={() => void reloadSpaces().then(reloadPages)}
              >
                Try again
              </button>
            </div>
          )}
          <main id="main">{content}</main>
        </div>
        {paletteOpen && <Palette onClose={() => setPaletteOpen(false)} />}
        {membersOf && <MembersDialog space={membersOf} onClose={() => setMembersOf(null)} />}
      </div>
      <UiHost />
    </WorkspaceContext.Provider>
  )
}

/** `/`: the page you used last, or the first space, or a start page without any. */
function Home() {
  const { spaces, reloadSpaces } = useWorkspace()
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    const last = localStorage.getItem(LAST_PATH_KEY)
    const fallback = spaces[0] ? pageHref(spaces[0].slug) : null
    if (!last) {
      if (fallback) navigate(fallback, { replace: true })
      setChecked(true)
      return
    }
    api.resolve(last).then(
      found => navigate(pageHref(found.redirect ?? last), { replace: true }),
      () => {
        localStorage.removeItem(LAST_PATH_KEY)
        if (fallback) navigate(fallback, { replace: true })
        setChecked(true)
      },
    )
  }, [spaces])
  if (!checked || spaces.length) return null
  // A new user owns nothing and is in nothing: spaces are shared by their owners.
  return (
    <div className="empty-state">
      <h1>Welcome to Athena</h1>
      <p>
        You are not in a space yet. Create one, or ask the owner of a space to add you. Pages live
        in spaces, such as Work or Home.
      </p>
      <button type="button" className="button primary" onClick={() => createSpace(reloadSpaces)}>
        New space
      </button>
    </div>
  )
}

type Loaded = { key: string; view: string; resolved: Resolved }

/**
 * Resolves `/p/<path>` to a page or space. An old address is replaced with the current one.
 * While another address loads, the open page stays on screen, so a rename does not flicker.
 */
function PageRoute({ path, view }: { path: string; view: 'page' | 'history' | 'print' }) {
  const { spaces } = useWorkspace()
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<{ key: string; error: unknown } | null>(null)
  const key = `${view}:${path}`

  useEffect(() => {
    const controller = new AbortController()
    api.resolve(path, controller.signal).then(
      resolved => {
        if (resolved.redirect) {
          const query = view === 'page' ? '' : `?view=${view}`
          navigate(pageHref(resolved.redirect) + query, { replace: true })
        }
        setLoaded({ key, view, resolved })
        setError(null)
      },
      e => {
        if (controller.signal.aborted) return
        setError({ key, error: e })
      },
    )
    return () => controller.abort()
  }, [path, view, key])

  if (error?.key === key) {
    if (error.error instanceof ApiError && error.error.status === 404) return <NotFound />
    return <p className="load-error">{errorText(error.error)}</p>
  }
  // Another view of the page needs fresh data; another address of the same view does not.
  if (!loaded || loaded.view !== view) return <div className="loading" aria-busy="true" />
  const { resolved } = loaded
  if (resolved.kind === 'space') return <SpaceHome key={resolved.space.id} space={resolved.space} />
  if (view === 'history') return <History key={resolved.page.id} page={resolved.page} />
  if (view === 'print') return <Print key={resolved.page.id} page={resolved.page} />
  // Opened again when your level changes: the editor is made editable or read-only once.
  const canWrite = canWriteIn(spaces, resolved.page.spaceId)
  return (
    <PageView key={`${resolved.page.id}:${canWrite}`} page={resolved.page} canWrite={canWrite} />
  )
}

/** `/p/<space>`: the top pages of a space. */
function SpaceHome({ space }: { space: Extract<Resolved, { kind: 'space' }>['space'] }) {
  const workspace = useWorkspace()
  const top =
    workspace.space?.id === space.id ? workspace.pages.filter(p => p.parentId === null) : []
  return (
    <div className="plain-page">
      <header className="plain-head">
        <h1>{space.name}</h1>
        {canWriteIn(workspace.spaces, space.id) && (
          <button
            type="button"
            className="button primary"
            onClick={() => createPage({ spaceId: space.id, parentId: null }, workspace.reloadPages)}
          >
            New page
          </button>
        )}
      </header>
      {top.length ? (
        <ul className="list">
          {top.map(page => (
            <li key={page.id} className="list-row">
              <Link className="list-main" href={pageHref(page.path)}>
                <span className="list-title">{page.title}</span>
                <span className="list-detail">
                  Edited {new Date(page.updatedAt).toLocaleDateString()} by {page.updatedBy}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">This space has no pages yet.</p>
      )}
    </div>
  )
}

function NotFound() {
  return (
    <div className="empty-state">
      <h1>Not found</h1>
      <p>There is no page at this address. It may have been deleted; look in the trash.</p>
      <p>
        <Link className="button" href="/">
          Go home
        </Link>{' '}
        <Link className="button" href="/trash">
          Open trash
        </Link>
      </p>
    </div>
  )
}

function FullError({ message, retry }: { message: string; retry: () => Promise<void> }) {
  return (
    <div className="empty-state">
      <h1>Athena cannot be reached</h1>
      <p>{message}</p>
      <button type="button" className="button primary" onClick={() => void retry()}>
        Try again
      </button>
    </div>
  )
}
