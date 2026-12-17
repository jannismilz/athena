/** `/settings`: theme, AI access (named tokens and approved OAuth clients) and log out. */

import { useCallback, useEffect, useState } from 'react'
import { describeAccess } from '../shared/access.ts'
import { AiLoginDialog } from './AiLoginDialog.tsx'
import { type AiLoginInput, api, type ConnectedClient, errorText, type NamedToken } from './api.ts'
import { setTheme, useThemeSetting } from './theme.ts'
import { confirm, copyText, fullTime, notify, timeAgo } from './ui.tsx'
import { useWorkspace } from './workspace.ts'

/** The dialog that is open: a new token, or the login being edited. */
type Editing =
  | { kind: 'new' }
  | { kind: 'token'; token: NamedToken }
  | { kind: 'client'; client: ConnectedClient }

export function Settings() {
  const theme = useThemeSetting()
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

      <AiAccess />

      <section className="section">
        <h2>Session</h2>
        <form method="post" action="/logout">
          <button type="submit" className="button">
            Log out
          </button>
        </form>
      </section>
    </div>
  )
}

function AiAccess() {
  const { spaces } = useWorkspace()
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
        AI clients connect to <code>{location.origin}/mcp</code>. Claude and other OAuth clients ask
        for your approval once. Others use a named token. Each one appears under its name in the
        page history, and can read and write only the spaces you allow. A change applies to its next
        call.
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
