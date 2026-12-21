/**
 * ⌘K / Ctrl+K: find a page or run a command. Page titles match at once, the text of every page
 * as you type; `>` lists only commands. Arrow keys move, Enter opens or runs.
 * What is listed, and in which order, is decided in palette.ts.
 */

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { api, errorText, type PageSummary, type SearchHit } from './api.ts'
import { type Command, pageCommands } from './commands.ts'
import { createPage } from './PageTree.tsx'
import { type AppActions, allCommands, type Entry, paletteResults, parseQuery } from './palette.ts'
import { navigate, pageHref, pathFromHref, useLocation } from './router.tsx'
import { clearDrafts } from './saver.ts'
import { createSpace, deleteSpace, leaveSpace, renameSpace } from './spaceActions.ts'
import { setTheme } from './theme.ts'
import { Modal, notify } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

/** A real form post, as the settings page sends: the server ends the session. */
function logOut(): void {
  clearDrafts()
  const form = document.createElement('form')
  form.method = 'post'
  form.action = '/logout'
  document.body.append(form)
  form.submit()
}

export function Palette({ onClose }: { onClose: () => void }) {
  const { user, spaces, space, canWrite, pages, reloadSpaces, reloadPages, openMembers } =
    useWorkspace()
  const location = useLocation()
  const [query, setQuery] = useState('')
  const [all, setAll] = useState<PageSummary[] | null>(null)
  // The hits and the query they answer, so a finished search is told from a running one.
  const [found, setFound] = useState<{ text: string; hits: SearchHit[] } | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Titles of every space, for instant jumps.
  useEffect(() => {
    Promise.all(spaces.map(s => api.pages(s.id).catch(() => []))).then(lists =>
      setAll(lists.flat()),
    )
  }, [spaces])

  const { commandsOnly, text } = parseQuery(query)
  const searchText = !commandsOnly && text.length >= 2 ? text : ''

  // The text search, a moment after you stop typing.
  useEffect(() => {
    if (!searchText) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      api.search(searchText, controller.signal).then(
        hits => setFound({ text: searchText, hits: Array.isArray(hits) ? hits : [] }),
        () => {
          // A failed search counts as finished; an aborted one belongs to an old query.
          if (!controller.signal.aborted) setFound({ text: searchText, hits: [] })
        },
      )
    }, 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [searchText])

  const searching = Boolean(searchText) && found?.text !== searchText

  const pagePath = pathFromHref(location.path)
  const openPage = pages.find(p => p.path === pagePath) ?? null
  const actions: AppActions = {
    newPage: (target, title) => createPage(target, reloadPages, title),
    newSpace: name => createSpace(reloadSpaces, name),
    openSpace: s => navigate(pageHref(s.slug)),
    open: path => navigate(path),
    members: openMembers,
    renameSpace: s => renameSpace(s, reloadSpaces),
    deleteSpace: s => deleteSpace(s, reloadSpaces),
    leaveSpace: s => leaveSpace(s, { userId: user.id, spaces, reload: reloadSpaces }),
    setTheme,
    logOut,
  }
  const commands = allCommands({
    spaces,
    space,
    canWrite,
    page: openPage,
    pageCommands: pageCommands(canWrite),
    actions,
    admin: user.role === 'admin',
  })

  const entries = paletteResults({
    query,
    pages: all ?? [],
    // The previous hits stay on screen while the next search runs.
    hits: searchText ? (found?.hits ?? []) : [],
    commands,
    // Until every title is known, a typed name might already exist.
    searching: searching || all === null,
  })

  // Remembered by key, so a late result does not move the selection to another entry.
  const at = entries.findIndex(e => e.key === selectedKey)
  const index = Math.max(at, 0)
  const selected = entries[index]

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  })

  const spaceName = useMemo(() => new Map(spaces.map(s => [s.slug, s.name])), [spaces])
  const where = (path: string) => {
    const [first, ...rest] = path.split('/')
    return [spaceName.get(first!) ?? first, ...rest.slice(0, -1)].join(' / ')
  }

  const run = (entry: Entry | undefined) => {
    if (!entry) return
    // Close first: commands such as Move… open a dialog of their own.
    onClose()
    if (entry.kind === 'page') {
      navigate(pageHref(entry.path))
      return
    }
    // The page's commands as they are now, should it have saved or moved since.
    const command: Command =
      pageCommands(canWrite).find(c => c.id === entry.command.id) ?? entry.command
    Promise.resolve()
      .then(() => command.run())
      .catch(error => notify(errorText(error), { error: true }))
  }

  const empty = commandsOnly
    ? 'No command found.'
    : searching
      ? 'Searching…'
      : text
        ? 'Nothing found.'
        : 'No pages yet.'

  return (
    <Modal label="Search or run a command" onClose={onClose} className="palette">
      <div className="palette-input">
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <input
          // biome-ignore lint/a11y/noAutofocus: the dialog exists to type a search
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={selected ? `palette-${index}` : undefined}
          aria-label="Search or run a command"
          placeholder="Search or run a command…"
          value={query}
          onChange={event => {
            setQuery(event.target.value)
            // A changed query selects the first entry.
            setSelectedKey(null)
          }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              if (!entries.length) return
              const step = event.key === 'ArrowDown' ? 1 : -1
              setSelectedKey(entries[(index + step + entries.length) % entries.length]!.key)
            } else if (event.key === 'Enter') {
              event.preventDefault()
              run(selected)
            }
          }}
        />
        {searching && <span className="spinner" role="status" aria-label="Searching" />}
      </div>
      <div
        className="palette-results"
        id="palette-results"
        role="listbox"
        aria-label="Results"
        ref={listRef}
      >
        {entries.map((entry, i) => (
          <Fragment key={entry.key}>
            {entry.group !== entries[i - 1]?.group && (
              <div role="presentation" className="palette-group">
                {entry.group}
              </div>
            )}
            <div
              id={`palette-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === index}
              className={entry.kind === 'command' && entry.command.danger ? 'danger' : undefined}
              onMouseMove={() => i !== index && setSelectedKey(entry.key)}
              onClick={() => run(entry)}
              onKeyDown={() => {}}
            >
              {entry.kind === 'page' ? (
                <>
                  <span className="result-title">{entry.title}</span>
                  <span className="result-detail">
                    {[where(entry.path), ...entry.headings].filter(Boolean).join(' / ')}
                  </span>
                  {entry.snippet && <span className="result-snippet">{entry.snippet}</span>}
                </>
              ) : (
                <span className="result-title">{entry.command.title}</span>
              )}
            </div>
          </Fragment>
        ))}
        {!entries.length && <div className="palette-empty">{empty}</div>}
      </div>
      <div className="palette-foot">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> to move
        </span>
        <span>
          <kbd>Enter</kbd> to open
        </span>
        <span>
          <kbd>&gt;</kbd> for commands
        </span>
        <span>
          <kbd>Esc</kbd> to close
        </span>
      </div>
    </Modal>
  )
}
