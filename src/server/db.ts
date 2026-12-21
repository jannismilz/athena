/**
 * Postgres connection and schema.
 *
 * Postgres holds everything: pages, history, files, the search index, logins
 * and statistics. One `pg_dump` is a complete backup.
 */

import postgres from 'postgres'

export type Sql = postgres.Sql
export type TransactionSql = postgres.TransactionSql

export function connect(url: string, max = 10): Sql {
  return postgres(url, { max, onnotice: () => {} })
}

/**
 * Deletes edits whose title and text equal the version before them, which stays,
 * so no text is lost. Refused saves are skipped: they never were the page's text.
 * Exported so the test runs the statement that ships.
 */
export const DROP_EMPTY_EDITS = `
  DELETE FROM page_versions USING (
    SELECT id, title, markdown,
           lag(title) OVER w AS old_title, lag(markdown) OVER w AS old_markdown
    FROM page_versions WHERE action <> 'conflict'
    WINDOW w AS (PARTITION BY page_id ORDER BY id)
  ) v
  WHERE page_versions.id = v.id AND page_versions.action = 'edit'
    AND v.title = v.old_title AND v.markdown = v.old_markdown;
`

/**
 * Ordered migrations, applied once each and recorded in `schema_migrations`.
 * Never edit one that has shipped: add a new one.
 */
