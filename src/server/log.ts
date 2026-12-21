/** One JSON object per line, so `docker logs` stays greppable. */

type Level = 'info' | 'warn' | 'error'

function emit(level: Level, message: string, fields?: Record<string, unknown>): void {
  if (process.env.NODE_ENV === 'test' && level === 'info') return
  const line = JSON.stringify({ ts: new Date().toISOString(), level, message, ...fields })
  if (level === 'info') console.log(line)
  else console.error(line)
}

export const log = {
  info: (message: string, fields?: Record<string, unknown>) => emit('info', message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => emit('warn', message, fields),
  error: (message: string, fields?: Record<string, unknown>) => emit('error', message, fields),
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
