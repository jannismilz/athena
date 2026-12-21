/** Name an AI login and choose what it can read and write: for a new token, or to edit one. */

import { useState } from 'react'
import {
  type Access,
  describeAccess,
  FULL_ACCESS,
  LEVEL_LABELS,
  LEVELS,
  type Level,
} from '../shared/access.ts'
import { type AiLoginInput, errorText, type Space } from './api.ts'
import { Modal } from './ui.tsx'

export function AiLoginDialog({
  title,
  action,
  spaces,
  initial,
  onSubmit,
  onClose,
}: {
  title: string
  action: string
  spaces: Space[]
  /** The login being edited. Without it, a new one with full access, as before permissions. */
  initial?: AiLoginInput
  /** Throws to keep the dialog open with the error. */
  onSubmit: (value: AiLoginInput) => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [access, setAccess] = useState<Access>(initial?.access ?? FULL_ACCESS)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const setSpace = (id: number, level: Level | '') => {
    const spaces = { ...access.spaces }
    if (level) spaces[String(id)] = level
    else delete spaces[String(id)]
    setAccess({ ...access, spaces })
  }

  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      await onSubmit({ name, access })
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  const renamed = initial !== undefined && name.trim() !== initial.name

  return (
    <Modal label={title} onClose={onClose} className="ask ai-login">
      <form
        onSubmit={event => {
          event.preventDefault()
          void submit()
        }}
      >
        <h2>{title}</h2>
        <label className="field">
          <span>Name, shown in the history as the author (such as Cursor)</span>
          <input
            // biome-ignore lint/a11y/noAutofocus: the dialog opens to name the AI
            autoFocus
            value={name}
            maxLength={60}
            required
            onChange={event => setName(event.target.value)}
          />
        </label>
        {renamed && <p className="small">Older changes keep the name they were made with.</p>}
        <label className="field">
          <span>Access to all spaces</span>
          <select
            value={access.default}
            onChange={event => setAccess({ ...access, default: event.target.value as Level })}
          >
            {LEVELS.map(level => (
              <option key={level} value={level}>
                {LEVEL_LABELS[level]}
              </option>
            ))}
          </select>
        </label>
        {spaces.length > 0 && (
          <fieldset className="space-levels">
            <legend>Per space</legend>
            {spaces.map(space => (
              <label key={space.id} className="space-level">
                <span>{space.name}</span>
                <select
                  value={access.spaces[String(space.id)] ?? ''}
                  onChange={event => setSpace(space.id, event.target.value as Level | '')}
                >
                  <option value="">Default ({LEVEL_LABELS[access.default]})</option>
                  {LEVELS.map(level => (
                    <option key={level} value={level}>
                      {LEVEL_LABELS[level]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </fieldset>
        )}
        <p className="ai-login-summary" aria-live="polite">
          {describeAccess(access, spaces)}.
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy || !name.trim()}>
            {action}
          </button>
        </div>
      </form>
    </Modal>
  )
}
