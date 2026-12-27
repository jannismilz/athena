/**
 * The sidebar layout: the links at its bottom as a list of names, or as one row of icons. Kept in
 * localStorage like the theme, so each browser has its own.
 */

import { useSyncExternalStore } from 'react'

export type SidebarLayout = 'normal' | 'compact'
const LAYOUT_KEY = 'athena.sidebar'

const listeners = new Set<() => void>()

function currentLayout(): SidebarLayout {
  return localStorage.getItem(LAYOUT_KEY) === 'compact' ? 'compact' : 'normal'
}

export function setSidebarLayout(layout: SidebarLayout): void {
  localStorage.setItem(LAYOUT_KEY, layout)
  for (const listener of listeners) listener()
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

/** Kept current when the settings change it. */
export function useSidebarLayout(): SidebarLayout {
  return useSyncExternalStore(subscribe, currentLayout)
}
