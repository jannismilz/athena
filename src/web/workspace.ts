/** What the whole app shares: who you are, the spaces, the current space and its page tree. */

import { createContext, useContext } from 'react'
import type { PageSummary, Space, User } from './api.ts'

export type Workspace = {
  /** Who is logged in. */
  user: User
  spaces: Space[]
  /** The space the sidebar shows. */
  space: Space | null
  /**
   * You can write in `space`. Without it the app offers no control that would change it; the
   * server's check is what protects, this only spares you a refusal.
   */
  canWrite: boolean
  /** The pages of `space` in tree order. */
  pages: PageSummary[]
  reloadSpaces: () => Promise<void>
  reloadPages: () => Promise<void>
  /** Show a saved title or address in the tree without loading it again. */
  patchPage: (page: PageSummary) => void
  openPalette: () => void
  /** Opens the members dialog of a space. */
  openMembers: (space: Space) => void
}

/** You can write in the space with this id. */
export function canWriteIn(spaces: Space[], spaceId: number): boolean {
  return spaces.some(s => s.id === spaceId && s.level === 'write')
}

export const WorkspaceContext = createContext<Workspace | null>(null)

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext)
  if (!workspace) throw new Error('useWorkspace outside the app')
  return workspace
}

/**
 * A page you just created, focused when it opens: its title selected, to name it, or the text
 * when it was created with a name.
 */
export const freshPage: { id: number; focus: 'title' | 'text' } = { id: 0, focus: 'title' }

export const LAST_PATH_KEY = 'athena.last'
