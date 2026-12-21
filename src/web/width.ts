/**
 * The reader's page width: how wide a page's text is when the page has no width of its own.
 * Kept in localStorage and mirrored to `data-width` on the root element, so every view that
 * shows it hears of a change. A page's own width (`Page.width`) wins over it.
 */

import { useSyncExternalStore } from 'react'
import type { PageWidth } from './api.ts'

export type Width = PageWidth
const WIDTH_KEY = 'athena.width'

export function currentWidth(): Width {
  return localStorage.getItem(WIDTH_KEY) === 'full' ? 'full' : 'normal'
}

export function setWidth(width: Width): void {
  localStorage.setItem(WIDTH_KEY, width)
  document.documentElement.dataset.width = width
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-width'] })
  return () => observer.disconnect()
}

/** The setting, kept current when the page menu, the palette or the settings change it. */
export function useWidth(): Width {
  return useSyncExternalStore(subscribe, currentWidth)
}
