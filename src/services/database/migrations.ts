import {
  LOCAL_DATABASE_PRAGMAS,
  LOCAL_DATABASE_SCHEMA,
  LOCAL_DATABASE_SEED,
  LOCAL_DATABASE_VERSION,
} from './schema'

/**
 * Minimal contract shared by the SQLite adapter and schema migrator.
 * Keeping this interface driver-neutral lets the same migration plan be
 * exercised by native SQLite without coupling the data layer to a plugin.
 */
export type SqlExecutor = {
  execute(statement: string): Promise<unknown>
  query?(statement: string): Promise<{ values?: Record<string, unknown>[] }>
}

/**
 * Applies idempotent schema statements and records the schema version only
 * after every statement succeeds. If a statement fails, the transaction is
 * rolled back and the caller must not mark the database as ready.
 */
export async function applyLocalDatabaseSchema(
  database: SqlExecutor,
  now: () => string = () => new Date().toISOString(),
): Promise<void> {
  for (const pragma of LOCAL_DATABASE_PRAGMAS) {
    await database.execute(pragma)
  }

  await database.execute('BEGIN IMMEDIATE TRANSACTION')
  try {
    for (const statement of LOCAL_DATABASE_SCHEMA) {
      await database.execute(statement)
    }

    // Add retry scheduling columns to existing sync queues without dropping pending work.
    if (database.query) {
      const queueColumns = await database.query("PRAGMA table_info(sync_queue)")
      const names = new Set((queueColumns.values ?? []).map(row => String(row.name)))
      if (!names.has('last_attempt_at')) await database.execute('ALTER TABLE sync_queue ADD COLUMN last_attempt_at TEXT')
      if (!names.has('next_attempt_at')) await database.execute('ALTER TABLE sync_queue ADD COLUMN next_attempt_at TEXT')
    }

    // Upgrade the original membership role constraint without losing existing rows.
    // Older installations allowed only 'creator' and 'member'; the current
    // account model also needs multiple case administrators.
    if (database.query) {
      const membershipSchema = await database.query(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'project_members'",
      )
      const definition = String(membershipSchema.values?.[0]?.sql ?? '')
      if (definition && !definition.includes("'admin'")) {
        await database.execute('DROP INDEX IF EXISTS idx_project_members_user')
        await database.execute('ALTER TABLE project_members RENAME TO project_members_legacy')
        await database.execute(`CREATE TABLE project_members (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          membership_role TEXT NOT NULL DEFAULT 'member'
            CHECK (membership_role IN ('creator', 'owner', 'admin', 'member')),
          joined_at TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          removed_at TEXT,
          PRIMARY KEY (project_id, user_id)
        )`)
        await database.execute(`INSERT INTO project_members
          (project_id, user_id, membership_role, joined_at, sort_order, removed_at)
          SELECT project_id, user_id, membership_role, joined_at, sort_order, removed_at
          FROM project_members_legacy`)
        await database.execute('DROP TABLE project_members_legacy')
        await database.execute('CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id, removed_at)')
      }
    }

    for (const statement of LOCAL_DATABASE_SEED) {
      await database.execute(statement)
    }

    await database.execute(
      `INSERT OR REPLACE INTO schema_migrations (version, applied_at)
       VALUES (${LOCAL_DATABASE_VERSION}, '${now().replace(/'/g, "''")}')`,
    )
    await database.execute('COMMIT')
  } catch (error) {
    try {
      await database.execute('ROLLBACK')
    } catch {
      // Preserve the original migration error; rollback is best effort.
    }
    throw error
  }
}
