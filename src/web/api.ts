/**
 * The JSON API, typed with the server's own types. Every call sends the session cookie;
 * a 401 sends the browser to the login and comes back to the same address afterwards.
 */

import type { SpaceView } from '../server/api.ts'
import type { ConnectedClient } from '../server/oauth.ts'
import type {
  Page,
  PageSummary,
  PageWidth,
  Resolved,
  TrashItem,
  Version,
  VersionSummary,
} from '../server/pages.ts'
import type { SearchHit } from '../server/search.ts'
import type { Member, MemberLevel, SpaceMembers } from '../server/spaces.ts'
import type { Stats } from '../server/stats.ts'
import type { NamedToken } from '../server/tokens.ts'
import type { Role, User, UserRow } from '../server/users.ts'
import type { Widths } from '../server/widths.ts'
import type { Access } from '../shared/access.ts'

/** A space with what you can do there: your level, and whether you own it. */
export type Space = SpaceView

export type {
  ConnectedClient,
  Member,
  MemberLevel,
  NamedToken,
  Page,
  PageSummary,
  PageWidth,
  Resolved,
  Role,
  SearchHit,
  SpaceMembers,
  Stats,
  TrashItem,
  User,
  UserRow,
  Version,
  VersionSummary,
  Widths,
}

/** An answer the server gave with an error status. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown>,
  ) {
    super(message)
  }
}

/** The request never reached the server, or no answer came back. */
export class OfflineError extends Error {}

export function loginUrl(): string {
  return `/login?next=${encodeURIComponent(location.pathname + location.search)}`
}

export async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options: { keepalive?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    keepalive: options.keepalive,
    signal: options.signal,
  }
  if (body instanceof FormData) init.body = body
  else if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { 'content-type': 'application/json' }
  }
  let response: Response
  try {
    response = await fetch(`/api${path}`, init)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new OfflineError('Athena cannot be reached right now.')
  }
  if (response.status === 401) {
    location.assign(loginUrl())
    throw new ApiError(401, 'Not logged in.', {})
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    const message =
      typeof data.error === 'string' ? data.error : `The server answered ${response.status}.`
    throw new ApiError(response.status, message, data)
  }
  return data as T
}

const get = <T>(path: string, signal?: AbortSignal) =>
  request<T>('GET', path, undefined, { signal })

/** The name and access of a token or an approved client. */
export type AiLoginInput = { name: string; access: Access }

export type UploadedFile = { id: string; name: string; mime: string; size: number; url: string }

export const api = {
  session: () => get<{ user: User; widths: Widths }>('/session'),
  setDefaultWidth: (width: PageWidth) => request<Widths>('PUT', '/widths/default', { width }),
  /** Ends your other sessions; this browser gets a new one. */
  changePassword: (current: string, next: string) =>
    request<{ ok: true }>('POST', '/session/password', { current, next }),

  spaces: () => get<Space[]>('/spaces'),
  createSpace: (name: string) => request<Space>('POST', '/spaces', { name }),
  updateSpace: (id: number, change: { name: string }) =>
    request<Space>('PATCH', `/spaces/${id}`, change),
  deleteSpace: (id: number) => request<unknown>('DELETE', `/spaces/${id}`),
  pages: (spaceId: number) => get<PageSummary[]>(`/spaces/${spaceId}/pages`),

  members: (spaceId: number) => get<SpaceMembers>(`/spaces/${spaceId}/members`),
  /** Adds a member, or changes their level. Only the owner. */
  setMember: (spaceId: number, userId: number, level: MemberLevel) =>
    request<SpaceMembers>('PUT', `/spaces/${spaceId}/members/${userId}`, { level }),
  /** The owner removes a member; with your own id, you leave. */
  removeMember: (spaceId: number, userId: number) =>
    request<unknown>('DELETE', `/spaces/${spaceId}/members/${userId}`),
  /** Hands the space over. You stay in it with write access. */
  transferSpace: (spaceId: number, userId: number) =>
    request<SpaceMembers>('POST', `/spaces/${spaceId}/owner`, { userId }),
  userNames: () => get<Array<{ id: number; username: string }>>('/users/names'),

  /** The user dashboard: admins only. */
  users: () => get<UserRow[]>('/users'),
  createUser: (input: { username: string; password: string; role: Role }) =>
    request<User>('POST', '/users', input),
  updateUser: (id: number, change: { role?: Role; password?: string }) =>
    request<User>('PATCH', `/users/${id}`, change),
  /** `transferTo` takes the spaces the user owns. */
  deleteUser: (id: number, transferTo?: number) =>
    request<unknown>('DELETE', `/users/${id}`, { transferTo }),

  resolve: (path: string, signal?: AbortSignal) =>
    get<Resolved>(`/resolve?path=${encodeURIComponent(path)}`, signal),
  page: (id: number) => get<Page>(`/pages/${id}`),
  createPage: (input: {
    spaceId?: number
    parentId?: number | null
    title: string
    markdown?: string
    position?: number
  }) => request<Page>('POST', '/pages', input),
  savePage: (
    id: number,
    change: { title?: string; markdown?: string; baseRev: number; updateSlug?: boolean },
    options: { keepalive?: boolean } = {},
  ) => request<Page>('PUT', `/pages/${id}`, change, options),
  movePage: (
    id: number,
    target: { spaceId?: number; parentId: number | null; position?: number },
  ) => request<Page>('POST', `/pages/${id}/move`, target),
  setPageWidth: (id: number, width: PageWidth | null) =>
    request<Page>('PUT', `/pages/${id}/width`, { width }),
  trashPage: (id: number) => request<{ trashed: number }>('DELETE', `/pages/${id}`),

  versions: (pageId: number) => get<VersionSummary[]>(`/pages/${pageId}/versions`),
  version: (id: number) => get<Version>(`/versions/${id}`),
  restoreVersion: (pageId: number, versionId: number) =>
    request<Page>('POST', `/pages/${pageId}/versions/${versionId}/restore`),

  trash: () => get<TrashItem[]>('/trash'),
  restoreTrash: (id: number) => request<Page>('POST', `/trash/${id}/restore`),
  purgeTrash: (id: number) => request<unknown>('DELETE', `/trash/${id}`),
  emptyTrash: () => request<{ deleted: number }>('DELETE', '/trash'),

  upload: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<UploadedFile>('POST', '/files', form)
  },

  tokens: () => get<NamedToken[]>('/ai/tokens'),
  createToken: (input: AiLoginInput) =>
    request<NamedToken & { token: string }>('POST', '/ai/tokens', input),
  updateToken: (id: number, change: Partial<AiLoginInput>) =>
    request<NamedToken>('PATCH', `/ai/tokens/${id}`, change),
  deleteToken: (id: number) => request<unknown>('DELETE', `/ai/tokens/${id}`),
  clients: () => get<ConnectedClient[]>('/ai/clients'),
  updateClient: (id: string, change: Partial<AiLoginInput>) =>
    request<ConnectedClient>('PATCH', `/ai/clients/${encodeURIComponent(id)}`, change),
  deleteClient: (id: string) => request<unknown>('DELETE', `/ai/clients/${encodeURIComponent(id)}`),

  /** `null` asks for all time. */
  stats: (days: number | null = 30) => get<Stats>(`/stats?days=${days ?? 'all'}`),

  search: (q: string, signal?: AbortSignal) =>
    get<SearchHit[]>(`/search?q=${encodeURIComponent(q)}&limit=20`, signal),
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
