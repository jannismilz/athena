/**
 * The page width you read with, kept with your account so it follows you to every browser:
 * your default for every page. The session brings it; a change shows at once and is saved in the
 * background, and put back if the save fails. A page's own width (`Page.width`) wins over it.
 */

import { useSyncExternalStore } from 'react'
import { api, errorText, type PageWidth, type Widths } from './api.ts'
import { notify } from './ui.tsx'

export type Width = PageWidth

let widths: Widths = { default: 'normal' }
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

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

/** Your default, kept current when the settings change it. */
export function useWidth(): Width {
  return useSyncExternalStore(subscribe, () => widths.default)
}
