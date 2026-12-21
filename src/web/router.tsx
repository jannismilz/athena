/**
 * A tiny router over the History API: the app has a handful of routes, so a library would add
 * more than it saves.
 */

import { type AnchorHTMLAttributes, type MouseEvent, useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of listeners) listener()
}
window.addEventListener('popstate', notify)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const snapshot = () => location.pathname + location.search

export type Location = { path: string; query: URLSearchParams; href: string }

let cached: Location | undefined
function read(): Location {
  const href = snapshot()
  if (cached?.href !== href) {
    cached = { path: location.pathname, query: new URLSearchParams(location.search), href }
  }
  return cached
}

export function useLocation(): Location {
  return useSyncExternalStore(subscribe, read)
}

export function navigate(href: string, options: { replace?: boolean } = {}): void {
  if (href === snapshot()) return
  if (options.replace) history.replaceState(null, '', href)
  else history.pushState(null, '', href)
  notify()
  if (!options.replace) window.scrollTo(0, 0)
}

/** `/p/<path>` for a page or space path like `work/servers/dns`. */
export function pageHref(path: string, view?: 'history' | 'print'): string {
  const encoded = path
    .split('/')
    .map(part => encodeURIComponent(part))
    .join('/')
  return `/p/${encoded}${view ? `?view=${view}` : ''}`
}

/** The page path of an address, or null: `/p/work/dns` gives `work/dns`. */
export function pathFromHref(pathname: string): string | null {
  if (!pathname.startsWith('/p/')) return null
  const rest = pathname
    .slice(3)
    .split('/')
    .filter(Boolean)
    .map(part => decodeURIComponent(part))
    .join('/')
  return rest || null
}

/** A normal link that the app handles itself, unless opened in a new tab. */
export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const handle = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !href
    )
      return
    event.preventDefault()
    navigate(href)
  }
  return <a href={href} onClick={handle} {...rest} />
}