const MIGRATIONS: Array<{ name: string; sql: string }> = [
  {
    name: '001_initial',
    sql: `
      CREATE EXTENSION IF NOT EXISTS vector;

      CREATE TABLE settings (
        key   text PRIMARY KEY,
        value text NOT NULL
      );

      CREATE TABLE users (
        id            serial PRIMARY KEY,
        username      text        NOT NULL,
        password_hash text        NOT NULL,
        role          text        NOT NULL CHECK (role IN ('admin', 'member')),
        created_at    timestamptz NOT NULL DEFAULT now(),
        last_login_at timestamptz
      );
      -- Unique without regard to case, so "Anna" and "anna" cannot both exist.
      CREATE UNIQUE INDEX users_username_idx ON users (lower(username));

      CREATE TABLE spaces (
        id         serial PRIMARY KEY,
        name       text        NOT NULL,
        slug       text        NOT NULL UNIQUE,
        position   integer     NOT NULL DEFAULT 0,
        -- Exactly one per space. No ON DELETE: a user who owns spaces cannot be
        -- deleted until they are handed over.
        owner_id   integer     NOT NULL REFERENCES users (id),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX spaces_owner_idx ON spaces (owner_id);

      -- Everyone in a space but its owner, who has no row here.
      CREATE TABLE space_members (
        space_id integer NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
        user_id  integer NOT NULL REFERENCES users (id)  ON DELETE CASCADE,
        level    text    NOT NULL CHECK (level IN ('read', 'write')),
        PRIMARY KEY (space_id, user_id)
      );
      CREATE INDEX space_members_user_idx ON space_members (user_id);

      CREATE TABLE pages (
        id           serial PRIMARY KEY,
        space_id     integer     NOT NULL REFERENCES spaces (id),
        parent_id    integer     REFERENCES pages (id) ON DELETE CASCADE,
        position     integer     NOT NULL DEFAULT 0,
        title        text        NOT NULL,
        slug         text        NOT NULL,
        markdown     text        NOT NULL DEFAULT '',
        rev          integer     NOT NULL DEFAULT 1,
        indexed_rev  integer     NOT NULL DEFAULT 0,
        -- The indexer waits until then, so your typing is indexed once you pause.
        index_after  timestamptz NOT NULL DEFAULT now(),
        deleted_at   timestamptz,
        -- The page whose delete sent this one to the trash, so they return together.
        trashed_with integer,
        search       tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', title), 'A') ||
          setweight(to_tsvector('simple', markdown), 'B')
        ) STORED,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        updated_by   text        NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX pages_live_slug_idx
        ON pages (space_id, coalesce(parent_id, 0), slug) WHERE deleted_at IS NULL;
      CREATE INDEX pages_parent_idx ON pages (parent_id);
      CREATE INDEX pages_search_idx ON pages USING gin (search);
      CREATE INDEX pages_unindexed_idx ON pages (index_after) WHERE indexed_rev < rev;

      CREATE TABLE page_versions (
        id          bigserial PRIMARY KEY,
        page_id     integer     NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
        rev         integer     NOT NULL,
        title       text        NOT NULL,
        markdown    text        NOT NULL,
        author      text        NOT NULL,
        author_kind text        NOT NULL CHECK (author_kind IN ('human', 'ai')),
        action      text        NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX page_versions_page_idx ON page_versions (page_id, id DESC);

      -- Old addresses. A path that matches a live page always wins over these.
      CREATE TABLE path_aliases (
        path       text PRIMARY KEY,
        page_id    integer REFERENCES pages (id) ON DELETE CASCADE,
        space_id   integer REFERENCES spaces (id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((page_id IS NULL) <> (space_id IS NULL))
      );

      CREATE TABLE files (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name       text        NOT NULL,
        mime       text        NOT NULL,
        size       integer     NOT NULL,
        data       bytea       NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE chunks (
        page_id     integer NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
        chunk_index integer NOT NULL,
        headings    text[]  NOT NULL DEFAULT '{}',
        content     text    NOT NULL,
        embedding   vector  NOT NULL,
        PRIMARY KEY (page_id, chunk_index)
      );

      -- An AI login belongs to the user who made it and never does more than they can.
      CREATE TABLE tokens (
        id           serial PRIMARY KEY,
        user_id      integer     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        name         text        NOT NULL,
        hash         text        NOT NULL UNIQUE,
        created_at   timestamptz NOT NULL DEFAULT now(),
        last_used_at timestamptz,
        UNIQUE (user_id, name)
      );

      CREATE TABLE oauth_clients (
        id          text PRIMARY KEY,
        -- NULL until a user approves the client: anyone can register one.
        user_id     integer     REFERENCES users (id) ON DELETE CASCADE,
        name        text        NOT NULL,
        metadata    jsonb       NOT NULL,
        approved_at timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX oauth_clients_user_idx ON oauth_clients (user_id);

      CREATE TABLE oauth_tokens (
        hash       text PRIMARY KEY,
        kind       text        NOT NULL CHECK (kind IN ('code', 'access', 'refresh')),
        client_id  text        NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
        data       jsonb       NOT NULL DEFAULT '{}'::jsonb,
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX oauth_tokens_client_idx ON oauth_tokens (client_id);

      CREATE TABLE events (
        id              bigserial PRIMARY KEY,
        ts              timestamptz NOT NULL DEFAULT now(),
        -- Whose statistics the row counts in. A deleted user's activity goes with them.
        user_id         integer     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        actor           text        NOT NULL,
        tool            text        NOT NULL,
        page_path       text,
        query           text,
        result_count    integer,
        duration_ms     integer,
        ok              boolean     NOT NULL DEFAULT true,
        error           text,
        -- Search quality: keyword hits and the best vector similarity.
        keyword_hits    integer,
        best_similarity real
      );
      CREATE INDEX events_ts_idx ON events (ts DESC);

      CREATE TABLE login_failures (
        ip text        NOT NULL,
        ts timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX login_failures_ip_idx ON login_failures (ip, ts DESC);
      CREATE INDEX login_failures_ts_idx ON login_failures (ts DESC);
    `,
  },
  {
    name: '002_ai_access',
    sql: `
      -- Shown in the settings next to each connected AI.
      ALTER TABLE oauth_clients ADD COLUMN last_used_at timestamptz;
    `,
  },
  {
    // Empty edits recorded before PageService.write learned to drop them.
    name: '003_drop_empty_edits',
    sql: DROP_EMPTY_EDITS,
  },
  {
    // What each AI login can do: a default level and exceptions per space id.
    // Existing logins keep full access.
    name: '004_ai_permissions',
    sql: `
      ALTER TABLE tokens ADD COLUMN access jsonb NOT NULL
        DEFAULT '{"default":"write","spaces":{}}'::jsonb;
      ALTER TABLE oauth_clients ADD COLUMN access jsonb NOT NULL
        DEFAULT '{"default":"write","spaces":{}}'::jsonb;
    `,
  },
  {
    // Who a failed login was for, so a successful login forgives only one's own failures.
    name: '005_login_failure_account',
    sql: `ALTER TABLE login_failures ADD COLUMN account text NOT NULL DEFAULT '';`,
  },
  {
    name: '006_page_width',
    sql: `
      -- Each user's default, for every page without a width of its own.
      ALTER TABLE users ADD COLUMN page_width text NOT NULL DEFAULT 'normal'
        CHECK (page_width IN ('normal', 'full'));

      -- Each user's own width for single pages, where it differs from their default.
      CREATE TABLE page_widths (
        user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        page_id integer NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
        width   text    NOT NULL CHECK (width IN ('normal', 'full')),
        PRIMARY KEY (user_id, page_id)
      );
      CREATE INDEX page_widths_page_idx ON page_widths (page_id);
    `,
  },
]

/** Arbitrary but fixed: identifies Athena's migration lock within Postgres. */
export const MIGRATION_LOCK_ID = 8_274_120

export async function migrate(sql: Sql): Promise<string[]> {
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_ID})`
    await tx`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `
    const applied = new Set((await tx`SELECT name FROM schema_migrations`).map(r => r.name))
    const ran: string[] = []
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.name)) continue
      await tx.unsafe(migration.sql)
      await tx`INSERT INTO schema_migrations (name) VALUES (${migration.name})`
      ran.push(migration.name)
    }
    return ran
  }) as Promise<string[]>
}

export async function getSetting(sql: Sql, key: string): Promise<string | null> {
  const [row] = await sql`SELECT value FROM settings WHERE key = ${key}`
  return row ? String(row.value) : null
}

export async function setSetting(sql: Sql, key: string, value: string): Promise<void> {
  await sql`
    INSERT INTO settings (key, value) VALUES (${key}, ${value})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value
  `
}
