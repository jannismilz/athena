/**
 * One page, editable in place: title, text, outline, save status, the page's width and the page
 * menu. In a space you can only read, the same page without anything that would change it: the
 * editor is read-only, the title is text, nothing is ever saved and the menu offers only what reads.
 */

import { useEffect, useReducer, useRef, useState } from 'react'
import { parse, serialize } from '../shared/markdown.ts'
import { api, errorText, type Page, type PageSummary, type PageWidth } from './api.ts'
import { type Command, usePageCommands } from './commands.ts'
import { PageEditor, usePageEditor } from './Editor.tsx'
import { downloadText, markdownFile } from './export.ts'
import { MoveDialog } from './MoveDialog.tsx'
import { Outline } from './Outline.tsx'
import { Link, navigate, pageHref } from './router.tsx'
import { clearDraft, type Draft, PageSaver, readDraft, type SaveStatus } from './saver.ts'
import { confirm, copyText, fullTime, Menu, MenuItem, notify, timeAgo } from './ui.tsx'
import { useWidth } from './width.ts'
import { freshPage, LAST_PATH_KEY, useWorkspace } from './workspace.ts'

export function PageView({ page: initial, canWrite }: { page: Page; canWrite: boolean }) {
  const workspace = useWorkspace()
  const workspaceRef = useRef(workspace)
  workspaceRef.current = workspace
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const [title, setTitle] = useState(initial.title)
  const [path, setPath] = useState(initial.path)
  const [moving, setMoving] = useState(false)
  // The page's own width wins over the reader's setting.
  const [ownWidth, setOwnWidth] = useState<PageWidth | null>(initial.width)
  const readerWidth = useWidth()
  const width = ownWidth ?? readerWidth
  const widthSeq = useRef(0)
  const [draft, setDraft] = useState<Draft | null>(() => {
    // Text typed before you lost write access cannot be saved here any more.
    if (!canWrite) return null
    const found = readDraft(initial.id)
    if (found && found.markdown === initial.markdown && found.title === initial.title) {
      clearDraft(initial.id)
      return null
    }
    return found
  })
  const mounted = useRef(true)
  const slugTitle = useRef(initial.title)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const saverRef = useRef<PageSaver | null>(null)

  const editorState = usePageEditor(
    initial.markdown,
    () => {
      if (canWrite) saverRef.current?.touch()
    },
    canWrite,
  )
  const { editor } = editorState

  const moveTo = (newPath: string) => {
    if (!mounted.current) return
    setPath(newPath)
    localStorage.setItem(LAST_PATH_KEY, newPath)
    navigate(pageHref(newPath), { replace: true })
  }

  // The current address, to notice when a save or another view moved the page.
  const pathRef = useRef(initial.path)
  const follow = (page: Page) => {
    if (page.path === pathRef.current) return
    pathRef.current = page.path
    moveTo(page.path)
  }

  // The saver lives as long as this view, which is keyed by page id. For a reader it is never
  // touched, so it never saves; it only loads the page again when the tab comes back.
  const [saver] = useState(
    () =>
      new PageSaver(initial, {
        markdown: () => serialize(editor.getJSON()),
        saved: page => {
          workspaceRef.current.patchPage(page)
          follow(page)
        },
        replace: page => {
          if (editor.isDestroyed) return
          editor.commands.setContent(parse(page.markdown), { emitUpdate: false })
          setTitle(page.title)
          setOwnWidth(page.width)
          slugTitle.current = page.title
          workspaceRef.current.patchPage(page)
          follow(page)
        },
        changed: rerender,
      }),
  )
  saverRef.current = saver

  // Somebody else moved the page (the tree, a rename elsewhere): follow its address.
  useEffect(() => {
    if (initial.path !== pathRef.current) {
      pathRef.current = initial.path
      setPath(initial.path)
      localStorage.setItem(LAST_PATH_KEY, initial.path)
    }
  }, [initial.path])

  // Once per page: the address may change while it is open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    mounted.current = true
    localStorage.setItem(LAST_PATH_KEY, initial.path)
    if (freshPage.id === initial.id) {
      freshPage.id = 0
      if (freshPage.focus === 'text') editor.commands.focus('start')
      else {
        titleRef.current?.focus()
        titleRef.current?.select()
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (!canWrite) return
        saver.flushDraft()
        if (saver.dirty) void saver.save()
      } else void saver.refresh()
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      saver.flushDraft()
      if (saver.dirty || saver.status === 'saving') event.preventDefault()
    }
    const onOnline = () => saver.online()
    const onPageHide = () => saver.flushDraft()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('online', onOnline)
    return () => {
      mounted.current = false
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('online', onOnline)
      saver.dispose()
    }
  }, [saver, initial.id])

  const changeTitle = (value: string) => {
    const clean = value.replace(/\n/g, ' ')
    setTitle(clean)
    saver.setTitle(clean)
    if (clean.trim()) workspace.patchPage({ ...saver.page, title: clean.trim() })
  }

  const leaveTitle = () => {
    let current = title.trim()
    if (!current) {
      current = 'Untitled'
      changeTitle(current)
    }
    if (current !== slugTitle.current) {
      slugTitle.current = current
      void saver.save({ updateSlug: true })
    }
  }

  const restoreDraft = (found: Draft) => {
    editor.commands.setContent(parse(found.markdown), { emitUpdate: false })
    setTitle(found.title)
    saver.restoreDraft(found)
    setDraft(null)
  }

  const deletePage = async () => {
    const subpages = workspace.pages.filter(p => p.path.startsWith(`${path}/`)).length
    const ok = await confirm(
      'Move to trash?',
      subpages
        ? `“${title}” and its ${subpages} subpage${subpages === 1 ? '' : 's'} go to the trash. You can restore them from there.`
        : `“${title}” goes to the trash. You can restore it from there.`,
      { action: 'Move to trash', danger: true },
    )
    if (!ok) return
    try {
      await saver.save()
      await api.trashPage(initial.id)
      const parent = workspace.pages.find(p => p.id === saver.page.parentId)
      clearDraft(initial.id)
      notify('Moved to trash')
      navigate(parent ? pageHref(parent.path) : pageHref(path.split('/')[0]!))
      await workspace.reloadPages()
    } catch (error) {
      notify(errorText(error), { error: true })
    }
  }

  /** Shown at once; a failed save puts the width back. Only the latest click's answer counts. */
  const toggleWidth = async () => {
    const before = ownWidth
    const seq = ++widthSeq.current
    setOwnWidth(width === 'full' ? 'normal' : 'full')
    try {
      const page = await api.setPageWidth(initial.id, width === 'full' ? 'normal' : 'full')
      if (mounted.current && seq === widthSeq.current) setOwnWidth(page.width)
    } catch (error) {
      if (mounted.current && seq === widthSeq.current) setOwnWidth(before)
      notify(errorText(error), { error: true })
    }
  }

  const copyMarkdown = () => copyText(serialize(editor.getJSON()), 'Copied as Markdown')

  const openView = async (view: 'history' | 'print') => {
    if (canWrite) await saver.save()
    navigate(pageHref(path, view))
  }

  // The page menu and the command palette show this list.
  const commands: Command[] = [
    {
      id: 'history',
      group: 'This page',
      title: 'History',
      keywords: 'versions changes diff restore',
      run: () => openView('history'),
    },
    {
      id: 'export-pdf',
      group: 'This page',
      title: 'Export PDF',
      keywords: 'pdf print',
      run: () => openView('print'),
    },
    {
      id: 'export-markdown',
      group: 'This page',
      title: 'Export Markdown',
      keywords: 'md download file save',
      // From the screen, not the server: the title and text being typed are in the file.
      run: () => {
        const file = markdownFile(
          { title, slug: saver.page.slug },
          editor.getJSON(),
          location.origin,
        )
        downloadText(file.name, file.text)
      },
    },
    {
      id: 'copy-markdown',
      group: 'This page',
      title: 'Copy as Markdown',
      keywords: 'clipboard source',
      run: copyMarkdown,
    },
    {
      // This page's own width, for everyone who opens it. Settings has the default.
      id: 'width',
      group: 'This page',
      title: width === 'full' ? 'Normal width' : 'Full width',
      keywords: 'wide narrow layout column',
      writes: true,
      run: toggleWidth,
    },
    {
      id: 'move',
      group: 'This page',
      title: 'Move…',
      keywords: 'parent space',
      writes: true,
      run: () => setMoving(true),
    },
    {
      id: 'trash',
      group: 'This page',
      title: 'Move to trash',
      keywords: 'delete remove',
      danger: true,
      writes: true,
      run: deletePage,
    },
  ]
  usePageCommands(commands)
  const menu = commands.filter(c => canWrite || !c.writes)

  const conflict = saver.conflict
  return (
    <div className="page-shell">
      <header className="page-bar">
        <Breadcrumbs pages={workspace.pages} pageId={initial.id} path={path} title={title} />
        {canWrite ? (
          <>
            <StatusBadge status={saver.status} error={saver.error} page={saver.page} />
            <button
              type="button"
              className="icon-button"
              aria-label="Full width"
              aria-pressed={width === 'full'}
              title={width === 'full' ? 'Normal width for this page' : 'Full width for this page'}
              onClick={toggleWidth}
            >
              <WidthIcon full={width === 'full'} />
            </button>
          </>
        ) : (
          <span
            className="status status-read-only"
            title={`You can read this space, but not change it. Last saved ${fullTime(saver.page.updatedAt)} by ${saver.page.updatedBy}`}
          >
            Read only
          </span>
        )}
        <Menu label="Page actions" button={<Dots />} align="right">
          {menu.map(command => (
            <MenuItem key={command.id} danger={command.danger} onSelect={command.run}>
              {command.title}
            </MenuItem>
          ))}
        </Menu>
      </header>
      <div className="page-body" data-width={width}>
        <article className="page-column">
          {draft && (
            <div className="banner" role="alert">
              <span>Unsaved text from {timeAgo(draft.at)} was found on this device.</span>
              <span className="banner-actions">
                <button
                  type="button"
                  className="button primary"
                  onClick={() => restoreDraft(draft)}
                >
                  Restore it
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    clearDraft(initial.id)
                    setDraft(null)
                  }}
                >
                  Discard
                </button>
              </span>
            </div>
          )}
          {conflict && (
            <div className="banner conflict" role="alert">
              <span>
                {conflict.updatedBy === workspace.user.username ? (
                  'This page was changed in another tab while you were editing.'
                ) : (
                  <>
                    <strong>{conflict.updatedBy}</strong> changed this page while you were editing.
                  </>
                )}{' '}
                Your text is not saved yet. Both versions stay in the history.
              </span>
              <span className="banner-actions">
                <button
                  type="button"
                  className="button primary"
                  onClick={() => {
                    saver.keepMine()
                    editor.commands.focus()
                  }}
                >
                  Keep mine
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    saver.loadTheirs()
                    editor.commands.focus()
                  }}
                >
                  Load theirs
                </button>
              </span>
            </div>
          )}
          {canWrite ? (
            <textarea
              ref={titleRef}
              className="page-title"
              aria-label="Title"
              placeholder="Untitled"
              rows={1}
              value={title}
              onChange={event => changeTitle(event.target.value)}
              onBlur={leaveTitle}
              onKeyDown={event => {
                const atEnd = event.currentTarget.selectionStart === title.length
                if (event.key === 'Enter' || (event.key === 'ArrowDown' && atEnd)) {
                  event.preventDefault()
                  // Focus at once: Tiptap's focus command waits a frame, and the next keys
                  // would still land in the title.
                  editor.view.focus()
                  editor.commands.focus('start')
                }
              }}
            />
          ) : (
            <h1 className="page-title">{title}</h1>
          )}
          <PageEditor {...editorState} />
        </article>
        <aside className="page-aside">
          <Outline editor={editor} />
        </aside>
      </div>
      {moving && (
        <MoveDialog
          page={saver.page}
          onClose={() => setMoving(false)}
          onMoved={page => {
            setMoving(false)
            follow(page)
            void workspace.reloadPages()
          }}
        />
      )}
    </div>
  )
}

