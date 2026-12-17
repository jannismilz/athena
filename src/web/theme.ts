/**
 * The theme setting (system, light or dark) and the theme actually on screen. The setting is
 * kept in localStorage and mirrored to `data-theme` on the root element, which the stylesheet
 * reads; public/theme.js applies it before the first paint.
 */

import { useSyncExternalStore } from 'react'

export type Theme = 'system' | 'light' | 'dark'
const THEME_KEY = 'athena.theme'

export function currentTheme(): Theme {
  const stored = localStorage.getItem(THEME_KEY)
  return stored === 'light' || stored === 'dark' ? stored : 'system'
}

export function setTheme(theme: Theme): void {
  localStorage.setItem(THEME_KEY, theme)
  document.documentElement.dataset.theme = theme
}

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

function resolvedTheme(): 'light' | 'dark' {
  // Read from the root element, not from storage: the print view sets it to light for itself.
  const theme = document.documentElement.dataset.theme
  if (theme === 'light' || theme === 'dark') return theme
  return darkQuery().matches ? 'dark' : 'light'
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  const query = darkQuery()
  query.addEventListener('change', onChange)
  return () => {
    observer.disconnect()
    query.removeEventListener('change', onChange)
  }
}

/** What is on screen now, with "system" resolved. Changes with the setting and with the OS. */
export function useResolvedTheme(): 'light' | 'dark' {
  return useSyncExternalStore(subscribe, resolvedTheme)
}

/** The setting itself, kept current when the palette or another view changes it. */
export function useThemeSetting(): Theme {
  return useSyncExternalStore(subscribe, currentTheme)
}
