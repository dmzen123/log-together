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
