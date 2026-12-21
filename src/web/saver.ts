/**
 * Autosave for one open page: 1 second after the last change and at least every 5 seconds
 * while typing. Each save sends the revision it started from, so an AI's write in between is
 * never overwritten silently: the server answers 409 and the page shows Keep mine / Load
 * theirs. Unsaved text is also kept in localStorage until the server has it.
 */

import { ApiError, api, OfflineError, type Page } from './api.ts'

export type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'offline' | 'error' | 'conflict'

export type Draft = { title: string; markdown: string; baseRev: number; at: string }

const QUIET_MS = 1000
const MAX_WAIT_MS = 5000
const RETRY_MS = 5000
const DRAFT_MS = 300

const DRAFT_PREFIX = 'athena.draft.'
const draftKey = (pageId: number) => `${DRAFT_PREFIX}${pageId}`

/** On logout: the next person at this browser must not be offered your unsaved text. */
export function clearDrafts(): void {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(DRAFT_PREFIX)) localStorage.removeItem(key)
  }
}

export function readDraft(pageId: number): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(pageId))
    return raw ? (JSON.parse(raw) as Draft) : null
  } catch {
    return null
  }
}

export function clearDraft(pageId: number): void {
  localStorage.removeItem(draftKey(pageId))
}

type Callbacks = {
  /** The editor's current Markdown. Called at most once per save or draft write. */
  markdown: () => string
  /** A save went through. */
  saved: (page: Page) => void
  /** The server's page replaces what is on screen (Load theirs, or a refresh). */
  replace: (page: Page) => void
  /** Status or conflict changed. */
  changed: () => void
}

export class PageSaver {
  /** The page as the server last gave it. */
  page: Page
  status: SaveStatus = 'saved'
  error = ''
  /** The server's page when a save was refused because it changed meanwhile. */
  conflict: Page | null = null

  private title: string
  private baseRev: number
  /** Bumped on every change, so a save knows whether more came in while it ran. */
  private seq = 0
  private savedSeq = 0
  private inFlight: Promise<void> | null = null
  private again = false
  private slugWanted = false
  private quietTimer: ReturnType<typeof setTimeout> | undefined
  private maxTimer: ReturnType<typeof setTimeout> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private draftTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  constructor(
    page: Page,
    private readonly on: Callbacks,
  ) {
    this.page = page
    this.title = page.title
    this.baseRev = page.rev
  }

  get dirty(): boolean {
    return this.seq !== this.savedSeq
  }

  get busy(): boolean {
    return this.dirty || this.inFlight !== null || this.conflict !== null
  }

