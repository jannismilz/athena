/**
 * Who is in a space. Its owner adds and removes members, changes their level and hands the space
 * over; for everybody else the dialog is a plain list. Each change is saved at once.
 */

import { useCallback, useEffect, useState } from 'react'
import { LEVEL_LABELS } from '../shared/access.ts'
import { api, errorText, type MemberLevel, type Space, type SpaceMembers } from './api.ts'
import { confirm, Modal } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

const MEMBER_LEVELS: MemberLevel[] = ['read', 'write']

export function MembersDialog({ space, onClose }: { space: Space; onClose: () => void }) {
  const { user, reloadSpaces } = useWorkspace()
  const [members, setMembers] = useState<SpaceMembers | null>(null)
  const [users, setUsers] = useState<Array<{ id: number; username: string }>>([])
  const [adding, setAdding] = useState<{ userId: number | null; level: MemberLevel }>({
    userId: null,
    level: 'read',
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // From the list, not from `space`: it is fresh after a transfer.
  const owner = members?.owner.userId === user.id

  const load = useCallback(async () => {
    try {
      setMembers(await api.members(space.id))
    } catch (e) {
      setError(errorText(e))
    }
  }, [space.id])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!owner) return
    api.userNames().then(setUsers, e => setError(errorText(e)))
  }, [owner])

  /** Runs one change. An error stays in the dialog, which stays open. */
  const change = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await work()
      await load()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const makeOwner = async (member: { userId: number; username: string }) => {
    const ok = await confirm(
      `Make ${member.username} the owner?`,
      `${member.username} can then manage this space. You keep write access.`,
      { action: 'Make owner' },
    )
    if (!ok) return
    // Your own owner flag changed, so the menus change with it.
    await change(async () => {
      await api.transferSpace(space.id, member.userId)
      await reloadSpaces()
    })
  }

  const inSpace = new Set([members?.owner.userId, ...(members?.members.map(m => m.userId) ?? [])])
  const candidates = users.filter(u => !inSpace.has(u.id))
  const chosen = candidates.some(u => u.id === adding.userId)
    ? adding.userId
    : (candidates[0]?.id ?? null)

  return (
    <Modal label={`Members of ${space.name}`} onClose={onClose} className="ask members">
      <form
        onSubmit={event => {
          event.preventDefault()
          if (chosen === null) return
          void change(async () => {
            await api.setMember(space.id, chosen, adding.level)
            setAdding({ userId: null, level: 'read' })
          })
        }}
      >
        <h2>Members of “{space.name}”</h2>
        {!members && !error && <p className="muted">Loading…</p>}
        {members && (
          <ul className="member-list" aria-label="Members">
            <li className="member">
              <span className="member-name">{members.owner.username}</span>
              <span className="tag">Owner</span>
            </li>
            {members.members.map(member => (
              <li key={member.userId} className="member">
                <span className="member-name">{member.username}</span>
                {owner ? (
                  <>
                    <select
                      aria-label={`Level of ${member.username}`}
                      value={member.level}
                      disabled={busy}
                      onChange={event =>
                        void change(() =>
                          api.setMember(space.id, member.userId, event.target.value as MemberLevel),
                        )
                      }
                    >
                      {MEMBER_LEVELS.map(level => (
                        <option key={level} value={level}>
                          {LEVEL_LABELS[level]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      aria-label={`Make ${member.username} the owner`}
                      onClick={() => void makeOwner(member)}
                    >
                      Make owner
                    </button>
                    <button
                      type="button"
                      className="button danger-quiet"
                      disabled={busy}
                      aria-label={`Remove ${member.username}`}
                      onClick={() => void change(() => api.removeMember(space.id, member.userId))}
                    >
                      Remove
                    </button>
                  </>
                ) : (
                  <span className="member-level">{LEVEL_LABELS[member.level]}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {members && !members.members.length && (
          <p className="small">Nobody else is in this space yet.</p>
        )}
        {owner && candidates.length > 0 && (
          <fieldset className="member-add">
            <legend>Add someone</legend>
            <select
              // The dialog opens before the list is loaded, so the browser cannot pick this.
              // biome-ignore lint/a11y/noAutofocus: the owner opens the dialog mostly to add someone
              autoFocus
              aria-label="User to add"
              value={chosen ?? ''}
              onChange={event => setAdding({ ...adding, userId: Number(event.target.value) })}
            >
              {candidates.map(u => (
                <option key={u.id} value={u.id}>
                  {u.username}
                </option>
              ))}
            </select>
            <select
              aria-label="Level of the new member"
              value={adding.level}
              onChange={event =>
                setAdding({ userId: chosen, level: event.target.value as MemberLevel })
              }
            >
              {MEMBER_LEVELS.map(level => (
                <option key={level} value={level}>
                  {LEVEL_LABELS[level]}
                </option>
              ))}
            </select>
            <button type="submit" className="button primary" disabled={busy}>
              Add
            </button>
          </fieldset>
        )}
        {owner && members && !candidates.length && users.length > 0 && (
          <p className="small">Every user is in this space.</p>
        )}
        {!owner && members && (
          <p className="small">
            Only {members.owner.username}, the owner, can change who is in it.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Close
          </button>
        </div>
      </form>
    </Modal>
  )
}
