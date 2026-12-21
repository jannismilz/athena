/** Creating, renaming, deleting and leaving a space, for the sidebar and the command palette. */

import { api, errorText, type Space } from './api.ts'
import { navigate, pageHref, pathFromHref } from './router.tsx'
import { confirm, notify, prompt } from './ui.tsx'

/** Asks for a name unless one is given, creates the space and opens it. */
export async function createSpace(reload: () => Promise<void>, name?: string): Promise<void> {
  const chosen = name ?? (await prompt('New space', { action: 'Create' }))
  if (!chosen) return
  try {
    const space = await api.createSpace(chosen)
    await reload()
    navigate(pageHref(space.slug))
  } catch (error) {
    notify(errorText(error), { error: true })
  }
}

export async function renameSpace(target: Space, reload: () => Promise<void>): Promise<void> {
  const name = await prompt('Rename space', { value: target.name, action: 'Rename' })
  if (!name || name === target.name) return
  try {
    const renamed = await api.updateSpace(target.id, { name })
    await reload()
    // An address in the space moves with it.
    const path = pathFromHref(location.pathname)
    if (path && (path === target.slug || path.startsWith(`${target.slug}/`))) {
      navigate(pageHref(renamed.slug + path.slice(target.slug.length)) + location.search, {
        replace: true,
      })
    }
  } catch (error) {
    notify(errorText(error), { error: true })
  }
}

export async function deleteSpace(target: Space, reload: () => Promise<void>): Promise<void> {
  const ok = await confirm(
    `Delete “${target.name}”?`,
    'Only an empty space can be deleted, with nothing of it in the trash either.',
    { action: 'Delete space', danger: true },
  )
  if (!ok) return
  try {
    await api.deleteSpace(target.id)
    await reload()
    notify('Space deleted')
    navigate('/')
  } catch (error) {
    notify(errorText(error), { error: true })
  }
}

/**
 * Leaves a space you are a member of, after asking, and opens another one. Only its owner can
 * add you again.
 */
export async function leaveSpace(
  target: Space,
  { userId, spaces, reload }: { userId: number; spaces: Space[]; reload: () => Promise<void> },
): Promise<void> {
  const ok = await confirm(
    `Leave “${target.name}”?`,
    'You can no longer read or change its pages. Only its owner can add you again.',
    { action: 'Leave space', danger: true },
  )
  if (!ok) return
  try {
    await api.removeMember(target.id, userId)
    await reload()
    notify(`You left “${target.name}”`)
    const next = spaces.find(s => s.id !== target.id)
    navigate(next ? pageHref(next.slug) : '/')
  } catch (error) {
    notify(errorText(error), { error: true })
  }
}
