/**
 * Small shared UI: modal prompts and confirms you can await, short notices, and a modal
 * wrapper around the native <dialog> (focus trap and Escape for free).
 */

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

// ── A tiny store ──────────────────────────────────────────────────────────

function store<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next: T) {
      value = next
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

// ── Modal ─────────────────────────────────────────────────────────────────

export function Modal({
  label,
  onClose,
  className,
  children,
}: {
  label: string
  onClose: () => void
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={`modal ${className ?? ''}`}
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
      onMouseDown={event => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === ref.current) onClose()
      }}
    >
      {children}
    </dialog>
  )
}

// ── Prompt and confirm ────────────────────────────────────────────────────

type Ask =
  | {
      kind: 'prompt'
      title: string
      label: string
      value: string
      action: string
      resolve: (value: string | null) => void
    }
  | {
      kind: 'confirm'
      title: string
      message: string
      action: string
      danger: boolean
      resolve: (ok: boolean) => void
    }

const asks = store<Ask | null>(null)

export function prompt(
  title: string,
  options: { label?: string; value?: string; action?: string } = {},
): Promise<string | null> {
  return new Promise(resolve =>
    asks.set({
      kind: 'prompt',
      title,
      label: options.label ?? 'Name',
      value: options.value ?? '',
      action: options.action ?? 'Save',
      resolve,
    }),
  )
}

export function confirm(
  title: string,
  message: string,
  options: { action?: string; danger?: boolean } = {},
): Promise<boolean> {
  return new Promise(resolve =>
    asks.set({
      kind: 'confirm',
      title,
      message,
      action: options.action ?? 'OK',
      danger: options.danger ?? false,
      resolve,
    }),
  )
}

function AskDialog({ ask }: { ask: Ask }) {
  const [value, setValue] = useState(ask.kind === 'prompt' ? ask.value : '')
  const close = (answer: boolean) => {
    asks.set(null)
    if (ask.kind === 'prompt') ask.resolve(answer && value.trim() ? value.trim() : null)
    else ask.resolve(answer)
  }
  return (
    <Modal label={ask.title} onClose={() => close(false)} className="ask">
      <form
        method="dialog"
        onSubmit={event => {
          event.preventDefault()
          close(true)
        }}
      >
        <h2>{ask.title}</h2>
        {ask.kind === 'prompt' ? (
          <label className="field">
            <span>{ask.label}</span>
            <input
              // biome-ignore lint/a11y/noAutofocus: the dialog exists to type this
              autoFocus
              value={value}
              onChange={event => setValue(event.target.value)}
              onFocus={event => event.target.select()}
            />
          </label>
        ) : (
          <p>{ask.message}</p>
        )}
        <div className="actions">
          <button type="button" className="button" onClick={() => close(false)}>
            Cancel
          </button>
          <button
            type="submit"
            className={`button ${ask.kind === 'confirm' && ask.danger ? 'danger' : 'primary'}`}
            // biome-ignore lint/a11y/noAutofocus: confirm dialogs focus their action
            autoFocus={ask.kind === 'confirm'}
            disabled={ask.kind === 'prompt' && !value.trim()}
          >
            {ask.action}
          </button>
        </div>
      </form>
    </Modal>
  )
}

// ── Notices ───────────────────────────────────────────────────────────────

type Notice = { id: number; text: string; error: boolean }
const notices = store<Notice[]>([])
let nextNotice = 1

export function notify(text: string, options: { error?: boolean } = {}): void {
  const notice = { id: nextNotice++, text, error: options.error ?? false }
  notices.set([...notices.get(), notice])
  setTimeout(
    () => notices.set(notices.get().filter(n => n.id !== notice.id)),
    notice.error ? 6000 : 2500,
  )
}

/** Copies text and says whether that worked. */
export async function copyText(text: string, done = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    notify(done)
  } catch {
    notify('The clipboard is not available here.', { error: true })
  }
}

/** Renders the open prompt or confirm and the notices. Mount once. */
export function UiHost() {
  const ask = useSyncExternalStore(asks.subscribe, asks.get)
  const list = useSyncExternalStore(notices.subscribe, notices.get)
  return (
    <>
      {ask && <AskDialog key={ask.title + ask.kind} ask={ask} />}
      <div className="notices" role="status" aria-live="polite">
        {list.map(n => (
          <div key={n.id} className={`notice ${n.error ? 'error' : ''}`}>
            {n.text}
          </div>
        ))}
      </div>
    </>
  )
}

// ── Menus ─────────────────────────────────────────────────────────────────

/** A button that opens a small menu below it. Closes on outside click and Escape. */
export function Menu({
  label,
  button,
  className,
  align = 'left',
  children,
}: {
  label: string
  button: ReactNode
  className?: string
  align?: 'left' | 'right'
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        ref.current?.querySelector<HTMLButtonElement>('button')?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    // Focus the first item, so the menu works from the keyboard.
    ref.current?.querySelector<HTMLElement>('[role=menu] [role=menuitem]')?.focus()
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const onMenuKey = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [
      ...(ref.current?.querySelectorAll<HTMLElement>('[role=menu] [role=menuitem]') ?? []),
    ]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown' ? at + 1 : at - 1
    items[(next + items.length) % items.length]?.focus()
  }
  return (
    <div className={`menu-wrap ${className ?? ''}`} ref={ref}>
      <button
        type="button"
        className="icon-button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {button}
      </button>
      {open && (
        <div role="menu" className={`menu ${align}`} onKeyDown={onMenuKey}>
          <CloseMenu.Provider value={() => setOpen(false)}>{children}</CloseMenu.Provider>
        </div>
      )}
    </div>
  )
}

const CloseMenu = createContext(() => {})

/** A menu entry. The menu closes before `onSelect` runs. */
export function MenuItem({
  onSelect,
  danger,
  children,
}: {
  onSelect: () => unknown
  danger?: boolean
  children: ReactNode
}) {
  const close = useContext(CloseMenu)
  return (
    <button
      type="button"
      role="menuitem"
      className={`menu-item ${danger ? 'danger' : ''}`}
      onClick={() => {
        close()
        void onSelect()
      }}
    >
      {children}
    </button>
  )
}

/** "3 minutes ago", "yesterday", or a date. */
export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime()
  const seconds = Math.round((Date.now() - then) / 1000)
  if (seconds < 45) return 'just now'
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  if (seconds < 3600) return format.format(-Math.round(seconds / 60), 'minute')
  if (seconds < 86400) return format.format(-Math.round(seconds / 3600), 'hour')
  if (seconds < 86400 * 7) return format.format(-Math.round(seconds / 86400), 'day')
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export function fullTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
