/**
 * LOG TOGETHER local relational schema, version 5.
 *
 * This file intentionally contains SQL only. It is compiled and reviewed in the
 * web build, but is not executed by the browser adapter. The native SQLite
 * adapter will apply these statements after SQLCipher/key management is ready.
 *
 * Design rules:
 * - UUID TEXT primary keys are shared by local records and future cloud sync.
 * - Case data is normalized into separate tables (not nested JSON blobs).
 * - Observation authorship is explicit; case creators/admins do not gain
 *   permission to edit another member's observation.
 * - Sync queue and conflicts are local-first and field-aware.
 */

export const LOCAL_DATABASE_NAME = 'log_together'
export const LOCAL_DATABASE_VERSION = 6

export const LOCAL_DATABASE_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS app_state (
    id TEXT PRIMARY KEY NOT NULL CHECK (id = 'workspace'),
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY NOT NULL,
    applied_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS auth_device_owner (
    id TEXT PRIMARY KEY NOT NULL CHECK (id = 'current'),
    user_id TEXT NOT NULL,
    account_name TEXT NOT NULL,
    bound_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS auth_session (
    id TEXT PRIMARY KEY NOT NULL CHECK (id = 'current'),
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY NOT NULL,
    account_name TEXT NOT NULL UNIQUE,
    nickname TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
    approval_status TEXT NOT NULL DEFAULT 'approved'
      CHECK (approval_status IN ('pending', 'approved', 'rejected', 'disabled')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '進行中' CHECK (status IN ('進行中', '已完成')),
    creator_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT,
    access_revoked INTEGER NOT NULL DEFAULT 0 CHECK (access_revoked IN (0, 1)),
    local_data_released INTEGER NOT NULL DEFAULT 0 CHECK (local_data_released IN (0, 1)),
    CHECK (end_date >= start_date)
  )`,

  `CREATE TABLE IF NOT EXISTS project_members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    membership_role TEXT NOT NULL DEFAULT 'member'
      CHECK (membership_role IN ('creator', 'owner', 'admin', 'member')),
    joined_at TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    removed_at TEXT,
    PRIMARY KEY (project_id, user_id)
  )`,

  `CREATE TABLE IF NOT EXISTS zones (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS observations (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    zone_id TEXT NOT NULL REFERENCES zones(id) ON DELETE RESTRICT,
    creator_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    creator_nickname_snapshot TEXT NOT NULL DEFAULT '',
    species_id TEXT REFERENCES species_catalog(id) ON DELETE SET NULL,
    species_name_snapshot TEXT NOT NULL,
    scientific_name_snapshot TEXT NOT NULL DEFAULT '',
    count_value INTEGER,
    count_is_unknown INTEGER NOT NULL DEFAULT 0 CHECK (count_is_unknown IN (0, 1)),
    observed_at TEXT NOT NULL,
    latitude REAL,
    longitude REAL,
    gps_accuracy_m REAL,
    altitude_m REAL,
    direction TEXT,
    habitat_value TEXT NOT NULL DEFAULT '',
    behavior_value TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    CHECK ((count_is_unknown = 1 AND count_value IS NULL) OR
           (count_is_unknown = 0 AND count_value IS NOT NULL AND count_value > 0)),
    CHECK ((latitude IS NULL AND longitude IS NULL) OR
           (latitude IS NOT NULL AND longitude IS NOT NULL AND
            latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))
  )`,

  `CREATE TABLE IF NOT EXISTS observation_history (
    id TEXT PRIMARY KEY NOT NULL,
    observation_id TEXT NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
    editor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    changed_at TEXT NOT NULL,
    changed_fields_json TEXT NOT NULL,
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS species_catalog (
    id TEXT PRIMARY KEY NOT NULL,
    common_name TEXT NOT NULL,
    scientific_name TEXT NOT NULL DEFAULT '',
    kingdom TEXT NOT NULL DEFAULT '',
    phylum TEXT NOT NULL DEFAULT '',
    class_name TEXT NOT NULL DEFAULT '',
    order_name TEXT NOT NULL DEFAULT '',
    family TEXT NOT NULL DEFAULT '',
    genus TEXT NOT NULL DEFAULT '',
    species_name TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS habitat_options (
    id TEXT PRIMARY KEY NOT NULL,
    label TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS behavior_options (
    id TEXT PRIMARY KEY NOT NULL,
    label TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS observation_photos (
    id TEXT PRIMARY KEY NOT NULL,
    observation_id TEXT NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
    local_uri TEXT NOT NULL,
    remote_object_key TEXT,
    mime_type TEXT NOT NULL DEFAULT '',
    file_size_bytes INTEGER,
    created_at TEXT NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (sync_status IN ('pending', 'uploading', 'synced', 'failed'))
  )`,

  `CREATE TABLE IF NOT EXISTS gps_tracks (
    id TEXT PRIMARY KEY NOT NULL,
    creator_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    creator_nickname_snapshot TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    status TEXT NOT NULL DEFAULT 'recording'
      CHECK (status IN ('recording', 'paused', 'completed', 'deleted')),
    local_file_uri TEXT,
    remote_object_key TEXT,
    local_points_released INTEGER NOT NULL DEFAULT 0 CHECK (local_points_released IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS gps_track_points (
    id TEXT PRIMARY KEY NOT NULL,
    track_id TEXT NOT NULL REFERENCES gps_tracks(id) ON DELETE CASCADE,
    sequence_no INTEGER NOT NULL,
    recorded_at TEXT NOT NULL,
    latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    altitude_m REAL,
    accuracy_m REAL,
    speed_mps REAL,
    heading_degrees REAL,
    raw_json TEXT NOT NULL DEFAULT '{}',
    UNIQUE (track_id, sequence_no)
  )`,

  `CREATE TABLE IF NOT EXISTS attendance_events (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    event_type TEXT NOT NULL CHECK (event_type IN ('clock_in', 'clock_out')),
    recorded_at TEXT NOT NULL,
    latitude REAL,
    longitude REAL,
    accuracy_m REAL,
    created_at TEXT NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (sync_status IN ('pending', 'syncing', 'synced', 'failed')),
    CHECK ((latitude IS NULL AND longitude IS NULL) OR
           (latitude IS NOT NULL AND longitude IS NOT NULL AND
            latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))
  )`,

  `CREATE TABLE IF NOT EXISTS sync_entity_map (
    entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'zone', 'observation', 'photo', 'gps_track', 'gps_track_point', 'attendance_event')),
    local_id TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    server_updated_at TEXT,
    local_revision INTEGER NOT NULL DEFAULT 1,
    last_synced_revision INTEGER NOT NULL DEFAULT 0,
    sync_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (sync_status IN ('pending', 'synced', 'conflict', 'failed')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (entity_type, local_id),
    UNIQUE (entity_type, remote_id)
  )`,

  `CREATE TABLE IF NOT EXISTS sync_queue (
    id TEXT PRIMARY KEY NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'delete')),
    payload_json TEXT NOT NULL,
    base_payload_json TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'uploading', 'synced', 'failed', 'conflict', 'revoked')),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_attempt_at TEXT,
    next_attempt_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS sync_conflicts (
    id TEXT PRIMARY KEY NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    field_name TEXT NOT NULL,
    local_value_json TEXT,
    remote_value_json TEXT,
    local_updated_at TEXT,
    remote_updated_at TEXT,
    status TEXT NOT NULL DEFAULT 'unresolved'
      CHECK (status IN ('unresolved', 'resolved_local', 'resolved_remote', 'resolved_merged')),
    resolved_at TEXT,
    created_at TEXT NOT NULL
  )`,

  'CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status, archived_at)',
  'CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id, removed_at)',
  'CREATE INDEX IF NOT EXISTS idx_zones_project_order ON zones(project_id, sort_order)',
  'CREATE INDEX IF NOT EXISTS idx_observations_project_date ON observations(project_id, observed_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_observations_zone_date ON observations(zone_id, observed_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_observations_species ON observations(species_id, species_name_snapshot)',
  'CREATE INDEX IF NOT EXISTS idx_observations_deleted ON observations(deleted_at)',
  'CREATE INDEX IF NOT EXISTS idx_history_observation_date ON observation_history(observation_id, changed_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_photos_observation ON observation_photos(observation_id)',
  'CREATE INDEX IF NOT EXISTS idx_tracks_started ON gps_tracks(started_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_track_points_track_sequence ON gps_track_points(track_id, sequence_no)',
  'CREATE INDEX IF NOT EXISTS idx_track_points_track_recorded ON gps_track_points(track_id, recorded_at, sequence_no, id)',
  'CREATE INDEX IF NOT EXISTS idx_attendance_user_date ON attendance_events(user_id, recorded_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_attendance_sync ON attendance_events(sync_status, recorded_at)',
  'CREATE INDEX IF NOT EXISTS idx_sync_entity_map_owner_status ON sync_entity_map(owner_user_id, sync_status, entity_type)',
  'CREATE INDEX IF NOT EXISTS idx_sync_queue_status_date ON sync_queue(status, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_sync_queue_retry ON sync_queue(status, next_attempt_at)',
  'CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status ON sync_conflicts(status, created_at)',
]

/** Enable SQLite foreign-key enforcement on every opened connection. */
export const LOCAL_DATABASE_PRAGMAS: readonly string[] = [
  'PRAGMA foreign_keys = ON',
]


/** Initial selectable values; historical observations keep their own snapshots. */
export const LOCAL_DATABASE_SEED: readonly string[] = [
  ...['森林', '草生地', '農地', '水域', '建成環境', '其他'].map(
    (label, index) =>
      `INSERT OR IGNORE INTO habitat_options (id, label, is_active, sort_order, updated_at)
       VALUES ('default-habitat-${index + 1}', '${label}', 1, ${index}, CURRENT_TIMESTAMP)`,
  ),
  ...['取食', '休息', '移動', '飛行', '鳴叫', '繁殖', '其他'].map(
    (label, index) =>
      `INSERT OR IGNORE INTO behavior_options (id, label, is_active, sort_order, updated_at)
       VALUES ('default-behavior-${index + 1}', '${label}', 1, ${index}, CURRENT_TIMESTAMP)`,
  ),
]
