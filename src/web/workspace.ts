/** What the whole app shares: the spaces, the current space and its page tree. */

import { createContext, useContext } from 'react'
import type { PageSummary, Space } from './api.ts'

export type Workspace = {
  spaces: Space[]
  /** The space the sidebar shows. */
  space: Space | null
  /** The pages of `space` in tree order. */
  pages: PageSummary[]
  reloadSpaces: () => Promise<void>
  reloadPages: () => Promise<void>
  /** Show a saved title or address in the tree without loading it again. */
  patchPage: (page: PageSummary) => void
  openSearch: () => void
}

export const WorkspaceContext = createContext<Workspace | null>(null)

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext)
  if (!workspace) throw new Error('useWorkspace outside the app')
  return workspace
}

/** The page whose title should be focused when it opens: a page you just created. */
export const freshPage = { id: 0 }

export const LAST_PATH_KEY = 'athena.last'
