/** `/settings`: theme, sidebar, page width, AI access (named tokens and approved OAuth clients), your password and log out. */

import { useCallback, useEffect, useState } from 'react'
import { describeAccess } from '../shared/access.ts'
import { MIN_PASSWORD_LENGTH } from '../shared/users.ts'
import { AiLoginDialog } from './AiLoginDialog.tsx'
import { type AiLoginInput, api, type ConnectedClient, errorText, type NamedToken } from './api.ts'
import { clearDrafts } from './saver.ts'
import { setSidebarLayout, useSidebarLayout } from './sidebarLayout.ts'
import { setTheme, useThemeSetting } from './theme.ts'
import { confirm, copyText, fullTime, Modal, notify, timeAgo } from './ui.tsx'
import { setWidth, useWidth } from './width.ts'
import { useWorkspace } from './workspace.ts'

/** The dialog that is open: a new token, or the login being edited. */
type Editing =
  | { kind: 'new' }
  | { kind: 'token'; token: NamedToken }
  | { kind: 'client'; client: ConnectedClient }

export function Settings() {
  const theme = useThemeSetting()
  const sidebar = useSidebarLayout()
  const width = useWidth()
  return (
    <div className="plain-page">
      <header className="plain-head">
        <h1>Settings</h1>
      </header>

      <section className="section">
        <h2>Theme</h2>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {(['system', 'light', 'dark'] as const).map(value => (
            // biome-ignore lint/a11y/useSemanticElements: styled radio buttons
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={theme === value}
              onClick={() => setTheme(value)}
            >
              {value[0]!.toUpperCase() + value.slice(1)}
            </button>
          ))}
        </div>
      </section>

      <section className="section">
        <h2>Sidebar</h2>
        <div className="segmented" role="radiogroup" aria-label="Sidebar">
          {(['normal', 'compact'] as const).map(value => (
            // biome-ignore lint/a11y/useSemanticElements: styled radio buttons
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={sidebar === value}
              onClick={() => setSidebarLayout(value)}
            >
              {value[0]!.toUpperCase() + value.slice(1)}
            </button>
          ))}
        </div>
        <p className="small">
          Compact shows the links at the bottom of the sidebar as icons. Kept in this browser.
        </p>
      </section>

      <section className="section">
        <h2>Page width</h2>
        <div className="segmented" role="radiogroup" aria-label="Page width">
          {(['normal', 'full'] as const).map(value => (
            // biome-ignore lint/a11y/useSemanticElements: styled radio buttons
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={width === value}
              onClick={() => setWidth(value)}
            >
              {value[0]!.toUpperCase() + value.slice(1)}
            </button>
          ))}
        </div>
        <p className="small">
          Kept with your account, for every page you have not given a width of its own with the
          button beside its save status. Nobody else sees your widths.
        </p>
      </section>

      <AiAccess />

      <Session />
    </div>
  )
}

function Session() {
  const { user } = useWorkspace()
  const [changing, setChanging] = useState(false)
  return (
    <section className="section">
      <h2>Session</h2>
      <p className="muted">
        Logged in as <strong>{user.username}</strong>
        {user.role === 'admin' ? ', an admin' : ''}.
      </p>
      <div className="session-actions">
        <button type="button" className="button" onClick={() => setChanging(true)}>
          Change password
        </button>
        <form method="post" action="/logout" onSubmit={clearDrafts}>
          <button type="submit" className="button">
            Log out
          </button>
        </form>
      </div>
      {changing && <PasswordDialog onClose={() => setChanging(false)} />}
    </section>
  )
}