/** Arrows out to the edges for Full width, in from them for Normal width. */
function WidthIcon({ full }: { full: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1.5 3v10M14.5 3v10" />
      {full ? (
        <path d="M3.5 8H7M5 6l2 2-2 2M12.5 8H9M11 6 9 8l2 2" />
      ) : (
        <path d="M4 8h8M6 6 4 8l2 2M10 6l2 2-2 2" />
      )}
    </svg>
  )
}

function Dots() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <circle cx="3" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="13" cy="8" r="1.4" />
    </svg>
  )
}

const STATUS_TEXT: Record<SaveStatus, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  unsaved: 'Unsaved',
  offline: 'Offline',
  error: 'Not saved',
  conflict: 'Not saved',
}

function StatusBadge({ status, error, page }: { status: SaveStatus; error: string; page: Page }) {
  const detail =
    status === 'offline'
      ? 'Athena cannot be reached. Your text is kept on this device and saved when it is back.'
      : status === 'error'
        ? error
        : status === 'saved'
          ? `Saved ${fullTime(page.updatedAt)} by ${page.updatedBy}`
          : undefined
  return (
    <span className={`status status-${status}`} title={detail} role="status" aria-live="polite">
      <span className="status-dot" aria-hidden="true" />
      {STATUS_TEXT[status]}
      {status === 'error' && <span className="visually-hidden">: {error}</span>}
    </span>
  )
}

export function Breadcrumbs({
  pages,
  pageId,
  path,
  title,
}: {
  pages: PageSummary[]
  pageId: number
  path: string
  title: string
}) {
  const { space } = useWorkspace()
  const byId = new Map(pages.map(p => [p.id, p]))
  const trail: PageSummary[] = []
  for (let at = byId.get(byId.get(pageId)?.parentId ?? -1); at; at = byId.get(at.parentId ?? -1)) {
    trail.unshift(at)
  }
  const spaceSlug = path.split('/')[0] ?? ''
  return (
    <nav className="breadcrumbs" aria-label="Breadcrumbs">
      <Link href={pageHref(spaceSlug)}>{space?.slug === spaceSlug ? space.name : spaceSlug}</Link>
      {trail.map(p => (
        <span key={p.id}>
          <span className="sep">/</span>
          <Link href={pageHref(p.path)}>{p.title}</Link>
        </span>
      ))}
      <span className="sep">/</span>
      <span className="current" aria-current="page">
        {title.trim() || 'Untitled'}
      </span>
    </nav>
  )
}
