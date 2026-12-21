/**
 * The page width you read with, kept with your account so it follows you to every browser: your
 * default for every page, and your own width for single pages, which wins over it. Nobody else
 * sees either. The session brings them; a change shows at once and is saved in the background,
 * and put back if the save fails.
 */

import { useSyncExternalStore } from 'react'
import { api, errorText, type PageWidth, type Widths } from './api.ts'
import { notify } from './ui.tsx'

export type Width = PageWidth

let widths: Widths = { default: 'normal', pages: {} }
const listeners = new Set<() => void>()
/** Counts the saves, so only the answer to the latest one replaces what is shown. */
let saves = 0

function show(next: Widths): void {
  widths = next
  for (const listener of listeners) listener()
}

/** From the session, before the first page opens. */
export function initWidths(next: Widths): void {
  show(next)
}

async function save(next: Widths, request: () => Promise<Widths>): Promise<void> {
  const before = widths
  const seq = ++saves
  show(next)
  try {
    const saved = await request()
    if (seq === saves) show(saved)
  } catch (error) {
    if (seq === saves) show(before)
    notify(errorText(error), { error: true })
  }
}

export function setWidth(width: Width): Promise<void> {
  return save({ ...widths, default: width }, () => api.setDefaultWidth(width))
}

/**
 * Your width for one page. The same as your default means no width of its own: the page follows
 * your default again when that changes.
 */
export function setPageWidth(pageId: number, width: Width): Promise<void> {
  const own = width === widths.default ? null : width
  const pages = { ...widths.pages }
  if (own) pages[pageId] = own
  else delete pages[pageId]
  return save({ ...widths, pages }, () => api.setPageWidth(pageId, own))
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

/** Your default, kept current when the settings change it. */
export function useWidth(): Width {
  return useSyncExternalStore(subscribe, () => widths.default)
}

/** How wide you read this page: its own width, or else your default. */
export function usePageWidth(pageId: number): Width {
  return useSyncExternalStore(subscribe, () => widths.pages[pageId] ?? widths.default)
}
