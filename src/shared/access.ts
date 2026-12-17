/**
 * What an AI login may do: one default level and exceptions per space. Shared by
 * the server, which enforces it, and the settings, which describe it.
 */

export type Level = 'none' | 'read' | 'write'

/** Keys of `spaces` are space ids. A space without an entry uses the default. */
export type Access = { default: Level; spaces: Record<string, Level> }

export const LEVELS: readonly Level[] = ['none', 'read', 'write']

export const LEVEL_LABELS: Record<Level, string> = {
  none: 'No access',
  read: 'Read',
  write: 'Read and write',
}

/** What every login had before permissions existed, and the starting value for a new one. */
export const FULL_ACCESS: Access = Object.freeze({
  default: 'write',
  spaces: Object.freeze({}) as Record<string, Level>,
}) as Access

export function levelFor(access: Access, spaceId: number): Level {
  return access.spaces[String(spaceId)] ?? access.default
}

const EVERYWHERE: Record<Level, string> = {
  none: 'No access anywhere',
  read: 'Read everywhere',
  write: 'Read and write everywhere',
}

/**
 * One line for the settings: `Read everywhere, except: Work (read and write),
 * Private (no access)`. Only spaces that exist and differ from the default count.
 */
export function describeAccess(
  access: Access,
  spaces: ReadonlyArray<{ id: number; name: string }>,
): string {
  const exceptions = spaces
    .map(space => ({ space, level: levelFor(access, space.id) }))
    .filter(({ level }) => level !== access.default)
    .map(({ space, level }) => `${space.name} (${LEVEL_LABELS[level].toLowerCase()})`)
  const base = EVERYWHERE[access.default]
  return exceptions.length ? `${base}, except: ${exceptions.join(', ')}` : base
}
