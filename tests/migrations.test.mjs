import { readFile } from 'node:fs/promises'
import test from 'node:test'
import assert from 'node:assert/strict'
import { applyLocalDatabaseSchema } from '../src/services/database/migrations.ts'

function makeDatabase({ failOn, projectColumns = [{ name: 'access_revoked' }, { name: 'local_data_released' }] } = {}) {
  const statements = []
  return {
    statements,
    async execute(statement) {
      statements.push(statement)
      if (failOn && statement.includes(failOn)) throw new Error('simulated SQL failure')
    },
    async query(statement) {
      if (statement.includes('PRAGMA table_info(projects)')) return { values: projectColumns }
      if (statement.includes('PRAGMA table_info(sync_queue)')) {
        return { values: [
          { name: 'last_attempt_at' },
          { name: 'next_attempt_at' },
          { name: 'base_payload_json' },
        ] }
      }
      if (statement.includes("name = 'sync_queue'")) {
        return { values: [{ sql: "CREATE TABLE sync_queue (status TEXT CHECK (status IN ('pending','conflict')))" }] }
      }
      if (statement.includes("name = 'project_members'")) {
        return { values: [{ sql: "CREATE TABLE project_members (membership_role TEXT CHECK (membership_role IN ('creator','admin','member')))" }] }
      }
      return { values: [] }
    },
  }
}

test('local schema migration commits only after schema and seed statements finish', async () => {
  const db = makeDatabase()
  await applyLocalDatabaseSchema(db, () => '2026-12-30T00:00:00.000Z')
  assert.equal(db.statements[0], 'PRAGMA foreign_keys = ON')
  assert.equal(db.statements[1], 'BEGIN IMMEDIATE TRANSACTION')
  assert.equal(db.statements.at(-1), 'COMMIT')
  assert.ok(db.statements.some(statement => statement.includes('schema_migrations')))
  assert.ok(db.statements.some(statement => statement.includes('default-habitat-1')))
  assert.ok(db.statements.some(statement => statement.includes('default-behavior-1')))
  assert.equal(db.statements.includes('ROLLBACK'), false)
})

test('failed schema migration rolls back and never commits', async () => {
  const db = makeDatabase({ failOn: 'CREATE TABLE IF NOT EXISTS projects' })
  await assert.rejects(
    applyLocalDatabaseSchema(db),
    /simulated SQL failure/,
  )
  assert.equal(db.statements.at(-1), 'ROLLBACK')
  assert.equal(db.statements.includes('COMMIT'), false)
  assert.equal(db.statements.some(statement => statement.includes('INSERT OR REPLACE INTO schema_migrations')), false)
})


test('upgrades existing projects table with access revocation without deleting case data', async () => {
  const db = makeDatabase({ projectColumns: [{ name: 'id' }, { name: 'archived_at' }] })
  await applyLocalDatabaseSchema(db)
  assert.ok(db.statements.some(statement => statement.includes('ALTER TABLE projects ADD COLUMN access_revoked INTEGER NOT NULL DEFAULT 0')))
  assert.ok(db.statements.some(statement => statement.includes('ALTER TABLE projects ADD COLUMN local_data_released INTEGER NOT NULL DEFAULT 0')))
  assert.ok(db.statements.some(statement => statement.includes('ALTER TABLE gps_tracks ADD COLUMN local_points_released INTEGER NOT NULL DEFAULT 0')))
  assert.equal(db.statements.some(statement => statement.includes('DROP TABLE projects')), false)
  assert.equal(db.statements.at(-1), 'COMMIT')
})


test('active cloud migration detaches GPS journeys and provisions the shared species catalogue', async () => {
  const migration = await readFile(new URL('../supabase/migrations/202701010005_align_gps_and_species_cloud_schema.sql', import.meta.url), 'utf8')
  assert.match(migration, /alter table public\.gps_tracks drop column if exists project_id/i)
  assert.match(migration, /create policy gps_tracks_owner_read/i)
  assert.match(migration, /create policy gps_points_owner_write/i)
  assert.match(migration, /create table if not exists public\.species_catalog/i)
  assert.match(migration, /create policy species_catalog_admin_update/i)
  assert.match(migration, /create policy species_catalog_admin_delete/i)
})

test('follow-up RLS migration consolidates GPS policies and caches auth.uid per statement', async () => {
  const migration = await readFile(new URL('../supabase/migrations/202701010006_optimize_gps_species_rls.sql', import.meta.url), 'utf8')
  assert.match(migration, /create policy gps_tracks_owner_all/i)
  assert.match(migration, /create policy gps_points_owner_all/i)
  assert.match(migration, /create policy gps_progress_owner/i)
  assert.match(migration, /creator_user_id = \(select auth\.uid\(\)\)/i)
  assert.match(migration, /updated_by = \(select auth\.uid\(\)\)/i)
  assert.doesNotMatch(migration, /creator_user_id = auth\.uid\(\)/i)
})