  /** The editor or the title changed. */
  touch(): void {
    this.seq++
    if (this.status === 'saved' || this.status === 'saving') this.setStatus('unsaved')
    this.writeDraftSoon()
    if (this.conflict) return
    clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => this.save(), QUIET_MS)
    this.maxTimer ??= setTimeout(() => this.save(), MAX_WAIT_MS)
  }

  setTitle(title: string): void {
    this.title = title
    this.touch()
  }

  /** Save now. `updateSlug` also moves the address to match the title. */
  save(options: { updateSlug?: boolean; keepalive?: boolean } = {}): Promise<void> {
    if (options.updateSlug) this.slugWanted = true
    this.clearTimers()
    if (this.conflict) return Promise.resolve()
    if (this.inFlight) {
      this.again = true
      return this.inFlight
    }
    this.inFlight = this.send(options.keepalive ?? false).finally(() => {
      this.inFlight = null
      if (this.again) {
        this.again = false
        void this.save({ keepalive: this.disposed })
      }
    })
    return this.inFlight
  }

  private async send(keepalive: boolean): Promise<void> {
    const seq = this.seq
    const markdown = this.on.markdown()
    const title = this.title.trim()
    const change: { title?: string; markdown?: string; baseRev: number; updateSlug?: boolean } = {
      baseRev: this.baseRev,
    }
    if (markdown !== this.page.markdown) change.markdown = markdown
    // A title cannot be empty: while it is, only the text is saved.
    if (title && title !== this.page.title) change.title = title
    const updateSlug = this.slugWanted && !!title
    if (updateSlug) change.updateSlug = true
    if (change.markdown === undefined && change.title === undefined && !updateSlug) {
      this.done(seq)
      return
    }

    this.slugWanted = false
    this.setStatus('saving')
    try {
      const page = await api.savePage(this.page.id, change, { keepalive })
      this.page = page
      this.baseRev = page.rev
      this.on.saved(page)
      this.done(seq)
    } catch (error) {
      if (updateSlug) this.slugWanted = true
      if (error instanceof ApiError && error.status === 409 && error.body.page) {
        this.conflict = error.body.page as Page
        this.writeDraft()
        this.setStatus('conflict')
      } else if (error instanceof OfflineError) {
        this.writeDraft()
        this.setStatus('offline')
        if (!this.disposed) this.retryTimer = setTimeout(() => this.save(), RETRY_MS)
      } else {
        this.writeDraft()
        this.error = error instanceof Error ? error.message : String(error)
        this.setStatus('error')
      }
    }
  }

  /** Everything up to `seq` is on the server. */
  private done(seq: number): void {
    this.savedSeq = Math.max(this.savedSeq, seq)
    if (this.dirty) {
      this.setStatus('unsaved')
      if (!this.disposed) this.quietTimer = setTimeout(() => this.save(), QUIET_MS)
      return
    }
    clearTimeout(this.draftTimer)
    clearDraft(this.page.id)
    this.setStatus('saved')
  }

  /** Overwrite the AI's version with what is on screen. Both stay in the history. */
  keepMine(): void {
    if (!this.conflict) return
    this.page = this.conflict
    this.baseRev = this.conflict.rev
    this.conflict = null
    this.seq++
    void this.save()
  }

  /** Drop what is on screen and show the AI's version. Yours stays in the history. */
  loadTheirs(): void {
    if (!this.conflict) return
    this.accept(this.conflict)
    this.conflict = null
    this.setStatus('saved')
  }

  /** Continue from a draft kept in localStorage. Its old base revision may lead to a conflict. */
  restoreDraft(draft: Draft): void {
    this.title = draft.title
    this.baseRev = draft.baseRev
    this.touch()
  }

  /** When the tab comes back: load the page again if it changed and nothing is unsaved. */
  async refresh(): Promise<void> {
    if (this.busy || this.disposed) return
    const seq = this.seq
    try {
      const page = await api.page(this.page.id)
      if (this.busy || seq !== this.seq || this.disposed) return
      if (page.rev !== this.baseRev || page.path !== this.page.path) {
        this.accept(page)
        this.changed()
      }
    } catch {
      // Offline or gone: keep what is on screen.
    }
  }

  /** The server's page becomes the screen and the base of the next save. */
  private accept(page: Page): void {
    this.page = page
    this.title = page.title
    this.baseRev = page.rev
    this.savedSeq = this.seq
    this.clearTimers()
    clearTimeout(this.draftTimer)
    clearDraft(page.id)
    this.on.replace(page)
  }

  /** The network is back: try again at once. */
  online(): void {
    if (this.status === 'offline') void this.save()
  }

  /** The page closes: send what is unsaved, and keep it locally in case that fails. */
  dispose(): void {
    if (this.dirty && !this.conflict) {
      this.writeDraft()
      void this.save({ keepalive: true })
    }
    this.disposed = true
    this.clearTimers()
    clearTimeout(this.draftTimer)
  }

  /** Before the tab goes away: keep unsaved text locally, synchronously. */
  flushDraft(): void {
    if (this.dirty || this.conflict) this.writeDraft()
  }

  private writeDraftSoon(): void {
    clearTimeout(this.draftTimer)
    this.draftTimer = setTimeout(() => this.writeDraft(), DRAFT_MS)
  }

  private writeDraft(): void {
    clearTimeout(this.draftTimer)
    const draft: Draft = {
      title: this.title,
      markdown: this.on.markdown(),
      baseRev: this.baseRev,
      at: new Date().toISOString(),
    }
    try {
      localStorage.setItem(draftKey(this.page.id), JSON.stringify(draft))
    } catch {
      // Storage full or blocked: the server save still runs.
    }
  }

  private clearTimers(): void {
    clearTimeout(this.quietTimer)
    clearTimeout(this.maxTimer)
    clearTimeout(this.retryTimer)
    this.quietTimer = this.maxTimer = this.retryTimer = undefined
  }

  private setStatus(status: SaveStatus): void {
    if (status !== 'error') this.error = ''
    this.status = status
    this.changed()
  }

  private changed(): void {
    if (!this.disposed) this.on.changed()
  }
}
