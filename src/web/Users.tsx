/**
 * `/users`: the admin's list of people. The only way to get an account: nobody registers. An
 * admin creates users, changes their role or password and deletes them, and sees nothing of their
 * spaces, pages or AI logins: only how many spaces someone owns, for when they are deleted.
 */

import {
  cloneElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useState,
} from 'react'
import { MIN_PASSWORD_LENGTH, USERNAME_RULE } from '../shared/users.ts'
import { api, errorText, type Role, type UserRow } from './api.ts'
import { fullTime, Modal, notify, timeAgo } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

const ROLE_LABELS: Record<Role, string> = { admin: 'Admin', member: 'Member' }

type Dialog = { kind: 'new' } | { kind: 'edit'; user: UserRow } | { kind: 'delete'; user: UserRow }

const spacesText = (n: number) => (n === 1 ? '1 space' : `${n} spaces`)

export function Users() {
  const { user: me } = useWorkspace()
  const [users, setUsers] = useState<UserRow[] | null>(null)
  const [error, setError] = useState('')
  const [dialog, setDialog] = useState<Dialog | null>(null)

  const load = useCallback(async () => {
    try {
      setUsers(await api.users())
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const admins = users?.filter(u => u.role === 'admin').length ?? 0
  const close = () => setDialog(null)
  const done = async () => {
    setDialog(null)
    await load()
  }

  return (
    <div className="plain-page">
      <header className="plain-head">
        <h1>Users</h1>
        <button type="button" className="button primary" onClick={() => setDialog({ kind: 'new' })}>
          New user
        </button>
      </header>
      <p className="muted">
        Nobody can register: every account is made here. Pass the first password on yourself; the
        user changes it under Settings. Admins manage users and see nothing more of anyone's spaces
        than a member does.
      </p>
      {error && <p className="error">{error}</p>}
      {!users && !error && <div className="loading" aria-busy="true" />}
      <ul className="list" aria-label="Users">
        {users?.map(user => (
          <li key={user.id} className="list-row">
            <div className="list-main">
              <span className="list-title">
                {user.username}
                {user.id === me.id ? ' (you)' : ''}
              </span>
              <span className="list-detail">
                {ROLE_LABELS[user.role]} · created {fullTime(user.createdAt)} ·{' '}
                {user.lastLoginAt ? `last login ${timeAgo(user.lastLoginAt)}` : 'never logged in'}
              </span>
            </div>
            <button
              type="button"
              className="button"
              aria-label={`Edit ${user.username}`}
              onClick={() => setDialog({ kind: 'edit', user })}
            >
              Edit
            </button>
            <button
              type="button"
              className="button danger-quiet"
              aria-label={`Delete ${user.username}`}
              // Another admin has to: the server refuses it too.
              disabled={user.id === me.id}
              title={user.id === me.id ? 'Another admin has to delete you.' : undefined}
              onClick={() => setDialog({ kind: 'delete', user })}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>

      {dialog?.kind === 'new' && <NewUserDialog onClose={close} onDone={done} />}
      {dialog?.kind === 'edit' && (
        <EditUserDialog
          user={dialog.user}
          self={dialog.user.id === me.id}
          lastAdmin={dialog.user.role === 'admin' && admins <= 1}
          onClose={close}
          onDone={done}
        />
      )}
      {dialog?.kind === 'delete' && users && (
        <DeleteUserDialog
          user={dialog.user}
          others={users.filter(u => u.id !== dialog.user.id)}
          lastAdmin={dialog.user.role === 'admin' && admins <= 1}
          onClose={close}
          onDone={done}
        />
      )}
    </div>
  )
}

/** Runs the dialog's request. An error stays in the dialog, which stays open. */
function useSubmit(work: () => Promise<void>) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return { error, setError, busy, submit }
}

/** Checked before sending, so a typo in the repeat is caught without a round trip. */
function passwordProblem(password: string, repeat: string): string {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `A password needs at least ${MIN_PASSWORD_LENGTH} characters.`
  }
  if (password !== repeat) return 'The passwords do not match.'
  return ''
}

function DialogError({ error }: { error: string }) {
  if (!error) return null
  return (
    <p className="error" role="alert">
      {error}
    </p>
  )
}

/**
 * A label, its control and a hint under it. The hint stays out of the label, so the control's
 * name is the label alone and the hint is read as its description.
 */
function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: ReactNode
  children: ReactElement<{ id?: string; 'aria-describedby'?: string }>
}) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id, 'aria-describedby': hint ? `${id}-hint` : undefined })}
      {hint && (
        <span id={`${id}-hint`} className="field-hint">
          {hint}
        </span>
      )}
    </div>
  )
}

function RoleSelect({
  value,
  onChange,
  disabled,
  ...rest
}: {
  value: Role
  onChange: (role: Role) => void
  disabled?: boolean
}) {
  return (
    <select
      {...rest}
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.target.value as Role)}
    >
      <option value="member">{ROLE_LABELS.member}</option>
      <option value="admin">{ROLE_LABELS.admin}</option>
    </select>
  )
}

function NewUserDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [role, setRole] = useState<Role>('member')
  const { error, setError, busy, submit } = useSubmit(async () => {
    const created = await api.createUser({ username, password, role })
    notify(`${created.username} can log in now.`)
    await onDone()
  })

  return (
    <Modal label="New user" onClose={onClose} className="ask">
      <form
        onSubmit={event => {
          event.preventDefault()
          const problem = passwordProblem(password, repeat)
          if (problem) setError(problem)
          else void submit()
        }}
      >
        <h2>New user</h2>
        <Field label="Username" hint={`${USERNAME_RULE} It cannot be changed later.`}>
          <input
            // biome-ignore lint/a11y/noAutofocus: the dialog opens to type the name
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            onChange={event => setUsername(event.target.value)}
          />
        </Field>
        <Field
          label="Password"
          hint={`At least ${MIN_PASSWORD_LENGTH} characters. Pass it on yourself; the user can change it under Settings.`}
        >
          <input
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={event => setPassword(event.target.value)}
          />
        </Field>
        <Field label="Password again">
          <input
            type="password"
            autoComplete="new-password"
            required
            value={repeat}
            onChange={event => setRepeat(event.target.value)}
          />
        </Field>
        <Field label="Role" hint="An admin can also manage users. Nothing else.">
          <RoleSelect value={role} onChange={setRole} />
        </Field>
        <DialogError error={error} />
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            Create user
          </button>
        </div>
      </form>
    </Modal>
  )
}

function EditUserDialog({
  user,
  self,
  lastAdmin,
  onClose,
  onDone,
}: {
  user: UserRow
  self: boolean
  lastAdmin: boolean
  onClose: () => void
  onDone: () => Promise<void>
}) {
  const [role, setRole] = useState<Role>(user.role)
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const { error, setError, busy, submit } = useSubmit(async () => {
    const change: { role?: Role; password?: string } = {}
    if (role !== user.role) change.role = role
    if (password) change.password = password
    if (change.role || change.password) await api.updateUser(user.id, change)
    // Without the admin role this page is gone, and the app has to learn it.
    if (self && change.role === 'member') {
      location.assign('/')
      return
    }
    if (change.role || change.password) notify(`${user.username} is saved.`)
    await onDone()
  })

  return (
    <Modal label={`Edit ${user.username}`} onClose={onClose} className="ask">
      <form
        onSubmit={event => {
          event.preventDefault()
          const problem = password || repeat ? passwordProblem(password, repeat) : ''
          if (problem) setError(problem)
          else void submit()
        }}
      >
        <h2>Edit {user.username}</h2>
        <Field
          label="Role"
          hint={
            lastAdmin
              ? `${self ? 'You are' : `${user.username} is`} the last admin. Make someone else an admin first.`
              : undefined
          }
        >
          <RoleSelect value={role} onChange={setRole} disabled={lastAdmin} />
        </Field>
        <Field
          label="New password"
          hint={`Leave it empty to keep the password. A new one, of at least ${MIN_PASSWORD_LENGTH} characters, logs ${self ? 'your other browsers' : user.username} out everywhere.`}
        >
          <input
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={event => setPassword(event.target.value)}
          />
        </Field>
        <Field label="New password again">
          <input
            type="password"
            autoComplete="new-password"
            value={repeat}
            onChange={event => setRepeat(event.target.value)}
          />
        </Field>
        <DialogError error={error} />
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * Says how many spaces the user owns, not which: the admin sees no more of them than that. The
 * spaces need someone to take them, or nobody could ever reach them again.
 */
function DeleteUserDialog({
  user,
  others,
  lastAdmin,
  onClose,
  onDone,
}: {
  user: UserRow
  others: UserRow[]
  lastAdmin: boolean
  onClose: () => void
  onDone: () => Promise<void>
}) {
  const { user: me, reloadSpaces } = useWorkspace()
  const [taker, setTaker] = useState<number | null>(null)
  const owns = user.ownedSpaces > 0
  const { error, busy, submit } = useSubmit(async () => {
    await api.deleteUser(user.id, owns ? (taker ?? undefined) : undefined)
    notify(`${user.username} is deleted.`)
    // Spaces you took appear in your sidebar.
    if (owns && taker === me.id) await reloadSpaces()
    await onDone()
  })

  return (
    <Modal label={`Delete ${user.username}?`} onClose={onClose} className="ask">
      <form
        onSubmit={event => {
          event.preventDefault()
          void submit()
        }}
      >
        <h2>Delete {user.username}?</h2>
        <p>
          {user.username} can no longer log in. Their AI logins and their place in other people's
          spaces go with them. Their name stays in the page history.
        </p>
        {lastAdmin && <p className="error">Athena needs at least one admin.</p>}
        {owns && (
          <Field
            label={`${user.username} owns ${spacesText(user.ownedSpaces)}. Hand them to:`}
            hint={`They become the owner, and ${user.username} is no longer in them.`}
          >
            <select
              // biome-ignore lint/a11y/noAutofocus: the dialog cannot go on without this choice
              autoFocus
              required
              value={taker ?? ''}
              onChange={event => setTaker(event.target.value ? Number(event.target.value) : null)}
            >
              <option value="">Choose a user</option>
              {others.map(u => (
                <option key={u.id} value={u.id}>
                  {u.id === me.id ? `${u.username} (you)` : u.username}
                </option>
              ))}
            </select>
          </Field>
        )}
        <DialogError error={error} />
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button danger"
            disabled={busy || lastAdmin || (owns && taker === null)}
          >
            Delete user
          </button>
        </div>
      </form>
    </Modal>
  )
}
