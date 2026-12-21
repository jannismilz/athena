/**
 * Commands: things to do, as data. The page menu and the command palette show the same list, so
 * the two cannot drift apart.
 */

import { useEffect, useRef } from 'react'

export type Command = {
  id: string
  group: 'Create' | 'Go to' | 'This page' | 'Space' | 'App'
  title: string
  /** More words that find it: "pdf" for Export PDF. */
  keywords?: string
  danger?: boolean
  /** Changes the wiki, so it is left out where you can only read. */
  writes?: boolean
  /** Shown in the palette only when the query matches it, not in the full list. */
  onlyWhenMatched?: boolean
  /** The same command with a typed name, such as Create page “DNS setup” in Work. */
  named?: (name: string) => Command
  run: () => unknown
}

type Registered = { current: Command[] }
let registered: Registered | null = null

/** Offers the commands of the open page to the palette while the view is mounted. */
export function usePageCommands(commands: Command[]): void {
  // Updated on every render, so the palette runs today's functions with today's title and
  // address, not the ones from the first render.
  const ref = useRef(commands)
  ref.current = commands
  useEffect(() => {
    registered = ref
    return () => {
      // The next page may already have registered its own.
      if (registered === ref) registered = null
    }
  }, [])
}

/** The open page's commands; without `canWrite`, only those that change nothing. */
export function pageCommands(canWrite: boolean): Command[] {
  return (registered?.current ?? []).filter(c => canWrite || !c.writes)
}
