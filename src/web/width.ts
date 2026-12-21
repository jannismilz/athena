/**
 * How wide a page's text is: the reading column, or all the room there is. Kept in localStorage
 * and mirrored to `data-width` on the root element, which the stylesheet reads; public/theme.js
 * applies it before the first paint.
 */

import { useSyncExternalStore } from 'react'

export type Width = 'normal' | 'full'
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