/** Errors stay in the dialog. On success the other browsers are logged out, this one stays. */
function PasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (next.length < MIN_PASSWORD_LENGTH) {
      setError(`A password needs at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (next !== repeat) {
      setError('The new passwords do not match.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.changePassword(current, next)
      notify('Password changed. Your other browsers are logged out.')
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Modal label="Change password" onClose={onClose} className="ask">
      <form
        onSubmit={event => {
          event.preventDefault()
          void submit()
        }}
      >
        <h2>Change password</h2>
        <label className="field">
          <span>Current password</span>
          <input
            type="password"
            // biome-ignore lint/a11y/noAutofocus: the dialog opens to type the password
            autoFocus
            autoComplete="current-password"
            required
            value={current}
            onChange={event => setCurrent(event.target.value)}
          />
        </label>
        <label className="field">
          <span>New password, at least {MIN_PASSWORD_LENGTH} characters</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            value={next}
            onChange={event => setNext(event.target.value)}
          />
        </label>
        <label className="field">
          <span>New password again</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            value={repeat}
            onChange={event => setRepeat(event.target.value)}
          />
        </label>
        <p className="small">Every other browser you are logged in with is logged out.</p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            Change password
          </button>
        </div>
      </form>
    </Modal>
  )
}

function AiAccess() {
  // Only your own spaces, and only your own logins: an AI never reaches more than you.
  const { spaces, user } = useWorkspace()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [tokens, setTokens] = useState<NamedToken[] | null>(null)
  const [clients, setClients] = useState<ConnectedClient[] | null>(null)
  const [error, setError] = useState('')
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null)

  const load = useCallback(async () => {
    try {
      const [t, c] = await Promise.all([api.tokens(), api.clients()])
      setTokens(t)
      setClients(c)
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  /** Errors are thrown on to the dialog, which shows them and stays open. */
  const save = async (value: AiLoginInput) => {
    if (editing?.kind === 'new') {
      const created = await api.createToken(value)
      setSecret({ name: created.name, value: created.token })
    } else if (editing?.kind === 'token') {
      await api.updateToken(editing.token.id, value)
      notify('Saved')
    } else if (editing?.kind === 'client') {
      await api.updateClient(editing.client.id, value)
      notify('Saved')
    }
    setEditing(null)
    await load()
  }

  const remove = async (
    title: string,
    name: string,
    action: string,
    work: () => Promise<unknown>,
  ) => {
    const ok = await confirm(title, `“${name}” loses access to Athena at once.`, {
      action,
      danger: true,
    })
    if (!ok) return
    try {
      await work()
      await load()
    } catch (e) {
      notify(errorText(e), { error: true })
    }
  }

  const used = (at: string | null) => (at ? `last used ${timeAgo(at)}` : 'never used')

  return (
    <section className="section">
      <h2>AI access</h2>
      <p className="muted">
        AI clients connect to <code>{location.origin}/mcp</code>. OAuth clients ask for your
        approval once. Others use a named token. These are your own: each one appears in the page
        history under its name and yours, such as <em>Claude ({user.username})</em>, and can reach
        at most what you can, in the spaces you allow. A change, here or in your spaces, applies to
        its next call.
      </p>
      {error && <p className="error">{error}</p>}

      {secret && (
        <div className="secret" role="alert">
          <p>
            The token for <strong>{secret.name}</strong>. Copy it now: it is not shown again.
          </p>
          <div className="secret-row">
            <code>{secret.value}</code>
            <button type="button" className="button" onClick={() => copyText(secret.value)}>
              Copy
            </button>
            <button type="button" className="button" onClick={() => setSecret(null)}>
              Done
            </button>
          </div>
        </div>
      )}

      <div className="sub-head">
        <h3>Tokens</h3>
        <button type="button" className="button" onClick={() => setEditing({ kind: 'new' })}>
          New token
        </button>
      </div>
      {tokens?.length === 0 && <p className="muted small">No tokens yet.</p>}
      <ul className="list">
        {tokens?.map(token => (
          <li key={token.id} className="list-row">
            <div className="list-main">
              <span className="list-title">{token.name}</span>
              <span className="list-detail">{describeAccess(token.access, spaces)}</span>
              <span className="list-detail">
                created {fullTime(token.createdAt)} · {used(token.lastUsedAt)}
              </span>
            </div>
            <button
              type="button"
              className="button"
              aria-label={`Edit ${token.name}`}
              onClick={() => setEditing({ kind: 'token', token })}
            >
              Edit
            </button>
            <button
              type="button"
              className="button danger-quiet"
              onClick={() =>
                remove('Delete this token?', token.name, 'Delete token', () =>
                  api.deleteToken(token.id),
                )
              }
            >
              Delete
            </button>
          </li>
        ))}
      </ul>

      <div className="sub-head">
        <h3>Approved clients</h3>
      </div>
      {clients?.length === 0 && <p className="muted small">No approved clients yet.</p>}
      <ul className="list">
        {clients?.map(client => (
          <li key={client.id} className="list-row">
            <div className="list-main">
              <span className="list-title">{client.name}</span>
              <span className="list-detail">{describeAccess(client.access, spaces)}</span>
              <span className="list-detail">
                {client.clientName && client.clientName !== client.name
                  ? `${client.clientName} · `
                  : ''}
                approved {fullTime(client.approvedAt)} · {used(client.lastUsedAt)}
              </span>
            </div>
            <button
              type="button"
              className="button"
              aria-label={`Edit ${client.name}`}
              onClick={() => setEditing({ kind: 'client', client })}
            >
              Edit
            </button>
            <button
              type="button"
              className="button danger-quiet"
              onClick={() =>
                remove('Remove this client?', client.name, 'Remove client', () =>
                  api.deleteClient(client.id),
                )
              }
            >
              Remove
            </button>
          </li>
        ))}
      </ul>

      {editing && (
        <AiLoginDialog
          title={
            editing.kind === 'new'
              ? 'New token'
              : `Edit ${editing.kind === 'token' ? editing.token.name : editing.client.name}`
          }
          action={editing.kind === 'new' ? 'Create' : 'Save'}
          spaces={spaces}
          initial={
            editing.kind === 'token'
              ? editing.token
              : editing.kind === 'client'
                ? editing.client
                : undefined
          }
          onSubmit={save}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  )
}
