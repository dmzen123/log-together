import { Capacitor, registerPlugin } from '@capacitor/core'
import { applyLocalDatabaseSchema } from './database/migrations'
import { LOCAL_DATABASE_NAME as LEGACY_LOCAL_DATABASE_NAME, LOCAL_DATABASE_VERSION } from './database/schema'
import { nextQueueStatusAfterConflictResolution, refreshConflictedQueueItem } from './conflictResolution'
import { getCascadeDeletedZoneIds, hasAlreadySyncedDelete, hasTerminalRevokedOperation, observationSnapshotsEqual, shouldSkipZoneDeleteWhenProjectDeleted } from './syncQueue'
import { createSecureId } from './secureId'
import { isDeletedRecordExpired } from './deletedRecordRetention'
import { claimLegacyWorkspaceOwnership, parseActiveWorkspaceUserId, resolveAccountWorkspaceDatabaseNames } from './accountWorkspace'

export type ProjectStatus = '進行中' | '已完成'
export type Zone = { id: string; name: string; sortOrder: number; remoteId?: string; syncStatus?: 'local' | 'pending' | 'synced' | 'conflict' }
export type ProjectMemberRole = 'owner' | 'admin' | 'member'
export type ProjectMemberIdentity = { userId: string; nickname: string; role: ProjectMemberRole }
export type Project = {
  id: string
  name: string
  startDate: string
  endDate: string
  description: string
  status: ProjectStatus
  zones: Zone[]
  members: string[]
  creatorUserId?: string
  memberAccounts?: ProjectMemberIdentity[]
  /** Set when a previously synced case is no longer visible to this account in cloud RLS. */
  accessRevoked?: boolean
  /** Local-only marker: cloud history stays remote until the user downloads this case again. */
  localDataReleased?: boolean
  remoteId?: string
  syncStatus?: 'local' | 'pending' | 'synced' | 'conflict'
  createdAt: string
  archivedAt?: string
}
export type ObservationPhoto = {
  id: string
  observationId: string
  localUri: string
  mimeType: string
  fileSizeBytes: number
  createdAt: string
}
export type SurveyRecord = {
  id: string
  deviceId?: string
  deviceSequenceNo?: number
  projectId: string
  zoneId: string
  authorUserId?: string
  authorNicknameSnapshot?: string
  remoteId?: string
  syncStatus?: 'local' | 'pending' | 'synced' | 'conflict'
  species: string
  count: number
  latitude?: number | null
  longitude?: number | null
  gpsAccuracyM?: number | null
  altitudeM?: number | null
  altitudeRange?: string
  direction?: string
  surveyDate: string
  surveyTime: string
  habitat: string
  behavior: string
  notes: string
  createdAt: string
  updatedAt: string
  deletedAt?: string
}
export type AttendanceEvent = {
  id: string
  deviceId?: string
  deviceSequenceNo?: number
  eventType: 'clock_in' | 'clock_out'
  recordedAt: string
  latitude: number | null
  longitude: number | null
  accuracyM: number | null
  syncStatus: 'pending' | 'synced' | 'failed'
}
export type GpsTrack = {
  id: string
  name: string
  startedAt: string
  endedAt: string | null
  status: 'recording' | 'paused' | 'completed' | 'deleted'
  remoteId?: string
  syncStatus?: 'local' | 'pending' | 'synced' | 'conflict'
  /** Local-only marker: GPS points remain in cloud and are downloaded on demand. */
  localPointsReleased?: boolean
  createdAt: string
  updatedAt: string
  deletedAt?: string
}
export type GpsTrackPoint = {
  id: string
  trackId: string
  sequenceNo: number
  recordedAt: string
  latitude: number
  longitude: number
  altitudeM: number | null
  accuracyM: number | null
  speedMps: number | null
  headingDegrees: number | null
}
export type SpeciesCatalogEntry = {
  id: string
  commonName: string
  scientificName: string
  kingdom: string
  phylum: string
  className: string
  orderName: string
  family: string
  genus: string
  speciesName: string
  isActive: boolean
  updatedAt: string
}
export type RecordHistory = {
  id: string
  recordId: string
  changedAt: string
  before: Omit<SurveyRecord, 'deletedAt'>
  after: Omit<SurveyRecord, 'deletedAt'>
}
export type AppData = {
  version: 3
  projects: Project[]
  records: SurveyRecord[]
  photos: ObservationPhoto[]
  recordHistory: RecordHistory[]
  attendanceEvents: AttendanceEvent[]
  gpsTracks: GpsTrack[]
  gpsTrackPoints: GpsTrackPoint[]
  speciesCatalog: SpeciesCatalogEntry[]
  habitats: string[]
  behaviors: string[]
}

type SqlValue = string | number | null
type NativeSQLitePlugin = {
  isSecretStored(): Promise<{ result: boolean }>
  isInConfigEncryption(): Promise<{ result: boolean }>
  isDatabaseEncrypted(options: { database: string; readonly: boolean }): Promise<{ result: boolean }>
  setEncryptionSecret(options: { passphrase: string }): Promise<void>
  createConnection(options: {
    database: string
    encrypted: boolean
    mode: string
    version: number
    readonly: boolean
  }): Promise<void>
  open(options: { database: string; readonly: boolean }): Promise<void>
  checkConnectionsConsistency(options: { dbNames: string[]; openModes: string[] }): Promise<{ result: boolean }>
  isDBOpen(options: { database: string; readonly: boolean }): Promise<{ result: boolean }>
  execute(options: {
    database: string
    statements: string
    transaction: boolean
    readonly: boolean
  }): Promise<unknown>
  query(options: {
    database: string
    statement: string
    values?: SqlValue[]
    readonly: boolean
  }): Promise<{ values?: Record<string, unknown>[]; message?: string }>
  run(options: {
    database: string
    statement: string
    values?: SqlValue[]
    transaction: boolean
    readonly: boolean
  }): Promise<unknown>
}

const nativeSQLite = registerPlugin<NativeSQLitePlugin>('CapacitorSQLite')

function assertNativeSQLiteSuccess(result: unknown, action: string): void {
  if (!result || typeof result !== 'object') return
  const response = result as { message?: unknown; changes?: { changes?: unknown } }
  if (typeof response.message === 'string' && response.message.length > 0) {
    throw new Error(`${action} failed: ${response.message}`)
  }
  if (typeof response.changes?.changes === 'number' && response.changes.changes < 0) {
    throw new Error(`${action} failed in the native SQLite engine`)
  }
}

/**
 * Browser builds use IndexedDB. Native Android/iOS builds use SQLCipher SQLite.
 * The native app-state row is a compatibility bridge while the UI is migrated
 * from its original single AppData object to the normalized relational tables.
 */
const LEGACY_BROWSER_DATABASE_NAME = 'log-together-local'
let activeBrowserDatabaseName = LEGACY_BROWSER_DATABASE_NAME
let activeNativeDatabaseName = LEGACY_LOCAL_DATABASE_NAME
let activeWorkspaceUserId: string | null = null
const ACTIVE_WORKSPACE_KEY = 'log-together-active-workspace-v1'
function scopedStorageKey(key: string): string {
  return activeWorkspaceUserId && activeNativeDatabaseName !== LEGACY_LOCAL_DATABASE_NAME
    ? `${key}:${activeWorkspaceUserId}`
    : key
}
const BROWSER_DATABASE_VERSION = 6
const OBJECT_STORE = 'app'
const GPS_POINTS_STORE = 'gps_track_points'
const SYNC_STORE = 'sync_items'
const SYNC_QUEUE_KEY = 'log-together-sync-queue-v1'
const GPS_TRACK_SEQUENCE_INDEX = 'track_sequence'
const GPS_TRACK_SEQUENCE_ID_INDEX = 'track_sequence_id'
const GPS_TRACK_TIME_INDEX = 'track_time_sequence'
const DATA_KEY = 'workspace'
const LEGACY_STORAGE_KEY = 'log-together-local-v1'
let activeAdapter: 'sqlite' | 'indexeddb' | 'localstorage' | null = null
let nativeDatabaseReady: Promise<void> | null = null
// Serialize whole-workspace writes so frequent GPS callbacks cannot overlap SQLite transactions.
let appDataSaveQueue: Promise<void> = Promise.resolve()
let accountWorkspaceSwitchPending = false

/** Serialize sync-queue mutations with app/GPS writes so workspace switches wait for all local commits. */
function enqueueAppDataWrite<T>(operation: () => Promise<T>): Promise<T> {
  if (accountWorkspaceSwitchPending) {
    return Promise.reject(new Error('帳號資料空間正在切換，請稍後再試'))
  }
  const write = appDataSaveQueue.then(operation)
  appDataSaveQueue = write.then(() => undefined, () => undefined)
  return write
}
// Keep the last committed native snapshot so GPS callbacks can append only new points.
let lastPersistedNativeSnapshot: AppData | null = null
let lastPersistedGpsPointsSource: GpsTrackPoint[] | null = null
let lastPersistedGpsPointCount = 0
let lastPersistedFirstGpsPoint: GpsTrackPoint | undefined
let lastPersistedLastGpsPoint: GpsTrackPoint | undefined
type NonGpsReferences = Pick<AppData,
  'projects' | 'records' | 'photos' | 'recordHistory' |
  'attendanceEvents' | 'speciesCatalog' | 'habitats' | 'behaviors'
>
let lastPersistedNonGpsReferences: NonGpsReferences | null = null

function setPersistedGpsPointBaseline(data: AppData, committedPointCount = data.gpsTrackPoints.length): void {
  lastPersistedGpsPointsSource = data.gpsTrackPoints
  lastPersistedGpsPointCount = committedPointCount
  lastPersistedFirstGpsPoint = data.gpsTrackPoints[0]
  lastPersistedLastGpsPoint = data.gpsTrackPoints[committedPointCount - 1]
}

function getNonGpsReferences(data: AppData): NonGpsReferences {
  return {
    projects: data.projects,
    records: data.records,
    photos: data.photos,
    recordHistory: data.recordHistory,
    attendanceEvents: data.attendanceEvents,
    speciesCatalog: data.speciesCatalog,
    habitats: data.habitats,
    behaviors: data.behaviors,
  }
}

function sameNonGpsReferences(current: NonGpsReferences, previous: NonGpsReferences): boolean {
  return current.projects === previous.projects &&
    current.records === previous.records &&
    current.photos === previous.photos &&
    current.recordHistory === previous.recordHistory &&
    current.attendanceEvents === previous.attendanceEvents &&
    current.speciesCatalog === previous.speciesCatalog &&
    current.habitats === previous.habitats &&
    current.behaviors === previous.behaviors
}

const defaultData: AppData = {
  version: 3,
  projects: [],
  records: [],
  photos: [],
  recordHistory: [],
  attendanceEvents: [],
  gpsTracks: [],
  gpsTrackPoints: [],
  speciesCatalog: [],
  habitats: ['樹林', '灌叢', '荒地', '草生地', '農地', '空中', '電線', '人工建築', '灘地', '魚塭', '溝渠', '水域環境', '其他'],
  behaviors: ['停棲', '覓食', '鳴叫', '飛行', '移動', '游水', '其他'],
}

export function createEmptyAppData(): AppData {
  return structuredClone(defaultData)
}

function normalizeAppData(value: unknown): AppData {
  if (!value || typeof value !== 'object') return createEmptyAppData()
  const parsed = value as Partial<AppData>
  if (!Array.isArray(parsed.projects) || !Array.isArray(parsed.records)) return createEmptyAppData()
  const records = parsed.records.filter(record => !isDeletedRecordExpired(record.deletedAt))
  const retainedRecordIds = new Set(records.map(record => record.id))
  return {
    version: 3,
    projects: parsed.projects
      .filter((project): project is Project => !!project && typeof project.id === 'string' && typeof project.name === 'string')
      .map(project => {
        const zones = Array.isArray(project.zones)
          ? project.zones.filter(zone => !!zone && typeof zone.id === 'string' && typeof zone.name === 'string')
          : []
        return {
          ...project,
          syncStatus: project.syncStatus ?? 'local',
          zones: zones.map((zone, index) => ({
            ...zone,
            sortOrder: Number.isInteger(zone.sortOrder) && zone.sortOrder >= 0 ? zone.sortOrder : index,
            syncStatus: zone.syncStatus ?? 'local',
          })),
          // Nickname-only legacy entries are demonstration labels, not identities.
          // Never preserve them as if they represented real case members.
          members: Array.isArray(project.memberAccounts) && project.memberAccounts.length
            ? [...new Set(project.memberAccounts.map(member => String(member.nickname ?? '').trim()).filter(Boolean))]
            : ['目前使用者'],
        }
      }),
    records: records.map(record => ({ ...record, altitudeRange: typeof record.altitudeRange === 'string' ? record.altitudeRange : '', syncStatus: record.syncStatus ?? 'local' })),
    photos: Array.isArray(parsed.photos) ? parsed.photos.filter(photo => photo && typeof photo.id === 'string' && typeof photo.observationId === 'string' && typeof photo.localUri === 'string' && records.some(record => record.id === photo.observationId)) : [],
    recordHistory: Array.isArray(parsed.recordHistory) ? parsed.recordHistory.filter(item => retainedRecordIds.has(item.recordId)) : [],
    attendanceEvents: Array.isArray(parsed.attendanceEvents) ? parsed.attendanceEvents : [],
    gpsTracks: Array.isArray(parsed.gpsTracks) ? parsed.gpsTracks.map(track => ({ ...track, syncStatus: track.syncStatus ?? 'local', localPointsReleased: track.localPointsReleased ?? false })) : [],
    gpsTrackPoints: Array.isArray(parsed.gpsTrackPoints) ? parsed.gpsTrackPoints : [],
    speciesCatalog: Array.isArray(parsed.speciesCatalog) ? parsed.speciesCatalog : [],
    habitats: Array.isArray(parsed.habitats) && parsed.habitats.length ? parsed.habitats : [...defaultData.habitats],
    behaviors: Array.isArray(parsed.behaviors) && parsed.behaviors.length ? parsed.behaviors : [...defaultData.behaviors],
  }
}

function openBrowserDatabase(databaseName = activeBrowserDatabaseName): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'))
      return
    }
    const request = indexedDB.open(databaseName, BROWSER_DATABASE_VERSION)
    request.onupgradeneeded = event => {
      const db = request.result
      const transaction = request.transaction
      if (!db.objectStoreNames.contains(OBJECT_STORE)) db.createObjectStore(OBJECT_STORE)
      if (!db.objectStoreNames.contains(SYNC_STORE)) db.createObjectStore(SYNC_STORE, { keyPath: 'id' })
      const gpsStore = db.objectStoreNames.contains(GPS_POINTS_STORE)
        ? transaction?.objectStore(GPS_POINTS_STORE)
        : db.createObjectStore(GPS_POINTS_STORE, { keyPath: 'id' })
      if (gpsStore && !gpsStore.indexNames.contains(GPS_TRACK_SEQUENCE_INDEX)) {
        gpsStore.createIndex(GPS_TRACK_SEQUENCE_INDEX, ['trackId', 'sequenceNo'])
      }
      if (gpsStore && !gpsStore.indexNames.contains(GPS_TRACK_SEQUENCE_ID_INDEX)) {
        gpsStore.createIndex(GPS_TRACK_SEQUENCE_ID_INDEX, ['trackId', 'sequenceNo', 'id'])
      }
      if (gpsStore && !gpsStore.indexNames.contains(GPS_TRACK_TIME_INDEX)) {
        gpsStore.createIndex(GPS_TRACK_TIME_INDEX, ['trackId', 'recordedAt', 'sequenceNo', 'id'])
      }

      // Version 1 stored every GPS point inside the workspace snapshot.
      // Move those points inside the same version-change transaction so the
      // old snapshot is never cleared unless every point is accepted.
      if (event.oldVersion < 2 && transaction) {
        const appStore = transaction.objectStore(OBJECT_STORE)
        const workspaceRequest = appStore.get(DATA_KEY)
        workspaceRequest.onsuccess = () => {
          const workspace = workspaceRequest.result as AppData | undefined
          if (!workspace || !Array.isArray(workspace.gpsTrackPoints)) return
          const gpsStore = transaction.objectStore(GPS_POINTS_STORE)
          for (const point of workspace.gpsTrackPoints) gpsStore.put(point)
          appStore.put({ ...workspace, gpsTrackPoints: [] }, DATA_KEY)
        }
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Unable to open local database'))
    request.onblocked = () => reject(new Error('Local database upgrade is blocked'))
  })
}

async function readFromIndexedDB(includeGpsTrackPoints = true): Promise<AppData | null> {
  const db = await openBrowserDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction([OBJECT_STORE, GPS_POINTS_STORE], 'readonly')
      const workspaceRequest = transaction.objectStore(OBJECT_STORE).get(DATA_KEY)
      const pointsRequest = includeGpsTrackPoints ? transaction.objectStore(GPS_POINTS_STORE).getAll() : null
      let workspace: unknown
      let gpsTrackPoints: GpsTrackPoint[] = []
      workspaceRequest.onsuccess = () => { workspace = workspaceRequest.result }
      if (pointsRequest) pointsRequest.onsuccess = () => {
        gpsTrackPoints = Array.isArray(pointsRequest.result) ? pointsRequest.result as GpsTrackPoint[] : []
      }
      transaction.oncomplete = () => {
        gpsTrackPoints.sort((a, b) =>
          a.trackId.localeCompare(b.trackId) || a.sequenceNo - b.sequenceNo,
        )
        resolve(workspace ? normalizeAppData({ ...(workspace as AppData), gpsTrackPoints }) : null)
      }
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to read local data'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Local read transaction aborted'))
    })
  } finally {
    db.close()
  }
}

/**
 * Read one track in bounded pages. The compound IndexedDB index and SQLite
 * ordering keep each page deterministic without loading other tracks.
 */
export async function loadGpsTrackPoints(
  trackId: string,
  offset = 0,
  limit = 1000,
): Promise<GpsTrackPoint[]> {
  const safeOffset = Math.max(0, Math.floor(offset))
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)))
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const rows = await nativeQuery(
      `SELECT * FROM gps_track_points WHERE track_id = ? ORDER BY sequence_no ASC, id ASC LIMIT ? OFFSET ?`,
      [trackId, safeLimit, safeOffset],
    )
    return rows.map(row => ({
      id: asString(row.id), trackId: asString(row.track_id), sequenceNo: asNumber(row.sequence_no),
      recordedAt: asString(row.recorded_at), latitude: asNumber(row.latitude), longitude: asNumber(row.longitude),
      altitudeM: typeof row.altitude_m === 'number' ? row.altitude_m : null,
      accuracyM: typeof row.accuracy_m === 'number' ? row.accuracy_m : null,
      speedMps: typeof row.speed_mps === 'number' ? row.speed_mps : null,
      headingDegrees: typeof row.heading_degrees === 'number' ? row.heading_degrees : null,
    }))
  }
  if (typeof indexedDB === 'undefined') {
    return (readLegacyLocalStorage()?.gpsTrackPoints ?? [])
      .filter(point => point.trackId === trackId)
      .sort((a, b) => a.sequenceNo - b.sequenceNo || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(safeOffset, safeOffset + safeLimit)
  }
  const db = await openBrowserDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(GPS_POINTS_STORE, 'readonly')
      const index = transaction.objectStore(GPS_POINTS_STORE).index(GPS_TRACK_SEQUENCE_INDEX)
      const range = IDBKeyRange.bound([trackId, 0], [trackId, Number.MAX_SAFE_INTEGER])
      const results: GpsTrackPoint[] = []
      let skipped = 0
      const request = index.openCursor(range, 'next')
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor || results.length >= safeLimit) return
        if (skipped < safeOffset) skipped += 1
        else results.push(cursor.value as GpsTrackPoint)
        cursor.continue()
      }
      transaction.oncomplete = () => resolve(results)
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to load GPS track page'))
      transaction.onabort = () => reject(transaction.error ?? new Error('GPS track page read aborted'))
    })
  } finally {
    db.close()
  }
}

/**
 * Keyset-paginated read for long tracks. Unlike OFFSET, each page resumes
 * from the last sequence number and does not rescan all earlier points.
 */
export async function loadGpsTrackPointsAfter(
  trackId: string,
  afterSequenceNo = -1,
  limit = 2000,
  afterPointId = '',
): Promise<GpsTrackPoint[]> {
  const safeAfter = Math.max(-1, Math.floor(afterSequenceNo))
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)))
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const rows = await nativeQuery(
      'SELECT * FROM gps_track_points WHERE track_id = ? AND sequence_no > ? ORDER BY sequence_no ASC LIMIT ?',
      [trackId, safeAfter, safeLimit],
    )
    return rows.map(row => ({
      id: asString(row.id), trackId: asString(row.track_id), sequenceNo: asNumber(row.sequence_no),
      recordedAt: asString(row.recorded_at), latitude: asNumber(row.latitude), longitude: asNumber(row.longitude),
      altitudeM: typeof row.altitude_m === 'number' ? row.altitude_m : null,
      accuracyM: typeof row.accuracy_m === 'number' ? row.accuracy_m : null,
      speedMps: typeof row.speed_mps === 'number' ? row.speed_mps : null,
      headingDegrees: typeof row.heading_degrees === 'number' ? row.heading_degrees : null,
    }))
  }
  if (typeof indexedDB === 'undefined') {
    return (readLegacyLocalStorage()?.gpsTrackPoints ?? [])
      .filter(point => point.trackId === trackId && (point.sequenceNo > safeAfter ||
        (point.sequenceNo === safeAfter && point.id > afterPointId)))
      .sort((a, b) => a.sequenceNo - b.sequenceNo || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, safeLimit)
  }
  const db = await openBrowserDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(GPS_POINTS_STORE, 'readonly')
      const index = transaction.objectStore(GPS_POINTS_STORE).index(GPS_TRACK_SEQUENCE_ID_INDEX)
      const range = IDBKeyRange.bound(
        [trackId, safeAfter, afterPointId],
        [trackId, Number.MAX_SAFE_INTEGER, '\uffff'],
        true,
        false,
      )
      const results: GpsTrackPoint[] = []
      const request = index.openCursor(range, 'next')
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor || results.length >= safeLimit) return
        results.push(cursor.value as GpsTrackPoint)
        cursor.continue()
      }
      transaction.oncomplete = () => resolve(results)
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to load GPS track page'))
      transaction.onabort = () => reject(transaction.error ?? new Error('GPS track page read aborted'))
    })
  } finally {
    db.close()
  }
}

/**
 * Read one track in recorded-time order for a stable, memory-bounded two-way
 * merge. The compound key provides keyset pagination without OFFSET rescans.
 */
export async function loadGpsTrackPointsAfterTime(
  trackId: string,
  after: { recordedAt: string; sequenceNo: number; id: string } | null = null,
  limit = 1000,
): Promise<GpsTrackPoint[]> {
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)))
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const rows = after
      ? await nativeQuery(
        `SELECT * FROM gps_track_points
         WHERE track_id = ? AND (
           recorded_at > ? OR
           (recorded_at = ? AND sequence_no > ?) OR
           (recorded_at = ? AND sequence_no = ? AND id > ?)
         )
         ORDER BY recorded_at, sequence_no, id LIMIT ?`,
        [trackId, after.recordedAt, after.recordedAt, after.sequenceNo,
          after.recordedAt, after.sequenceNo, after.id, safeLimit],
      )
      : await nativeQuery(
        'SELECT * FROM gps_track_points WHERE track_id = ? ORDER BY recorded_at, sequence_no, id LIMIT ?',
        [trackId, safeLimit],
      )
    return rows.map(row => ({
      id: asString(row.id), trackId: asString(row.track_id), sequenceNo: asNumber(row.sequence_no),
      recordedAt: asString(row.recorded_at), latitude: asNumber(row.latitude), longitude: asNumber(row.longitude),
      altitudeM: typeof row.altitude_m === 'number' ? row.altitude_m : null,
      accuracyM: typeof row.accuracy_m === 'number' ? row.accuracy_m : null,
      speedMps: typeof row.speed_mps === 'number' ? row.speed_mps : null,
      headingDegrees: typeof row.heading_degrees === 'number' ? row.heading_degrees : null,
    }))
  }
  if (typeof indexedDB === 'undefined') {
    return (readLegacyLocalStorage()?.gpsTrackPoints ?? [])
      .filter(point => point.trackId === trackId && (!after ||
        point.recordedAt > after.recordedAt ||
        (point.recordedAt === after.recordedAt && (point.sequenceNo > after.sequenceNo ||
          (point.sequenceNo === after.sequenceNo && point.id > after.id)))))
      .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) ||
        a.sequenceNo - b.sequenceNo || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, safeLimit)
  }
  const db = await openBrowserDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(GPS_POINTS_STORE, 'readonly')
      const index = transaction.objectStore(GPS_POINTS_STORE).index(GPS_TRACK_TIME_INDEX)
      const lower: IDBValidKey = after
        ? [trackId, after.recordedAt, after.sequenceNo, after.id]
        : [trackId, '', -1, '']
      const upper: IDBValidKey = [trackId, '\uffff', Number.MAX_SAFE_INTEGER, '\uffff']
      const range = IDBKeyRange.bound(lower, upper, !!after, false)
      const results: GpsTrackPoint[] = []
      const request = index.openCursor(range, 'next')
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor || results.length >= safeLimit) return
        results.push(cursor.value as GpsTrackPoint)
        cursor.continue()
      }
      transaction.oncomplete = () => resolve(results)
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to load time-ordered GPS page'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Time-ordered GPS page read aborted'))
    })
  } finally {
    db.close()
  }
}

/** Read only the newest persisted point for a track; used when resuming a recording. */
export async function loadGpsTrackLastPoint(trackId: string): Promise<GpsTrackPoint | null> {
  if (!trackId) return null
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const rows = await nativeQuery(
      'SELECT * FROM gps_track_points WHERE track_id = ? ORDER BY sequence_no DESC, id DESC LIMIT 1',
      [trackId],
    )
    const row = rows[0]
    if (!row) return null
    return {
      id: asString(row.id),
      trackId: asString(row.track_id),
      sequenceNo: asNumber(row.sequence_no),
      recordedAt: asString(row.recorded_at),
      latitude: asNumber(row.latitude),
      longitude: asNumber(row.longitude),
      altitudeM: typeof row.altitude_m === 'number' ? row.altitude_m : null,
      accuracyM: typeof row.accuracy_m === 'number' ? row.accuracy_m : null,
      speedMps: typeof row.speed_mps === 'number' ? row.speed_mps : null,
      headingDegrees: typeof row.heading_degrees === 'number' ? row.heading_degrees : null,
    }
  }
  if (typeof indexedDB === 'undefined') {
    const latest = (readLegacyLocalStorage()?.gpsTrackPoints ?? [])
      .filter(point => point.trackId === trackId)
      .sort((a, b) => b.sequenceNo - a.sequenceNo || (a.id > b.id ? -1 : a.id < b.id ? 1 : 0))[0]
    return latest ?? null
  }
  const db = await openBrowserDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(GPS_POINTS_STORE, 'readonly')
      const range = IDBKeyRange.bound([trackId, 0], [trackId, Number.MAX_SAFE_INTEGER])
      const request = transaction.objectStore(GPS_POINTS_STORE)
        .index(GPS_TRACK_SEQUENCE_INDEX).openCursor(range, 'prev')
      let result: GpsTrackPoint | null = null
      request.onsuccess = () => {
        const cursor = request.result
        if (cursor) result = cursor.value as GpsTrackPoint
      }
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to load latest GPS point'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Latest GPS point read aborted'))
    })
  } finally {
    db.close()
  }
}

/**
 * Append a committed GPS batch without requiring the UI to retain the full
 * history in memory. Duplicate IDs or (track, sequence) pairs abort the batch.
 */
let gpsPointAppendFailure: unknown = null

export async function waitForGpsStorageIdle(): Promise<void> {
  await appDataSaveQueue
}

export async function resetGpsPointAppendFailure(): Promise<void> {
  await appDataSaveQueue
  gpsPointAppendFailure = null
}

async function performAppendGpsTrackPoints(points: GpsTrackPoint[], allowExisting = false): Promise<void> {
  if (!points.length) return
  const seen = new Set<string>()
  for (const point of points) {
    if (!point.id || !point.trackId || !Number.isSafeInteger(point.sequenceNo) || point.sequenceNo < 0 ||
      !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
      !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180 ||
      !Number.isFinite(new Date(point.recordedAt).getTime()) ||
      (point.altitudeM !== null && !Number.isFinite(point.altitudeM)) ||
      (point.accuracyM !== null && (!Number.isFinite(point.accuracyM) || point.accuracyM < 0)) ||
      (point.speedMps !== null && (!Number.isFinite(point.speedMps) || point.speedMps < 0)) ||
      (point.headingDegrees !== null && (!Number.isFinite(point.headingDegrees) || point.headingDegrees < 0 || point.headingDegrees >= 360))) {
      throw new Error('GPS point batch contains invalid coordinates or metadata')
    }
    const key = point.trackId + ':' + point.sequenceNo
    if (seen.has(key)) throw new Error('GPS point batch contains duplicate sequence numbers')
    seen.add(key)
  }

  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    await nativeExecute('BEGIN IMMEDIATE TRANSACTION')
    try {
      for (const point of points) {
        await nativeRun(
          `${allowExisting ? 'INSERT OR REPLACE' : 'INSERT'} INTO gps_track_points
           (id, track_id, sequence_no, recorded_at, latitude, longitude, altitude_m, accuracy_m, speed_mps, heading_degrees, raw_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
          [point.id, point.trackId, point.sequenceNo, point.recordedAt, point.latitude, point.longitude,
            point.altitudeM, point.accuracyM, point.speedMps, point.headingDegrees],
        )
      }
      await nativeExecute('COMMIT')
    } catch (error) {
      try { await nativeExecute('ROLLBACK') } catch { /* retain original error */ }
      throw error
    }
    return
  }

  if (typeof indexedDB === 'undefined') {
    const saved = readLegacyLocalStorage() ?? createEmptyAppData()
    const existing = new Set(saved.gpsTrackPoints.map(point => `${point.trackId}:${point.sequenceNo}`))
    if (!allowExisting && points.some(point => existing.has(`${point.trackId}:${point.sequenceNo}`))) {
      throw new Error('GPS point sequence already exists in local storage')
    }
    if (allowExisting) {
      const incoming = new Map(points.map(point => [point.trackId + ':' + point.sequenceNo, point]))
      saved.gpsTrackPoints = saved.gpsTrackPoints.filter(point => !incoming.has(point.trackId + ':' + point.sequenceNo))
    }
    saved.gpsTrackPoints.push(...points)
    if (typeof localStorage === 'undefined') throw new Error('No supported local storage is available')
    localStorage.setItem(scopedStorageKey(LEGACY_STORAGE_KEY), JSON.stringify(saved))
    return
  }
  const db = await openBrowserDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(GPS_POINTS_STORE, 'readwrite')
      const store = transaction.objectStore(GPS_POINTS_STORE)
      const sequenceIndex = store.index(GPS_TRACK_SEQUENCE_INDEX)
      for (const point of points) {
        const existing = sequenceIndex.getKey([point.trackId, point.sequenceNo])
        existing.onsuccess = () => {
          if (existing.result !== undefined) {
            if (!allowExisting) {
              transaction.abort()
              return
            }
            // A full workspace download may include points already stored on
            // this browser (for example, the same account's previously synced
            // track). In that case merge the cloud copy instead of aborting the
            // entire transaction. If the sequence exists under a different
            // primary key, replace that stale local row with the cloud row.
            if (String(existing.result) !== point.id) store.delete(existing.result)
            store.put(point)
            return
          }
          store.add(point)
        }
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to append GPS point batch'))
      transaction.onabort = () => reject(transaction.error ?? new Error('GPS point batch was rolled back'))
    })
  } finally {
    db.close()
  }
}


/** Serialize GPS batches so native transactions and IndexedDB commits keep sequence order. */
export function appendGpsTrackPoints(points: GpsTrackPoint[], options: { enqueueSync?: boolean; allowExisting?: boolean } = {}): Promise<void> {
  if (accountWorkspaceSwitchPending) return Promise.reject(new Error('帳號資料空間正在切換，GPS 資料暫時無法寫入'))
  if (!points.length) return Promise.resolve()
  if (gpsPointAppendFailure) return Promise.reject(gpsPointAppendFailure)
  const write = appDataSaveQueue.then(async () => {
    if (gpsPointAppendFailure) throw gpsPointAppendFailure
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await performAppendGpsTrackPoints(points, options.allowExisting === true)
        if (options.enqueueSync !== false && lastPersistedNativeSnapshot) {
          const changedTrackIds = new Set(points.map(point => point.trackId))
          for (const trackId of changedTrackIds) {
            const before = lastPersistedNativeSnapshot
            const track = before.gpsTracks.find(item => item.id === trackId)
            if (!track) continue
            const after = {
              ...before,
              gpsTracks: before.gpsTracks.map(item => item.id === trackId
                ? { ...item, updatedAt: new Date().toISOString() }
                : item),
            }
            await persistSyncChanges(before, after)
          }
        }
        return
      } catch (error) {
        lastError = error
        if (attempt < 2) await new Promise<void>(resolve => setTimeout(resolve, 250 * (attempt + 1)))
      }
    }
    gpsPointAppendFailure = lastError
    throw lastError
  })
  appDataSaveQueue = write.catch(() => undefined)
  return write
}

const GPS_MERGE_PENDING_PREFIX = '__LOG_TOGETHER_MERGE_PENDING__:'

/** Recover hidden merge jobs left behind if the app was closed mid-merge. */
export async function recoverInterruptedGpsMerges(tracks: GpsTrack[]): Promise<GpsTrack[]> {
  const pending = tracks.filter(track => track.name.startsWith(GPS_MERGE_PENDING_PREFIX))
  if (!pending.length) return tracks
  const now = new Date().toISOString()
  for (const track of pending) await deleteGpsTrackPointsForTrack(track.id)
  const pendingIds = new Set(pending.map(track => track.id))
  return tracks.map(track => pendingIds.has(track.id)
    ? { ...track, name: '合併未完成（已清理）', status: 'deleted', deletedAt: now, updatedAt: now }
    : track)
}

export function isGpsMergePending(track: GpsTrack): boolean {
  return track.name.startsWith(GPS_MERGE_PENDING_PREFIX)
}

/** Remove only a partially-created destination track during a failed merge rollback. */
export function deleteGpsTrackPointsForTrack(trackId: string): Promise<void> {
  if (accountWorkspaceSwitchPending) return Promise.reject(new Error('帳號資料空間正在切換，GPS 資料暫時無法刪除'))
  if (!trackId) return Promise.resolve()
  // Serialize this deletion with saves and GPS appends. Account switching waits
  // for this queue before changing the active database, so a rollback can never
  // continue against the next account's workspace.
  const write = appDataSaveQueue.then(async () => {
    if (Capacitor.isNativePlatform()) {
      await initializeNativeDatabase()
      await nativeExecute('BEGIN IMMEDIATE TRANSACTION')
      try {
        await nativeRun('DELETE FROM gps_track_points WHERE track_id = ?', [trackId])
        await nativeExecute('COMMIT')
      } catch (error) {
        try { await nativeExecute('ROLLBACK') } catch { /* retain original error */ }
        throw error
      }
      return
    }
    if (typeof indexedDB === 'undefined') {
      const saved = readLegacyLocalStorage() ?? createEmptyAppData()
      saved.gpsTrackPoints = saved.gpsTrackPoints.filter(point => point.trackId !== trackId)
      if (typeof localStorage === 'undefined') throw new Error('No supported local storage is available')
      localStorage.setItem(scopedStorageKey(LEGACY_STORAGE_KEY), JSON.stringify(saved))
      return
    }
    const db = await openBrowserDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(GPS_POINTS_STORE, 'readwrite')
        const range = IDBKeyRange.bound([trackId, 0], [trackId, Number.MAX_SAFE_INTEGER])
        const request = transaction.objectStore(GPS_POINTS_STORE).index(GPS_TRACK_SEQUENCE_INDEX).openCursor(range)
        request.onsuccess = () => {
          const cursor = request.result
          if (!cursor) return
          cursor.delete()
          cursor.continue()
        }
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error ?? new Error('Unable to roll back partial GPS merge'))
        transaction.onabort = () => reject(transaction.error ?? new Error('GPS merge rollback aborted'))
      })
    } finally {
      db.close()
    }
  })
  appDataSaveQueue = write.catch(() => undefined)
  return write
}

export async function loadGpsTrackPointCounts(): Promise<Map<string, number>> {
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const rows = await nativeQuery('SELECT track_id, COUNT(*) AS point_count FROM gps_track_points GROUP BY track_id')
    return new Map(rows.map(row => [asString(row.track_id), asNumber(row.point_count)]))
  }
  if (typeof indexedDB === 'undefined') {
    const counts = new Map<string, number>()
    for (const point of readLegacyLocalStorage()?.gpsTrackPoints ?? []) {
      counts.set(point.trackId, (counts.get(point.trackId) ?? 0) + 1)
    }
    return counts
  }
  const db = await openBrowserDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(GPS_POINTS_STORE, 'readonly')
      const store = transaction.objectStore(GPS_POINTS_STORE)
      const counts = new Map<string, number>()
      const request = store.openCursor()
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        const point = cursor.value as GpsTrackPoint
        counts.set(point.trackId, (counts.get(point.trackId) ?? 0) + 1)
        cursor.continue()
      }
      transaction.oncomplete = () => resolve(counts)
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to count GPS points'))
      transaction.onabort = () => reject(transaction.error ?? new Error('GPS point count aborted'))
    })
  } finally {
    db.close()
  }
}

/**
 * Full-fidelity read for explicit backup/restore and merge workflows only.
 * Callers should prefer loadGpsTrackPoints for ordinary track viewing.
 */
export async function loadAllGpsTrackPoints(tracks: GpsTrack[]): Promise<GpsTrackPoint[]> {
  const result: GpsTrackPoint[] = []
  const pageSize = 5000
  for (const track of tracks) {
    let afterSequenceNo = -1
    let afterPointId = ''
    while (true) {
      const page = await loadGpsTrackPointsAfter(track.id, afterSequenceNo, pageSize, afterPointId)
      result.push(...page)
      if (page.length < pageSize) break
      const last = page[page.length - 1]
      afterSequenceNo = last.sequenceNo
      afterPointId = last.id
    }
  }
  return result
}

async function appendBrowserGpsChanges(
  points: GpsTrackPoint[],
  tracks: GpsTrack[],
  syncChanges?: { before: AppData; after: AppData },
): Promise<void> {
  if (points.length === 0 && tracks.length === 0) return
  const changes = syncChanges ? collectSyncChanges(syncChanges.before, syncChanges.after) : []
  const storeNames = changes.length ? [OBJECT_STORE, GPS_POINTS_STORE, SYNC_STORE] : [OBJECT_STORE, GPS_POINTS_STORE]
  const db = await openBrowserDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeNames, 'readwrite')
      const gpsStore = transaction.objectStore(GPS_POINTS_STORE)
      for (const point of points) gpsStore.put(point)

      const appStore = transaction.objectStore(OBJECT_STORE)
      const workspaceRequest = appStore.get(DATA_KEY)
      workspaceRequest.onsuccess = () => {
        const workspace = workspaceRequest.result as AppData | undefined
        if (!workspace) {
          transaction.abort()
          return
        }
        appStore.put({ ...workspace, gpsTracks: tracks, gpsTrackPoints: [] }, DATA_KEY)
        if (changes.length) {
          const syncStore = transaction.objectStore(SYNC_STORE)
          const queueRequest = syncStore.getAll()
          queueRequest.onsuccess = () => {
            try {
              syncStore.clear()
              for (const entry of buildSyncStoreEntries(queueRequest.result as SyncStoreItem[], changes, new Date().toISOString())) syncStore.put(entry)
            } catch {
              transaction.abort()
            }
          }
        }
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to append GPS data'))
      transaction.onabort = () => reject(transaction.error ?? new Error('GPS append transaction aborted'))
    })
  } finally {
    db.close()
  }
}

async function writeToIndexedDB(
  data: AppData,
  preserveGpsPoints = false,
  syncChanges?: { before: AppData; after: AppData },
): Promise<void> {
  const changes = syncChanges ? collectSyncChanges(syncChanges.before, syncChanges.after) : []
  const storeNames = changes.length ? [OBJECT_STORE, GPS_POINTS_STORE, SYNC_STORE] : [OBJECT_STORE, GPS_POINTS_STORE]
  const db = await openBrowserDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeNames, 'readwrite')
      const workspaceSnapshot = { ...data, gpsTrackPoints: [] }
      transaction.objectStore(OBJECT_STORE).put(workspaceSnapshot, DATA_KEY)
      if (!preserveGpsPoints) {
        const gpsStore = transaction.objectStore(GPS_POINTS_STORE)
        gpsStore.clear()
        for (const point of data.gpsTrackPoints) gpsStore.put(point)
      }
      if (changes.length) {
        const syncStore = transaction.objectStore(SYNC_STORE)
        const queueRequest = syncStore.getAll()
        queueRequest.onsuccess = () => {
          try {
            syncStore.clear()
            for (const entry of buildSyncStoreEntries(queueRequest.result as SyncStoreItem[], changes, new Date().toISOString())) syncStore.put(entry)
          } catch {
            transaction.abort()
          }
        }
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to save local data'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Local write transaction aborted'))
    })
  } finally {
    db.close()
  }
}

function readLegacyLocalStorage(): AppData | null {
  if (typeof localStorage === 'undefined') return null

  const raw = localStorage.getItem(scopedStorageKey(LEGACY_STORAGE_KEY))
  if (!raw) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Legacy local data is not valid JSON; original data was preserved')
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as Partial<AppData>).projects) ||
    !Array.isArray((parsed as Partial<AppData>).records)
  ) {
    throw new Error('Legacy local data has an unsupported structure; original data was preserved')
  }

  return normalizeAppData(parsed)
}

function createDatabasePassphrase(): string {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Secure random number generation is unavailable; encrypted database was not opened')
  }
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
}

async function initializeNativeDatabase(): Promise<void> {
  if (!nativeDatabaseReady) {
    nativeDatabaseReady = (async () => {
      const encryptionEnabled = await nativeSQLite.isInConfigEncryption()
      if (!encryptionEnabled.result) {
        throw new Error('Native database encryption is not enabled; local database was not opened')
      }

      const secret = await nativeSQLite.isSecretStored()
      if (!secret.result) {
        // The plugin stores this passphrase in Android Keystore-backed encrypted
        // preferences or the iOS Keychain; it is never written to app storage.
        await nativeSQLite.setEncryptionSecret({ passphrase: createDatabasePassphrase() })
      }

      const connectionIsConsistent = await nativeSQLite.checkConnectionsConsistency({
        dbNames: [activeNativeDatabaseName],
        openModes: ['RW'],
      })
      if (!connectionIsConsistent.result) {
        await nativeSQLite.createConnection({
          database: activeNativeDatabaseName,
          encrypted: true,
          mode: 'secret',
          version: LOCAL_DATABASE_VERSION,
          readonly: false,
        })
      }
      const databaseIsOpen = await nativeSQLite.isDBOpen({ database: activeNativeDatabaseName, readonly: false })
      if (!databaseIsOpen.result) {
        await nativeSQLite.open({ database: activeNativeDatabaseName, readonly: false })
      }
      const databaseIsEncrypted = await nativeSQLite.isDatabaseEncrypted({ database: activeNativeDatabaseName, readonly: false })
      if (!databaseIsEncrypted.result) {
        throw new Error('Native database encryption verification failed; local database was not used')
      }
      await applyLocalDatabaseSchema({
        query: async statement => nativeSQLite.query({
          database: activeNativeDatabaseName,
          statement,
          readonly: false,
        }),
        execute: async statement => {
          const result = await nativeSQLite.execute({
            database: activeNativeDatabaseName,
            statements: statement,
            transaction: false,
            readonly: false,
          })
          assertNativeSQLiteSuccess(result, 'Database schema migration')
          return result
        },
      })
    })().catch(error => {
      nativeDatabaseReady = null
      throw error
    })
  }
  await nativeDatabaseReady
}

async function nativeQuery(
  statement: string,
  values: SqlValue[] = [],
): Promise<Record<string, unknown>[]> {
  const result = await nativeSQLite.query({
    database: activeNativeDatabaseName,
    statement,
    values,
    readonly: false,
  })
  assertNativeSQLiteSuccess(result, 'Reading native local data')
  if (!Array.isArray(result.values)) {
    throw new Error('Native local database returned an invalid query result')
  }
  return result.values
}

async function nativeRun(statement: string, values: SqlValue[] = []): Promise<void> {
  const result = await nativeSQLite.run({
    database: activeNativeDatabaseName,
    statement,
    values,
    transaction: false,
    readonly: false,
  })
  assertNativeSQLiteSuccess(result, 'Writing native local data')
}

async function nativeExecute(statement: string): Promise<void> {
  const result = await nativeSQLite.execute({
    database: activeNativeDatabaseName,
    statements: statement,
    transaction: false,
    readonly: false,
  })
  assertNativeSQLiteSuccess(result, 'Updating native local database')
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function parseHistorySnapshot(value: unknown): Omit<SurveyRecord, 'deletedAt'> {
  if (typeof value !== 'string') throw new Error('Record history snapshot is missing')
  const parsed: unknown = JSON.parse(value)
  if (!parsed || typeof parsed !== 'object') throw new Error('Record history snapshot is invalid')
  return parsed as Omit<SurveyRecord, 'deletedAt'>
}

async function readNativeSnapshot(): Promise<AppData | null> {
  const countRows = await nativeQuery('SELECT COUNT(*) AS row_count FROM app_state')
  const rowCount = countRows[0]?.row_count
  if (typeof rowCount !== 'number') {
    throw new Error('Unable to verify native local data; original data was preserved')
  }
  if (rowCount === 0) return null
  if (rowCount !== 1) throw new Error('Native local data contains an unexpected number of workspace rows')

  const rows = await nativeQuery(
    'SELECT payload_json FROM app_state WHERE id = ?',
    ['workspace'],
  )
  const raw = rows[0]?.payload_json
  if (typeof raw !== 'string') {
    throw new Error('Native local data could not be read; original data was preserved')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Native local data is not valid JSON; original data was preserved')
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as Partial<AppData>).projects) ||
    !Array.isArray((parsed as Partial<AppData>).records)
  ) {
    throw new Error('Native local data has an unsupported structure; original data was preserved')
  }
  return normalizeAppData(parsed)
}

async function readNativeRelationalData(includeGpsTrackPoints = true): Promise<AppData> {
  const requiredTables = [
    'users',
    'projects',
    'project_members',
    'zones',
    'observations',
    'observation_photos',
    'observation_history',
    'habitat_options',
    'behavior_options',
    'species_catalog',
    'attendance_events',
    'gps_tracks',
    'gps_track_points',
  ]
  const tableRows = await nativeQuery(
    `SELECT COUNT(*) AS table_count FROM sqlite_master
     WHERE type = 'table' AND name IN (${requiredTables.map(() => '?').join(', ')})`,
    requiredTables,
  )
  if (tableRows[0]?.table_count !== requiredTables.length) {
    throw new Error('The local database schema is incomplete; saved data was not replaced')
  }

  const countRows = await nativeQuery(`SELECT
    (SELECT COUNT(*) FROM users) AS users_count,
    (SELECT COUNT(*) FROM projects) AS projects_count,
    (SELECT COUNT(*) FROM project_members) AS members_count,
    (SELECT COUNT(*) FROM zones) AS zones_count,
    (SELECT COUNT(*) FROM observations) AS observations_count,
    (SELECT COUNT(*) FROM observation_history) AS history_count,
    (SELECT COUNT(*) FROM habitat_options) AS habitats_count,
    (SELECT COUNT(*) FROM behavior_options) AS behaviors_count,
    (SELECT COUNT(*) FROM species_catalog) AS species_count,
    (SELECT COUNT(*) FROM attendance_events) AS attendance_count,
    (SELECT COUNT(*) FROM gps_tracks) AS tracks_count,
    (SELECT COUNT(*) FROM gps_track_points) AS track_points_count`)
  if (!countRows[0] || Object.values(countRows[0]).some(value => typeof value !== 'number')) {
    throw new Error('Unable to verify normalized local data; saved data was not replaced')
  }

  const projectRows = await nativeQuery('SELECT * FROM projects ORDER BY created_at DESC, id')
  const zoneRows = await nativeQuery('SELECT * FROM zones ORDER BY project_id, sort_order, id')
  const memberRows = await nativeQuery(`SELECT pm.project_id, pm.user_id, pm.membership_role, u.nickname
    FROM project_members pm
    INNER JOIN users u ON u.id = pm.user_id
    WHERE pm.removed_at IS NULL
    ORDER BY pm.project_id, pm.sort_order, pm.user_id`)
  const recordRows = await nativeQuery('SELECT * FROM observations ORDER BY created_at DESC, id')
  const photoRows = await nativeQuery('SELECT * FROM observation_photos ORDER BY created_at, id')
  const historyRows = await nativeQuery('SELECT * FROM observation_history ORDER BY changed_at DESC, id')
  const habitatRows = await nativeQuery('SELECT label FROM habitat_options WHERE is_active = 1 ORDER BY sort_order, id')
  const behaviorRows = await nativeQuery('SELECT label FROM behavior_options WHERE is_active = 1 ORDER BY sort_order, id')
  const speciesRows = await nativeQuery('SELECT * FROM species_catalog ORDER BY class_name, order_name, family, common_name')
  const attendanceRows = await nativeQuery("SELECT * FROM attendance_events WHERE user_id = 'local-user' ORDER BY recorded_at DESC, id DESC")
  const trackRows = await nativeQuery("SELECT * FROM gps_tracks WHERE creator_user_id = 'local-user' ORDER BY started_at DESC, id DESC")
  const trackPointRows = includeGpsTrackPoints
    ? await nativeQuery('SELECT * FROM gps_track_points ORDER BY track_id, sequence_no')
    : []

  const zonesByProject = new Map<string, Zone[]>()
  for (const row of zoneRows) {
    const projectId = asString(row.project_id)
    const zones = zonesByProject.get(projectId) ?? []
    zones.push({
      id: asString(row.id),
      name: asString(row.name),
      sortOrder: asNumber(row.sort_order),
    })
    zonesByProject.set(projectId, zones)
  }

  const membersByProject = new Map<string, string[]>()
  const memberAccountsByProject = new Map<string, ProjectMemberIdentity[]>()
  for (const row of memberRows) {
    const projectId = asString(row.project_id)
    const nickname = asString(row.nickname)
    const members = membersByProject.get(projectId) ?? []
    members.push(nickname)
    membersByProject.set(projectId, members)
    const identities = memberAccountsByProject.get(projectId) ?? []
    identities.push({ userId: asString(row.user_id), nickname, role: row.membership_role === 'creator' || row.membership_role === 'owner' ? 'owner' : row.membership_role === 'admin' ? 'admin' : 'member' })
    memberAccountsByProject.set(projectId, identities)
  }

  const projects: Project[] = projectRows.map(row => ({
    id: asString(row.id),
    name: asString(row.name),
    startDate: asString(row.start_date),
    endDate: asString(row.end_date),
    description: asString(row.description),
    status: row.status === '已完成' ? '已完成' : '進行中',
    zones: zonesByProject.get(asString(row.id)) ?? [],
    members: membersByProject.get(asString(row.id)) ?? [],
    creatorUserId: typeof row.creator_user_id === 'string' ? row.creator_user_id : undefined,
    memberAccounts: memberAccountsByProject.get(asString(row.id)) ?? [],
    accessRevoked: asNumber(row.access_revoked, 0) === 1,
    localDataReleased: asNumber(row.local_data_released, 0) === 1,
    createdAt: asString(row.created_at),
    ...(typeof row.archived_at === 'string' ? { archivedAt: row.archived_at } : {}),
  }))

  const records: SurveyRecord[] = recordRows.map(row => {
    const observedAt = asString(row.observed_at)
    const record: SurveyRecord = {
      id: asString(row.id),
      projectId: asString(row.project_id),
      zoneId: asString(row.zone_id),
      authorUserId: typeof row.creator_user_id === 'string' ? row.creator_user_id : undefined,
      authorNicknameSnapshot: typeof row.creator_nickname_snapshot === 'string' ? row.creator_nickname_snapshot : undefined,
      species: asString(row.species_name_snapshot),
      count: asNumber(row.count_value, 1),
      latitude: typeof row.latitude === 'number' ? row.latitude : null,
      longitude: typeof row.longitude === 'number' ? row.longitude : null,
      gpsAccuracyM: typeof row.gps_accuracy_m === 'number' ? row.gps_accuracy_m : null,
      altitudeM: typeof row.altitude_m === 'number' ? row.altitude_m : null,
      direction: asString(row.direction),
      surveyDate: observedAt.slice(0, 10),
      surveyTime: observedAt.slice(11, 16),
      habitat: asString(row.habitat_value),
      behavior: asString(row.behavior_value),
      notes: asString(row.notes),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
    }
    if (typeof row.deleted_at === 'string') record.deletedAt = row.deleted_at
    return record
  })

  const recordHistory: RecordHistory[] = historyRows.map(row => ({
    id: asString(row.id),
    recordId: asString(row.observation_id),
    changedAt: asString(row.changed_at),
    before: parseHistorySnapshot(row.before_json),
    after: parseHistorySnapshot(row.after_json),
  }))

  return normalizeAppData({
    version: 3,
    projects,
    records,
    photos: photoRows.map(row => ({
      id: asString(row.id),
      observationId: asString(row.observation_id),
      localUri: asString(row.local_uri),
      mimeType: asString(row.mime_type),
      fileSizeBytes: asNumber(row.file_size_bytes),
      createdAt: asString(row.created_at),
    })),
    recordHistory,
    attendanceEvents: attendanceRows.map(row => ({
      id: asString(row.id),
      eventType: row.event_type === 'clock_out' ? 'clock_out' : 'clock_in',
      recordedAt: asString(row.recorded_at),
      latitude: typeof row.latitude === 'number' ? row.latitude : null,
      longitude: typeof row.longitude === 'number' ? row.longitude : null,
      accuracyM: typeof row.accuracy_m === 'number' ? row.accuracy_m : null,
      syncStatus: row.sync_status === 'synced' || row.sync_status === 'failed' ? row.sync_status : 'pending',
    })),
    gpsTracks: trackRows.map(row => ({
      id: asString(row.id), name: asString(row.name), startedAt: asString(row.started_at),
      endedAt: typeof row.ended_at === 'string' ? row.ended_at : null,
      status: row.status === 'paused' || row.status === 'completed' || row.status === 'deleted' ? row.status : 'recording',
      localPointsReleased: asNumber(row.local_points_released, 0) === 1,
      createdAt: asString(row.created_at), updatedAt: asString(row.updated_at),
      ...(typeof row.deleted_at === 'string' ? { deletedAt: row.deleted_at } : {}),
    })),
    gpsTrackPoints: trackPointRows.map(row => ({
      id: asString(row.id), trackId: asString(row.track_id), sequenceNo: asNumber(row.sequence_no),
      recordedAt: asString(row.recorded_at), latitude: asNumber(row.latitude), longitude: asNumber(row.longitude),
      altitudeM: typeof row.altitude_m === 'number' ? row.altitude_m : null,
      accuracyM: typeof row.accuracy_m === 'number' ? row.accuracy_m : null,
      speedMps: typeof row.speed_mps === 'number' ? row.speed_mps : null,
      headingDegrees: typeof row.heading_degrees === 'number' ? row.heading_degrees : null,
    })),
    speciesCatalog: speciesRows.map(row => ({
      id: asString(row.id),
      commonName: asString(row.common_name),
      scientificName: asString(row.scientific_name),
      kingdom: asString(row.kingdom),
      phylum: asString(row.phylum),
      className: asString(row.class_name),
      orderName: asString(row.order_name),
      family: asString(row.family),
      genus: asString(row.genus),
      speciesName: asString(row.species_name),
      isActive: asNumber(row.is_active, 1) === 1,
      updatedAt: asString(row.updated_at),
    })),
    habitats: habitatRows.map(row => asString(row.label)),
    behaviors: behaviorRows.map(row => asString(row.label)),
  })
}

/**
 * Writes the current UI snapshot into normalized tables in one transaction.
 * app_state remains a recovery snapshot until all future UI features use
 * table-level repositories and the migration path is proven on real devices.
 */
async function writeNativeRelationalData(
  data: AppData,
  preserveGpsTables = false,
  preserveGpsPoints = preserveGpsTables,
  syncChanges?: { before: AppData; after: AppData },
): Promise<void> {
  const normalized = normalizeAppData(data)
  const now = new Date().toISOString()
  await nativeExecute('BEGIN IMMEDIATE TRANSACTION')
  try {
    await nativeRun('DELETE FROM attendance_events WHERE user_id = \'local-user\'')
    if (!preserveGpsPoints) await nativeRun('DELETE FROM gps_track_points')
    if (!preserveGpsTables && !preserveGpsPoints) await nativeRun('DELETE FROM gps_tracks')
    await nativeRun('DELETE FROM observation_history')
    await nativeRun('DELETE FROM observations')
    await nativeRun('DELETE FROM zones')
    await nativeRun('DELETE FROM project_members')
    await nativeRun('DELETE FROM projects')
    await nativeRun("DELETE FROM users WHERE account_name LIKE 'local-member-%'")
    await nativeRun('DELETE FROM habitat_options')
    await nativeRun('DELETE FROM behavior_options')
    await nativeRun('DELETE FROM species_catalog')

    await nativeRun(
      `INSERT OR IGNORE INTO users
       (id, account_name, nickname, role, approval_status, created_at, updated_at)
       VALUES (?, ?, ?, 'member', 'approved', ?, ?)`,
      ['local-user', 'local-user', '目前使用者', now, now],
    )

    const authenticatedUsers = new Map<string, string>()
    for (const project of normalized.projects) {
      if (project.creatorUserId && project.creatorUserId !== 'local-user') authenticatedUsers.set(project.creatorUserId, project.memberAccounts?.find(member => member.userId === project.creatorUserId)?.nickname ?? '使用者')
      for (const member of project.memberAccounts ?? []) if (member.userId && member.userId !== 'local-user') authenticatedUsers.set(member.userId, member.nickname || '使用者')
    }
    for (const record of normalized.records) if (record.authorUserId && record.authorUserId !== 'local-user') authenticatedUsers.set(record.authorUserId, '使用者')
    for (const [userId, nickname] of authenticatedUsers) {
      await nativeRun(
        `INSERT OR IGNORE INTO users
         (id, account_name, nickname, role, approval_status, created_at, updated_at)
         VALUES (?, ?, ?, 'member', 'approved', ?, ?)`,
        [userId, `auth-${userId}`, nickname, now, now],
      )
    }

    for (const project of normalized.projects) {
      await nativeRun(
        `INSERT INTO projects
         (id, name, start_date, end_date, description, status, creator_user_id, created_at, updated_at, archived_at, access_revoked, local_data_released)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          project.id,
          project.name,
          project.startDate,
          project.endDate,
          project.description ?? '',
          project.status === '已完成' ? '已完成' : '進行中',
          project.creatorUserId ?? 'local-user',
          project.createdAt || now,
          project.createdAt || now,
          project.archivedAt ?? null,
          project.accessRevoked ? 1 : 0,
          project.localDataReleased ? 1 : 0,
        ],
      )

      const identities = project.memberAccounts?.length
        ? project.memberAccounts
        : [{ userId: project.creatorUserId ?? 'local-user', nickname: project.members?.[0] ?? '目前使用者', role: 'owner' as const }]
      for (const [memberIndex, member] of identities.entries()) {
        const userId = member.userId || project.creatorUserId || 'local-user'
        await nativeRun(
          `INSERT OR IGNORE INTO users
           (id, account_name, nickname, role, approval_status, created_at, updated_at)
           VALUES (?, ?, ?, 'member', 'approved', ?, ?)`,
          [userId, userId === 'local-user' ? 'local-user' : `auth-${userId}`, member.nickname || '使用者', now, now],
        )
        await nativeRun(
          `INSERT INTO project_members
           (project_id, user_id, membership_role, joined_at, sort_order, removed_at)
           VALUES (?, ?, ?, ?, ?, NULL)`,
          [project.id, userId, member.role === 'owner' ? 'creator' : member.role, project.createdAt || now, memberIndex],
        )
      }

      for (const zone of project.zones ?? []) {
        await nativeRun(
          `INSERT INTO zones (id, project_id, name, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [zone.id, project.id, zone.name, zone.sortOrder ?? 0, project.createdAt || now, project.createdAt || now],
        )
      }

    }

    if (!preserveGpsTables) {
      for (const track of normalized.gpsTracks) {
        await nativeRun(
          `INSERT INTO gps_tracks
           (id, creator_user_id, creator_nickname_snapshot, name, started_at, ended_at, status, local_file_uri, remote_object_key, local_points_released, created_at, updated_at, deleted_at)
           VALUES (?, 'local-user', '目前使用者', ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name, started_at = excluded.started_at, ended_at = excluded.ended_at,
             status = excluded.status, local_points_released = excluded.local_points_released,
             updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
          [track.id, track.name, track.startedAt, track.endedAt, track.status, track.localPointsReleased ? 1 : 0, track.createdAt || now, track.updatedAt || now, track.deletedAt ?? null],
        )
      }
      if (!preserveGpsPoints) {
        for (const point of normalized.gpsTrackPoints) {
          await nativeRun(
            `INSERT INTO gps_track_points
             (id, track_id, sequence_no, recorded_at, latitude, longitude, altitude_m, accuracy_m, speed_mps, heading_degrees, raw_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
            [point.id, point.trackId, point.sequenceNo, point.recordedAt, point.latitude, point.longitude, point.altitudeM, point.accuracyM, point.speedMps, point.headingDegrees],
          )
        }
      }
    }

    for (const event of normalized.attendanceEvents) {
      await nativeRun(
        `INSERT INTO attendance_events
         (id, user_id, event_type, recorded_at, latitude, longitude, accuracy_m, created_at, sync_status)
         VALUES (?, 'local-user', ?, ?, ?, ?, ?, ?, ?)`,
        [event.id, event.eventType, event.recordedAt, event.latitude, event.longitude, event.accuracyM, event.recordedAt, event.syncStatus],
      )
    }

    for (const species of normalized.speciesCatalog) {
      await nativeRun(
        "INSERT INTO species_catalog (id, common_name, scientific_name, kingdom, phylum, class_name, order_name, family, genus, species_name, is_active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [species.id, species.commonName, species.scientificName, species.kingdom, species.phylum, species.className, species.orderName, species.family, species.genus, species.speciesName, species.isActive ? 1 : 0, species.updatedAt || now],
      )
    }

    for (const record of normalized.records) {
      const observedAt = `${record.surveyDate}T${record.surveyTime || '00:00'}:00`
      const matchedSpecies = normalized.speciesCatalog.find(item => item.commonName === record.species || (item.scientificName && item.scientificName === record.species))
      await nativeRun(
        `INSERT INTO observations
         (id, project_id, zone_id, creator_user_id, creator_nickname_snapshot,
          species_id, species_name_snapshot, scientific_name_snapshot,
          count_value, count_is_unknown, observed_at, latitude, longitude,
          gps_accuracy_m, altitude_m, direction, habitat_value, behavior_value,
          notes, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id,
          record.projectId,
          record.zoneId,
          record.authorUserId ?? 'local-user',
          record.authorNicknameSnapshot ?? (record.authorUserId ? '使用者' : '目前使用者'),
          matchedSpecies?.id ?? null,
          record.species,
          matchedSpecies?.scientificName ?? '',
          record.count,
          observedAt,
          record.latitude ?? null,
          record.longitude ?? null,
          record.gpsAccuracyM ?? null,
          record.altitudeM ?? null,
          record.direction ?? '',
          record.habitat,
          record.behavior,
          record.notes,
          record.createdAt || now,
          record.updatedAt || now,
          record.deletedAt ?? null,
        ],
      )
    }

    const recordIds = new Set(normalized.records.map(record => record.id))
    for (const photo of normalized.photos) {
      if (!normalized.records.some(record => record.id === photo.observationId)) continue
      await nativeRun(
        `INSERT INTO observation_photos
         (id, observation_id, local_uri, remote_object_key, mime_type, file_size_bytes, created_at, sync_status)
         VALUES (?, ?, ?, NULL, ?, ?, ?, 'pending')`,
        [photo.id, photo.observationId, photo.localUri, photo.mimeType, photo.fileSizeBytes, photo.createdAt || now],
      )
    }

    for (const history of normalized.recordHistory) {
      if (!recordIds.has(history.recordId)) continue
      await nativeRun(
        `INSERT INTO observation_history
         (id, observation_id, editor_user_id, changed_at, changed_fields_json, before_json, after_json)
         VALUES (?, ?, 'local-user', ?, '[]', ?, ?)`,
        [
          history.id,
          history.recordId,
          history.changedAt || now,
          JSON.stringify(history.before),
          JSON.stringify(history.after),
        ],
      )
    }

    for (const [index, label] of normalized.habitats.entries()) {
      await nativeRun(
        `INSERT INTO habitat_options (id, label, is_active, sort_order, updated_at)
         VALUES (?, ?, 1, ?, ?)`,
        [`local-habitat-${index + 1}`, label, index, now],
      )
    }
    for (const [index, label] of normalized.behaviors.entries()) {
      await nativeRun(
        `INSERT INTO behavior_options (id, label, is_active, sort_order, updated_at)
         VALUES (?, ?, 1, ?, ?)`,
        [`local-behavior-${index + 1}`, label, index, now],
      )
    }

    await nativeRun(
      `INSERT INTO app_state (id, payload_json, updated_at)
       VALUES ('workspace', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [JSON.stringify({ ...normalized, gpsTrackPoints: [] }), now],
    )
    await nativeRun(
      `INSERT INTO app_meta (key, value, updated_at)
       VALUES ('normalized_data_ready', '1', ?)
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`,
      [now],
    )
    // Keep the app rows and their upload intents in the same SQLite transaction.
    // A queue-write failure must roll back the data write as well.
    if (syncChanges) await persistSyncChanges(syncChanges.before, syncChanges.after, true)
    await nativeExecute('COMMIT')
  } catch (error) {
    try {
      await nativeExecute('ROLLBACK')
    } catch {
      // Preserve the original database error.
    }
    throw error
  }
}

/**
 * Fast path for GPS-only updates. The UI still owns one AppData snapshot, but
 * a newly received GPS point must not cause every unrelated table to be rebuilt.
 * This path is deliberately append-only; edits, removals, restores, or changes
 * outside GPS continue through the full transactional writer below.
 */
function canAppendGpsOnly(snapshot: AppData, sourceReferences: NonGpsReferences): boolean {
  const previous = lastPersistedNativeSnapshot
  const previousReferences = lastPersistedNonGpsReferences
  if (!previous || !previousReferences || !sameNonGpsReferences(sourceReferences, previousReferences)) return false

  // The source array can grow in place between commits. Keep the committed
  // length and boundary objects separately so append detection stays constant-time.
  const previousPointCount = lastPersistedGpsPointCount
  if (snapshot.gpsTrackPoints !== lastPersistedGpsPointsSource) return false
  if (snapshot.gpsTrackPoints.length < previousPointCount) return false
  if (previousPointCount > 0 && (
    snapshot.gpsTrackPoints[0] !== lastPersistedFirstGpsPoint ||
    snapshot.gpsTrackPoints[previousPointCount - 1] !== lastPersistedLastGpsPoint
  )) return false

  const currentTrackIds = new Set(snapshot.gpsTracks.map(track => track.id))
  if (previous.gpsTracks.some(track => !currentTrackIds.has(track.id))) return false
  return true
}

async function appendNativeGpsChanges(snapshot: AppData, persistQueue = true): Promise<void> {
  const previous = lastPersistedNativeSnapshot
  if (!previous) throw new Error('GPS append baseline is unavailable')

  const previousTracks = new Map(previous.gpsTracks.map(track => [track.id, track]))
  const newPoints = snapshot.gpsTrackPoints.slice(lastPersistedGpsPointCount)
  const changedTracks = snapshot.gpsTracks.filter(track =>
    JSON.stringify(track) !== JSON.stringify(previousTracks.get(track.id)),
  )
  const now = new Date().toISOString()

  await nativeExecute('BEGIN IMMEDIATE TRANSACTION')
  try {
    for (const track of changedTracks) {
      await nativeRun(
        `INSERT INTO gps_tracks
         (id, creator_user_id, creator_nickname_snapshot, name, started_at, ended_at, status, local_file_uri, remote_object_key, created_at, updated_at, deleted_at)
         VALUES (?, 'local-user', '目前使用者', ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           started_at = excluded.started_at,
           ended_at = excluded.ended_at,
           status = excluded.status,
           updated_at = excluded.updated_at,
           deleted_at = excluded.deleted_at`,
        [track.id, track.name, track.startedAt, track.endedAt, track.status, track.createdAt || now, track.updatedAt || now, track.deletedAt ?? null],
      )
    }

    for (const point of newPoints) {
      await nativeRun(
        `INSERT OR IGNORE INTO gps_track_points
         (id, track_id, sequence_no, recorded_at, latitude, longitude, altitude_m, accuracy_m, speed_mps, heading_degrees, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
        [point.id, point.trackId, point.sequenceNo, point.recordedAt, point.latitude, point.longitude, point.altitudeM, point.accuracyM, point.speedMps, point.headingDegrees],
      )
    }
    // GPS track metadata is syncable; enqueue its change before committing points/track rows.
    if (persistQueue) await persistSyncChanges(previous, snapshot, true)
    await nativeExecute('COMMIT')
  } catch (error) {
    try {
      await nativeExecute('ROLLBACK')
    } catch {
      // Preserve the original database error.
    }
    throw error
  }
}

export async function loadAppData(options: { includeGpsTrackPoints?: boolean } = {}): Promise<AppData> {
  const includeGpsTrackPoints = options.includeGpsTrackPoints !== false
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const metaTableRows = await nativeQuery(
      "SELECT COUNT(*) AS table_count FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'",
    )
    if (metaTableRows[0]?.table_count !== 1) {
      throw new Error('Local database metadata is unavailable; saved data was not replaced')
    }
    const markerRows = await nativeQuery(
      "SELECT COUNT(*) AS marker_count FROM app_meta WHERE key = 'normalized_data_ready'",
    )
    const markerCount = markerRows[0]?.marker_count
    if (typeof markerCount !== 'number' || markerCount > 1) {
      throw new Error('Local database migration status could not be verified; saved data was not replaced')
    }
    if (markerCount === 1) {
      const metaRows = await nativeQuery(
        "SELECT value FROM app_meta WHERE key = 'normalized_data_ready'",
      )
      if (metaRows[0]?.value !== '1') {
        throw new Error('Local database migration status is invalid; saved data was not replaced')
      }
      const saved = await readNativeRelationalData(includeGpsTrackPoints)
      lastPersistedNativeSnapshot = { ...structuredClone(saved), gpsTrackPoints: saved.gpsTrackPoints }
      setPersistedGpsPointBaseline(saved)
      lastPersistedNonGpsReferences = getNonGpsReferences(saved)
      activeAdapter = 'sqlite'
      return saved
    }

    // One-time migration from the prototype snapshot. Keep the snapshot as a
    // recovery copy; do not clear the original WebView localStorage key.
    const saved = await readNativeSnapshot()
    const initial = saved ?? readLegacyLocalStorage() ?? createEmptyAppData()
    await writeNativeRelationalData(initial)
    lastPersistedNativeSnapshot = { ...structuredClone(initial), gpsTracks: initial.gpsTracks, gpsTrackPoints: initial.gpsTrackPoints }
    setPersistedGpsPointBaseline(initial)
    lastPersistedNonGpsReferences = getNonGpsReferences(initial)
    activeAdapter = 'sqlite'
    return includeGpsTrackPoints ? initial : { ...initial, gpsTrackPoints: [] }
  }

  // Use localStorage only on browsers where IndexedDB is genuinely unavailable.
  // If an existing IndexedDB database fails to open or read, surface the error
  // instead of silently showing a stale localStorage copy that could be mistaken
  // for the current workspace.
  if (typeof indexedDB === 'undefined') {
    activeAdapter = 'localstorage'
    return readLegacyLocalStorage() ?? createEmptyAppData()
  }

  const saved = await readFromIndexedDB(includeGpsTrackPoints)
  if (saved) {
    lastPersistedNativeSnapshot = { ...structuredClone(saved), gpsTracks: saved.gpsTracks, gpsTrackPoints: saved.gpsTrackPoints }
    setPersistedGpsPointBaseline(saved)
    lastPersistedNonGpsReferences = getNonGpsReferences(saved)
    activeAdapter = 'indexeddb'
    return saved
  }

  // One-time browser migration. The original localStorage key is retained.
  const legacy = readLegacyLocalStorage()
  const initial = legacy ?? createEmptyAppData()
  await writeToIndexedDB(initial)
  lastPersistedNativeSnapshot = { ...structuredClone(initial), gpsTracks: initial.gpsTracks, gpsTrackPoints: initial.gpsTrackPoints }
  setPersistedGpsPointBaseline(initial)
  lastPersistedNonGpsReferences = getNonGpsReferences(initial)
  activeAdapter = 'indexeddb'
  return includeGpsTrackPoints ? initial : { ...initial, gpsTrackPoints: [] }
}


export type SyncEntityType = 'project' | 'zone' | 'observation' | 'observation_history' | 'photo' | 'attendance_event' | 'gps_track'
export type SyncQueueItem = {
  id: string
  entityType: SyncEntityType
  entityId: string
  operation: 'create' | 'update' | 'delete'
  payload: unknown
  basePayload?: unknown
  idempotencyKey: string
  status: 'pending' | 'uploading' | 'synced' | 'failed' | 'conflict' | 'revoked'
  attemptCount: number
  lastError?: string
  lastAttemptAt?: string
  nextAttemptAt?: string
  createdAt: string
  updatedAt: string
}
export type SyncConflictItem = {
  id: string
  entityType: SyncEntityType
  entityId: string
  fieldName: string
  localValue: unknown
  remoteValue: unknown
  localUpdatedAt?: string
  remoteUpdatedAt?: string
  status: 'unresolved' | 'resolved_local' | 'resolved_remote' | 'resolved_merged'
  createdAt: string
}
type SyncStoreItem = ({ kind: 'queue' } & SyncQueueItem) | ({ kind: 'conflict' } & SyncConflictItem)

function syncEntityMap(data: AppData, excludedProjectIds: ReadonlySet<string> = new Set()): Map<string, { type: SyncEntityType; id: string; value: unknown; updatedAt: string; deleted: boolean }> {
  const entities = new Map<string, { type: SyncEntityType; id: string; value: unknown; updatedAt: string; deleted: boolean }>()
  const put = (type: SyncEntityType, id: string, value: unknown, updatedAt: string, deleted = false) => entities.set(type + ':' + id, { type, id, value, updatedAt, deleted })
  for (const project of data.projects) {
    if (project.accessRevoked || excludedProjectIds.has(project.id)) continue
    const { accessRevoked: _accessRevoked, localDataReleased: _localDataReleased, ...syncableProject } = project
    put('project', project.id, syncableProject, project.createdAt)
    for (const zone of project.zones) put('zone', zone.id, { ...zone, projectId: project.id }, project.createdAt)
  }
  for (const record of data.records) if (!excludedProjectIds.has(record.projectId)) put('observation', record.id, record, record.updatedAt, !!record.deletedAt)
  const excludedRecordIds = new Set(data.records.filter(record => excludedProjectIds.has(record.projectId)).map(record => record.id))
  for (const history of data.recordHistory) if (!excludedRecordIds.has(history.recordId)) put('observation_history', history.id, history, history.changedAt)
  for (const photo of data.photos) if (!excludedRecordIds.has(photo.observationId)) put('photo', photo.id, photo, photo.createdAt)
  for (const event of data.attendanceEvents) put('attendance_event', event.id, event, event.recordedAt)
  for (const track of data.gpsTracks) put('gps_track', track.id, track, track.updatedAt, track.status === 'deleted' || !!track.deletedAt)
  return entities
}

function collectSyncChanges(before: AppData, after: AppData): Omit<SyncQueueItem, 'id' | 'idempotencyKey' | 'status' | 'attemptCount' | 'createdAt' | 'updatedAt'>[] {
  const revokedProjectIds = new Set([...before.projects, ...after.projects].filter(project => project.accessRevoked).map(project => project.id))
  const previous = syncEntityMap(before, revokedProjectIds)
  const current = syncEntityMap(after, revokedProjectIds)
  const previousProjectIds = before.projects.map(project => project.id)
  const currentProjectIds = after.projects.map(project => project.id)
  const changes: Omit<SyncQueueItem, 'id' | 'idempotencyKey' | 'status' | 'attemptCount' | 'createdAt' | 'updatedAt'>[] = []
  for (const [key, entity] of current) {
    const old = previous.get(key)
    const sameValue = old && (entity.type === 'observation'
      ? observationSnapshotsEqual(old.value, entity.value)
      : JSON.stringify(old.value) === JSON.stringify(entity.value))
    if (old && sameValue && old.deleted === entity.deleted) continue
    changes.push({
      entityType: entity.type, entityId: entity.id,
      operation: entity.deleted ? (entity.type === 'observation' && !old ? 'create' : 'delete') : old ? 'update' : 'create',
      payload: entity.value,
      basePayload: old?.value,
      lastError: undefined, lastAttemptAt: undefined, nextAttemptAt: undefined,
    })
  }
  for (const [key, entity] of previous) {
    if (current.has(key)) continue
    if (entity.type === 'zone') {
      const projectId = String((entity.value as { projectId?: unknown }).projectId ?? '')
      if (projectId && shouldSkipZoneDeleteWhenProjectDeleted(previousProjectIds, currentProjectIds, projectId)) continue
    }
    changes.push({
      entityType: entity.type, entityId: entity.id, operation: 'delete',
      payload: entity.value, basePayload: entity.value, lastError: undefined, lastAttemptAt: undefined, nextAttemptAt: undefined,
    })
  }
  return changes
}

function buildSyncStoreEntries(
  existing: SyncStoreItem[],
  changes: ReturnType<typeof collectSyncChanges>,
  now: string,
): SyncStoreItem[] {
  const cascadedZoneIds = new Set(getCascadeDeletedZoneIds(changes))
  const output: SyncStoreItem[] = existing
    .filter(item => !(item.entityType === 'zone' && cascadedZoneIds.has(item.entityId) &&
      (item.kind === 'conflict' || item.status !== 'synced')))
    .filter(item => item.kind !== 'queue' || !['pending', 'failed', 'conflict'].includes(item.status) ||
      !changes.some(change => change.entityType === item.entityType && change.entityId === item.entityId))
    .map(item => {
      if (item.kind !== 'conflict' || item.status !== 'unresolved') return item
      const change = changes.find(value => value.entityType === item.entityType && value.entityId === item.entityId)
      if (!change) return item
      const latestPayload = change.payload && typeof change.payload === 'object' ? change.payload as Record<string, unknown> : {}
      return { ...item, localValue: latestPayload[item.fieldName] ?? null }
    })
  for (const change of changes) {
    const priorConflict = existing.find(item => item.kind === 'queue' && item.entityType === change.entityType && item.entityId === change.entityId && item.status === 'conflict')
    // A soft-deleted entity remains in the local snapshot after upload. Do not
    // recreate its delete operation when an unrelated later save is diffed.
    if (hasTerminalRevokedOperation(existing, change) || hasAlreadySyncedDelete(existing, change)) continue
    if (priorConflict?.kind === 'queue') {
      output.push(refreshConflictedQueueItem(priorConflict, change, now))
      continue
    }
    const prior = existing.find(item => item.kind === 'queue' && item.entityType === change.entityType && item.entityId === change.entityId && (item.status === 'pending' || item.status === 'failed'))
    if (prior?.kind === 'queue' && prior.operation === 'create' && change.operation === 'delete') {
      if (change.entityType === 'observation') {
        // A locally created observation deleted before first sync must still
        // reach the cloud as a tombstone so its device sequence remains auditable.
        output.push({
          kind: 'queue', ...change, operation: 'create', basePayload: undefined,
          id: createId(), idempotencyKey: ['observation', change.entityId, 'create', now].join(':'),
          status: 'pending', attemptCount: 0, createdAt: now, updatedAt: now,
        })
      }
      continue
    }
    const operation = prior?.kind === 'queue' && prior.operation === 'create' && change.operation === 'update' ? 'create' : change.operation
    output.push({ kind: 'queue', ...change, basePayload: prior?.kind === 'queue' ? prior.basePayload : change.basePayload, operation, id: createId(), idempotencyKey: [change.entityType, change.entityId, operation, now].join(':'), status: 'pending', attemptCount: 0, createdAt: now, updatedAt: now })
  }
  return output
}

async function persistSyncChanges(before: AppData | null, after: AppData, transactionAlreadyOpen = false): Promise<void> {
  if (!before || !activeAdapter) return
  const changes = collectSyncChanges(before, after)
  if (!changes.length) return
  const now = new Date().toISOString()
  if (activeAdapter === 'sqlite') {
    if (!transactionAlreadyOpen) await nativeExecute('BEGIN IMMEDIATE TRANSACTION')
    try {
      const cascadedZoneIds = getCascadeDeletedZoneIds(changes)
      for (const zoneId of cascadedZoneIds) {
        await nativeRun("DELETE FROM sync_queue WHERE entity_type = 'zone' AND entity_id = ? AND status IN ('pending', 'uploading', 'failed', 'conflict')", [zoneId])
        await nativeRun("DELETE FROM sync_conflicts WHERE entity_type = 'zone' AND entity_id = ?", [zoneId])
      }
      const priorRows = await nativeQuery("SELECT id, entity_type, entity_id, operation, base_payload_json, status FROM sync_queue WHERE status IN ('pending', 'failed', 'conflict')")
      const terminalRows = await nativeQuery("SELECT entity_type, entity_id, operation, status FROM sync_queue WHERE status = 'revoked' OR (status = 'synced' AND operation = 'delete')")
      for (const change of changes) {
        const matchingPrior = priorRows.filter(row => row.entity_type === change.entityType && row.entity_id === change.entityId)
        const prior = matchingPrior.find(row => row.status === 'conflict') ?? matchingPrior[0]
        if (prior?.status === 'conflict') {
          // Keep edits behind the existing unresolved conflict instead of
          // creating a second pending item that could bypass conflict review.
          await nativeRun("DELETE FROM sync_queue WHERE entity_type = ? AND entity_id = ? AND status IN ('pending', 'failed')", [change.entityType, change.entityId])
          const refreshed = refreshConflictedQueueItem({ operation: String(prior.operation), payload: null, updatedAt: '' }, change, now)
          await nativeRun('UPDATE sync_queue SET operation = ?, payload_json = ?, updated_at = ? WHERE id = ?',
            [refreshed.operation, JSON.stringify(refreshed.payload), refreshed.updatedAt, String(prior.id)])
          const unresolved = await nativeQuery(
            "SELECT id, field_name FROM sync_conflicts WHERE entity_type = ? AND entity_id = ? AND status = 'unresolved'",
            [change.entityType, change.entityId],
          )
          const latestPayload = change.payload && typeof change.payload === 'object' ? change.payload as Record<string, unknown> : {}
          for (const conflict of unresolved) {
            await nativeRun('UPDATE sync_conflicts SET local_value_json = ? WHERE id = ?',
              [JSON.stringify(latestPayload[String(conflict.field_name)] ?? null), String(conflict.id)])
          }
          continue
        }
        await nativeRun("DELETE FROM sync_queue WHERE entity_type = ? AND entity_id = ? AND status IN ('pending', 'failed')", [change.entityType, change.entityId])
        // A not-yet-uploaded create followed by delete cancels out locally.
        if (prior?.operation === 'create' && change.operation === 'delete') continue
        // A previously accepted delete is terminal for this entity. Ignore a
        // repeated diff instead of sending the same deletion again.
        if (hasTerminalRevokedOperation(terminalRows.map(row => ({ entityType: String(row.entity_type), entityId: String(row.entity_id), operation: String(row.operation), status: String(row.status) })), change) || hasAlreadySyncedDelete(terminalRows.map(row => ({ entityType: String(row.entity_type), entityId: String(row.entity_id), operation: String(row.operation), status: String(row.status) })), change)) continue
        const operation = prior?.operation === 'create' && change.operation === 'update' ? 'create' : change.operation
        const id = createId()
        const key = [change.entityType, change.entityId, operation, now].join(':')
        await nativeRun(`INSERT INTO sync_queue
          (id, entity_type, entity_id, operation, payload_json, base_payload_json, idempotency_key, status, attempt_count, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
          [id, change.entityType, change.entityId, operation, JSON.stringify(change.payload), (typeof prior?.base_payload_json === 'string' ? prior.base_payload_json : change.basePayload === undefined ? null : JSON.stringify(change.basePayload)), key, now, now])
      }
      if (!transactionAlreadyOpen) await nativeExecute('COMMIT')
    } catch (error) {
      if (!transactionAlreadyOpen) { try { await nativeExecute('ROLLBACK') } catch {} }
      throw error
    }
    return
  }

  if (activeAdapter === 'indexeddb') {
    const db = await openBrowserDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(SYNC_STORE, 'readwrite')
        const store = tx.objectStore(SYNC_STORE)
        const request = store.getAll()
        request.onsuccess = () => {
          const old = request.result as SyncStoreItem[]
          const entries = buildSyncStoreEntries(old, changes, now)
          store.clear()
          for (const entry of entries) store.put(entry)
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('同步佇列保存失敗'))
        tx.onabort = () => reject(tx.error ?? new Error('同步佇列交易已取消'))
      })
    } finally { db.close() }
    return
  }
  const queue = readLocalStorageSyncItems()
  localStorage.setItem(scopedStorageKey(SYNC_QUEUE_KEY), JSON.stringify(buildSyncStoreEntries(queue, changes, now)))
}

function readLocalStorageSyncItems(): SyncStoreItem[] {
  try { const raw = localStorage.getItem(scopedStorageKey(SYNC_QUEUE_KEY)); return raw ? JSON.parse(raw) as SyncStoreItem[] : [] } catch { return [] }
}

export async function listSyncQueue(): Promise<SyncQueueItem[]> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  let items: SyncStoreItem[]
  if (activeAdapter === 'sqlite') {
    const rows = await nativeQuery('SELECT * FROM sync_queue ORDER BY created_at DESC')
    return rows.map(row => ({
      id: asString(row.id), entityType: asString(row.entity_type) as SyncEntityType,
      entityId: asString(row.entity_id), operation: asString(row.operation) as SyncQueueItem['operation'],
      payload: JSON.parse(asString(row.payload_json, 'null')), basePayload: row.base_payload_json ? JSON.parse(asString(row.base_payload_json)) : undefined, idempotencyKey: asString(row.idempotency_key),
      status: asString(row.status) as SyncQueueItem['status'], attemptCount: asNumber(row.attempt_count),
      lastError: asString(row.last_error) || undefined, lastAttemptAt: asString(row.last_attempt_at) || undefined,
      nextAttemptAt: asString(row.next_attempt_at) || undefined, createdAt: asString(row.created_at), updatedAt: asString(row.updated_at),
    }))
  }
  if (activeAdapter === 'indexeddb') {
    const db = await openBrowserDatabase()
    try { items = await new Promise<SyncStoreItem[]>((resolve, reject) => {
      const tx = db.transaction(SYNC_STORE, 'readonly'), request = tx.objectStore(SYNC_STORE).getAll()
      request.onsuccess = () => resolve(request.result as SyncStoreItem[])
      request.onerror = () => reject(request.error ?? new Error('讀取同步佇列失敗'))
    }) } finally { db.close() }
  } else items = readLocalStorageSyncItems()
  return items.filter((item): item is SyncStoreItem & { kind: 'queue' } => item.kind === 'queue')
    .map(({ kind: _kind, ...item }) => item).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function listSyncConflicts(): Promise<SyncConflictItem[]> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  if (activeAdapter === 'sqlite') {
    const rows = await nativeQuery('SELECT * FROM sync_conflicts ORDER BY created_at DESC')
    return rows.map(row => ({
      id: asString(row.id), entityType: asString(row.entity_type) as SyncEntityType, entityId: asString(row.entity_id),
      fieldName: asString(row.field_name), localValue: row.local_value_json ? JSON.parse(asString(row.local_value_json)) : null,
      remoteValue: row.remote_value_json ? JSON.parse(asString(row.remote_value_json)) : null,
      localUpdatedAt: asString(row.local_updated_at) || undefined, remoteUpdatedAt: asString(row.remote_updated_at) || undefined,
      status: asString(row.status) as SyncConflictItem['status'], createdAt: asString(row.created_at),
    }))
  }
  let items: SyncStoreItem[]
  if (activeAdapter === 'indexeddb') {
    const db = await openBrowserDatabase()
    try { items = await new Promise<SyncStoreItem[]>((resolve, reject) => {
      const tx = db.transaction(SYNC_STORE, 'readonly'), request = tx.objectStore(SYNC_STORE).getAll()
      request.onsuccess = () => resolve(request.result as SyncStoreItem[])
      request.onerror = () => reject(request.error ?? new Error('讀取衝突資料失敗'))
    }) } finally { db.close() }
  } else items = readLocalStorageSyncItems()
  return items.filter((item): item is SyncStoreItem & { kind: 'conflict' } => item.kind === 'conflict')
    .map(({ kind: _kind, ...item }) => item).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Re-queue interrupted uploads after app restart; remote operations are idempotent. */
async function performRecoverInterruptedSyncQueue(): Promise<number> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const now = new Date().toISOString()
  if (activeAdapter === 'sqlite') {
    const rows = await nativeQuery("SELECT COUNT(*) AS count FROM sync_queue WHERE status = 'uploading'")
    await nativeRun("UPDATE sync_queue SET status = 'pending', last_error = '應用程式中斷，已排回同步佇列', next_attempt_at = NULL, updated_at = ? WHERE status = 'uploading'", [now])
    return asNumber(rows[0]?.count)
  }
  const items = await readAllBrowserSyncItems()
  let count = 0
  const next = items.map(item => {
    if (item.kind !== 'queue' || item.status !== 'uploading') return item
    count += 1
    return { ...item, status: 'pending' as const, lastError: '應用程式中斷，已排回同步佇列', nextAttemptAt: undefined, updatedAt: now }
  })
  if (count) await writeAllBrowserSyncItems(next)
  return count
}

export async function getDueSyncQueueItems(limit = 50): Promise<SyncQueueItem[]> {
  const now = new Date().toISOString()
  return (await listSyncQueue())
    .filter(item => (item.status === 'pending' || item.status === 'failed') && (!item.nextAttemptAt || item.nextAttemptAt <= now))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, Math.max(1, Math.min(200, limit)))
}

async function performMarkSyncQueueItemUploading(id: string): Promise<void> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const now = new Date().toISOString()
  if (activeAdapter === 'sqlite') {
    await nativeRun("UPDATE sync_queue SET status = 'uploading', last_attempt_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending', 'failed')", [now, now, id])
    return
  }
  const all = await readAllBrowserSyncItems()
  const updated = all.map(entry => entry.kind === 'queue' && entry.id === id && (entry.status === 'pending' || entry.status === 'failed')
    ? { ...entry, status: 'uploading' as const, lastAttemptAt: now, updatedAt: now }
    : entry)
  await writeAllBrowserSyncItems(updated)
}

async function performMarkSyncQueueItemFailed(id: string, errorMessage: string): Promise<void> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const now = new Date()
  const rows = await listSyncQueue()
  const item = rows.find(row => row.id === id)
  if (!item) throw new Error('找不到指定的同步項目')
  const attemptCount = item.attemptCount + 1
  const delayMs = Math.min(24 * 60 * 60 * 1000, 30_000 * (2 ** Math.min(attemptCount - 1, 10)))
  const nextAttemptAt = new Date(now.getTime() + delayMs).toISOString()
  const message = errorMessage.slice(0, 1000)
  if (activeAdapter === 'sqlite') {
    await nativeRun("UPDATE sync_queue SET status = 'failed', attempt_count = ?, last_error = ?, last_attempt_at = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
      [attemptCount, message, now.toISOString(), nextAttemptAt, now.toISOString(), id])
    return
  }
  const all = await readAllBrowserSyncItems()
  const updated = all.map(entry => entry.kind === 'queue' && entry.id === id
    ? { ...entry, status: 'failed' as const, attemptCount, lastError: message, lastAttemptAt: now.toISOString(), nextAttemptAt, updatedAt: now.toISOString() }
    : entry)
  await writeAllBrowserSyncItems(updated)
}

async function performMarkSyncQueueItemConflicted(id: string, message: string): Promise<void> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const now = new Date().toISOString()
  if (activeAdapter === 'sqlite') {
    await nativeRun("UPDATE sync_queue SET status = 'conflict', last_error = ?, updated_at = ? WHERE id = ?", [message.slice(0, 1000), now, id])
    return
  }
  const all = await readAllBrowserSyncItems()
  const updated = all.map(entry => entry.kind === 'queue' && entry.id === id
    ? { ...entry, status: 'conflict' as const, lastError: message.slice(0, 1000), updatedAt: now }
    : entry)
  await writeAllBrowserSyncItems(updated)
}

async function performMarkSyncQueueItemRevoked(id: string, message: string): Promise<void> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const now = new Date().toISOString()
  const safeMessage = message.slice(0, 1000)
  if (activeAdapter === 'sqlite') {
    await nativeRun("UPDATE sync_queue SET status = 'revoked', last_error = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?", [safeMessage, now, id])
    return
  }
  const all = await readAllBrowserSyncItems()
  const updated = all.map(entry => entry.kind === 'queue' && entry.id === id
    ? { ...entry, status: 'revoked' as const, lastError: safeMessage, nextAttemptAt: undefined, updatedAt: now }
    : entry)
  await writeAllBrowserSyncItems(updated)
}

async function performMarkSyncQueueItemSynced(id: string): Promise<void> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const now = new Date().toISOString()
  if (activeAdapter === 'sqlite') {
    await nativeRun("UPDATE sync_queue SET status = 'synced', last_error = NULL, next_attempt_at = NULL, updated_at = ? WHERE id = ?", [now, id])
    return
  }
  const all = await readAllBrowserSyncItems()
  const updated = all.map(entry => entry.kind === 'queue' && entry.id === id
    ? { ...entry, status: 'synced' as const, lastError: undefined, nextAttemptAt: undefined, updatedAt: now }
    : entry)
  await writeAllBrowserSyncItems(updated)
}

async function performRetryFailedSyncQueue(): Promise<number> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const now = new Date().toISOString()
  if (activeAdapter === 'sqlite') {
    const rows = await nativeQuery("SELECT COUNT(*) AS count FROM sync_queue WHERE status = 'failed'")
    await nativeRun("UPDATE sync_queue SET status = 'pending', attempt_count = 0, last_error = NULL, next_attempt_at = NULL, updated_at = ? WHERE status = 'failed'", [now])
    return asNumber(rows[0]?.count)
  }
  let items: SyncStoreItem[]
  if (activeAdapter === 'indexeddb') {
    const db = await openBrowserDatabase()
    try { items = await new Promise<SyncStoreItem[]>((resolve, reject) => {
      const tx = db.transaction(SYNC_STORE, 'readonly'), req = tx.objectStore(SYNC_STORE).getAll()
      req.onsuccess = () => resolve(req.result as SyncStoreItem[])
      req.onerror = () => reject(req.error ?? new Error('讀取同步佇列失敗'))
    }) } finally { db.close() }
  } else items = readLocalStorageSyncItems()
  let count = 0
  const next = items.map(item => {
    if (item.kind !== 'queue' || item.status !== 'failed') return item
    count += 1; return { ...item, status: 'pending' as const, attemptCount: 0, lastError: undefined, nextAttemptAt: undefined, updatedAt: now }
  })
  if (activeAdapter === 'indexeddb') {
    const db = await openBrowserDatabase()
    try { await new Promise<void>((resolve, reject) => { const tx = db.transaction(SYNC_STORE, 'readwrite'); const store = tx.objectStore(SYNC_STORE); for (const item of next) store.put(item); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error ?? new Error('重設同步佇列失敗')) }) } finally { db.close() }
  } else localStorage.setItem(scopedStorageKey(SYNC_QUEUE_KEY), JSON.stringify(next))
  return count
}

async function performRecordSyncConflict(conflict: Omit<SyncConflictItem, 'id' | 'createdAt' | 'status'>): Promise<void> {
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const item: SyncConflictItem = { ...conflict, id: createId(), createdAt: new Date().toISOString(), status: 'unresolved' }
  if (activeAdapter === 'sqlite') {
    await nativeRun(`INSERT INTO sync_conflicts (id, entity_type, entity_id, field_name, local_value_json, remote_value_json, local_updated_at, remote_updated_at, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unresolved', ?)`,
      [item.id, item.entityType, item.entityId, item.fieldName, JSON.stringify(item.localValue ?? null), JSON.stringify(item.remoteValue ?? null), item.localUpdatedAt ?? null, item.remoteUpdatedAt ?? null, item.createdAt])
    return
  }
  const stored = { kind: 'conflict' as const, ...item }
  if (activeAdapter === 'indexeddb') {
    const db = await openBrowserDatabase()
    try { await new Promise<void>((resolve, reject) => { const tx = db.transaction(SYNC_STORE, 'readwrite'); tx.objectStore(SYNC_STORE).put(stored); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error ?? new Error('保存衝突資料失敗')) }) } finally { db.close() }
  } else localStorage.setItem(scopedStorageKey(SYNC_QUEUE_KEY), JSON.stringify([...readLocalStorageSyncItems(), stored]))
}

async function performResolveSyncConflict(id: string, resolution: 'local' | 'remote' | 'merged', mergedValue?: unknown): Promise<void> {
  if (resolution === 'merged' && arguments.length < 3) throw new Error('合併衝突時必須提供合併後的欄位值')
  if (!activeAdapter) throw new Error('本機資料庫尚未初始化')
  const conflict = (await listSyncConflicts()).find(item => item.id === id)
  if (!conflict) throw new Error('找不到指定的同步衝突')
  const queue = (await listSyncQueue()).find(item => item.entityType === conflict.entityType && item.entityId === conflict.entityId && (item.status === 'conflict' || item.status === 'pending'))
  const now = new Date().toISOString()
  const base = { ...(queue?.basePayload && typeof queue.basePayload === 'object' ? queue.basePayload as Record<string, unknown> : {}) }
  const payload = { ...(queue?.payload && typeof queue.payload === 'object' ? queue.payload as Record<string, unknown> : {}) }
  if (resolution === 'local') base[conflict.fieldName] = conflict.remoteValue
  if (resolution === 'remote') {
    base[conflict.fieldName] = conflict.remoteValue
    payload[conflict.fieldName] = conflict.remoteValue
  }
  if (resolution === 'merged') {
    base[conflict.fieldName] = conflict.remoteValue
    payload[conflict.fieldName] = mergedValue
  }
  const conflictStatus: SyncConflictItem['status'] = resolution === 'local' ? 'resolved_local' : resolution === 'remote' ? 'resolved_remote' : 'resolved_merged'
  if (activeAdapter === 'sqlite') {
    await nativeExecute('BEGIN IMMEDIATE TRANSACTION')
    try {
      await nativeRun('UPDATE sync_conflicts SET status = ?, resolved_at = ? WHERE id = ?', [conflictStatus, now, id])
      if (queue) {
        const remainingRows = await nativeQuery(
          "SELECT COUNT(*) AS count FROM sync_conflicts WHERE entity_type = ? AND entity_id = ? AND status = 'unresolved'",
          [conflict.entityType, conflict.entityId],
        )
        const nextStatus = nextQueueStatusAfterConflictResolution(asNumber(remainingRows[0]?.count))
        await nativeRun('UPDATE sync_queue SET status = ?, base_payload_json = ?, payload_json = ?, last_error = NULL, next_attempt_at = NULL, updated_at = ? WHERE id = ?',
          [nextStatus, JSON.stringify(base), JSON.stringify(payload), now, queue.id])
      }
      await nativeExecute('COMMIT')
    } catch (error) { try { await nativeExecute('ROLLBACK') } catch {} throw error }
    return
  }
  const items = await readAllBrowserSyncItems()
  const next = items.map(item => {
    if (item.kind === 'conflict' && item.id === id) return { ...item, status: conflictStatus }
    return item
  })
  const remainingUnresolved = next.filter(item =>
    item.kind === 'conflict' &&
    item.entityType === conflict.entityType &&
    item.entityId === conflict.entityId &&
    item.status === 'unresolved',
  ).length
  const nextQueueStatus = nextQueueStatusAfterConflictResolution(remainingUnresolved)
  const updated = next.map(item => {
    if (item.kind === 'queue' && queue && item.id === queue.id) return {
      ...item,
      status: nextQueueStatus,
      basePayload: base,
      payload,
      lastError: undefined,
      nextAttemptAt: undefined,
      updatedAt: now,
    }
    return item
  })
  await writeAllBrowserSyncItems(updated)
}

async function readAllBrowserSyncItems(): Promise<SyncStoreItem[]> {
  if (activeAdapter !== 'indexeddb') return readLocalStorageSyncItems()
  const db = await openBrowserDatabase()
  try { return await new Promise<SyncStoreItem[]>((resolve, reject) => { const tx = db.transaction(SYNC_STORE, 'readonly'), req = tx.objectStore(SYNC_STORE).getAll(); req.onsuccess = () => resolve(req.result as SyncStoreItem[]); req.onerror = () => reject(req.error ?? new Error('讀取同步資料失敗')) }) } finally { db.close() }
}
async function writeAllBrowserSyncItems(items: SyncStoreItem[]): Promise<void> {
  if (activeAdapter !== 'indexeddb') { localStorage.setItem(scopedStorageKey(SYNC_QUEUE_KEY), JSON.stringify(items)); return }
  const db = await openBrowserDatabase()
  try { await new Promise<void>((resolve, reject) => { const tx = db.transaction(SYNC_STORE, 'readwrite'), store = tx.objectStore(SYNC_STORE); store.clear(); for (const item of items) store.put(item); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error ?? new Error('更新同步資料失敗')) }) } finally { db.close() }
}

export function saveAppData(data: AppData, options: { preserveGpsPoints?: boolean; skipSyncQueue?: boolean } = {}): Promise<void> {
  if (accountWorkspaceSwitchPending) return Promise.reject(new Error('帳號資料空間正在切換，資料暫時無法寫入'))
  const sourceReferences = getNonGpsReferences(data)
  const performWrite = async () => {
    const baselineSnapshot = lastPersistedNativeSnapshot
    const allowGpsAppendFastPath = options.preserveGpsPoints === true
    const gpsOnlyUnchanged = allowGpsAppendFastPath && (activeAdapter === 'indexeddb' || activeAdapter === 'sqlite') &&
      !!baselineSnapshot &&
      canAppendGpsOnly(data, sourceReferences) &&
      data.gpsTrackPoints.length === lastPersistedGpsPointCount &&
      data.gpsTracks === baselineSnapshot.gpsTracks
    if (gpsOnlyUnchanged) return

    if (allowGpsAppendFastPath && activeAdapter === 'indexeddb' && canAppendGpsOnly(data, sourceReferences)) {
      const previous = lastPersistedNativeSnapshot
      if (!previous) throw new Error('GPS append baseline is unavailable')
      const committedPointCount = data.gpsTrackPoints.length
      const newPoints = data.gpsTrackPoints.slice(lastPersistedGpsPointCount)
      await appendBrowserGpsChanges(
        newPoints,
        data.gpsTracks,
        previous && !options.skipSyncQueue ? { before: previous, after: data } : undefined,
      )
      lastPersistedNativeSnapshot = {
        ...previous,
        // Preserve source identity so unrelated saves can keep GPS tables intact.
        gpsTracks: data.gpsTracks,
        gpsTrackPoints: data.gpsTrackPoints,
      }
      setPersistedGpsPointBaseline(data, committedPointCount)
      lastPersistedNonGpsReferences = sourceReferences
      return
    }

    if (allowGpsAppendFastPath && activeAdapter === 'sqlite' && canAppendGpsOnly(data, sourceReferences)) {
      // GPS callbacks append to one shared array. Capture the commit boundary
      // before awaiting SQLite so points received during the transaction remain pending.
      const committedPointCount = data.gpsTrackPoints.length
      await appendNativeGpsChanges(data, !options.skipSyncQueue)
      const previous = lastPersistedNativeSnapshot
      if (!previous) throw new Error('GPS append baseline is unavailable')
      lastPersistedNativeSnapshot = {
        ...previous,
        // Keep source identities for subsequent append and unrelated-save checks.
        gpsTracks: data.gpsTracks,
        gpsTrackPoints: data.gpsTrackPoints,
      }
      setPersistedGpsPointBaseline(data, committedPointCount)
      lastPersistedNonGpsReferences = sourceReferences
      return
    }

    // Full normalization and cloning remain for non-GPS edits, imports,
    // restores, and browser storage. Keep this work off the frequent GPS path.
    const preserveGpsPoints = options.preserveGpsPoints === true && activeAdapter !== 'localstorage'
    const snapshot = structuredClone(normalizeAppData(preserveGpsPoints ? { ...data, gpsTrackPoints: [] } : data))
    if (activeAdapter === 'sqlite') {
      const previous = lastPersistedNativeSnapshot
      const preserveGpsTables = !!previous && !preserveGpsPoints &&
        data.gpsTracks === previous.gpsTracks &&
        data.gpsTrackPoints === lastPersistedGpsPointsSource &&
        data.gpsTrackPoints.length === lastPersistedGpsPointCount
      await writeNativeRelationalData(
        snapshot,
        preserveGpsTables,
        preserveGpsPoints,
        previous && !options.skipSyncQueue ? { before: previous, after: data } : undefined,
      )
      lastPersistedNativeSnapshot = {
        ...snapshot,
        // Retain the source-array identity for constant-time append detection.
        gpsTracks: data.gpsTracks,
        gpsTrackPoints: preserveGpsPoints ? [] : data.gpsTrackPoints,
      }
      setPersistedGpsPointBaseline(preserveGpsPoints ? snapshot : data, snapshot.gpsTrackPoints.length)
      lastPersistedNonGpsReferences = sourceReferences
      return
    }
    if (activeAdapter === 'localstorage') {
      if (typeof localStorage === 'undefined') throw new Error('No supported local storage is available')
      localStorage.setItem(scopedStorageKey(LEGACY_STORAGE_KEY), JSON.stringify(snapshot))
      if (baselineSnapshot && !options.skipSyncQueue) await persistSyncChanges(baselineSnapshot, data)
      return
    }
    if (activeAdapter !== 'indexeddb') throw new Error('Local storage has not been initialized')
    // If IndexedDB fails after initialization, surface the error rather than
    // silently writing to a second store that may be stale on the next launch.
    const previous = lastPersistedNativeSnapshot
    const preserveExistingGpsPoints = preserveGpsPoints || (!!previous &&
      data.gpsTracks === previous.gpsTracks &&
      data.gpsTrackPoints === lastPersistedGpsPointsSource &&
      data.gpsTrackPoints.length === lastPersistedGpsPointCount)
    await writeToIndexedDB(
      snapshot,
      preserveExistingGpsPoints,
      previous && !options.skipSyncQueue ? { before: previous, after: data } : undefined,
    )
    lastPersistedNativeSnapshot = {
      ...snapshot,
      gpsTracks: data.gpsTracks,
      gpsTrackPoints: preserveExistingGpsPoints ? [] : data.gpsTrackPoints,
    }
    setPersistedGpsPointBaseline(preserveExistingGpsPoints ? snapshot : data, snapshot.gpsTrackPoints.length)
    lastPersistedNonGpsReferences = sourceReferences
  }
  // Retry transient storage/SQLite failures while keeping this write in the
  // serialized queue. Baselines advance only after a committed transaction,
  // so retries naturally pick up the same uncommitted GPS point range.
  const write = appDataSaveQueue.then(async () => {
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await performWrite()
        return
      } catch (error) {
        lastError = error
        if (attempt < 2) {
          await new Promise<void>(resolve => setTimeout(resolve, 300 * (2 ** attempt)))
        }
      }
    }
    throw lastError
  })
  // A failed write does not block later writes; the caller receives the
  // final failure after the automatic retries have been exhausted.
  appDataSaveQueue = write.catch(() => undefined)
  return write
}

/**
 * Select an isolated local workspace for an authenticated account.
 * The original database remains the legacy workspace for its existing owner;
 * other accounts receive deterministic, separate encrypted/IndexedDB stores.
 */
export async function restoreActiveAccountWorkspace(): Promise<void> {
  if (typeof localStorage === 'undefined') return
  const raw = localStorage.getItem(ACTIVE_WORKSPACE_KEY)
  if (!raw) return
  try {
    const savedUserId = parseActiveWorkspaceUserId(raw)

    // The selector is stored in localStorage and is therefore not trusted.
    // Re-read the legacy workspace owner and derive both database names from
    // the authenticated account ID instead of accepting persisted DB names.
    let legacyOwnerUserId: string | null = null
    if (Capacitor.isNativePlatform()) {
      if (activeNativeDatabaseName !== LEGACY_LOCAL_DATABASE_NAME) {
        activeNativeDatabaseName = LEGACY_LOCAL_DATABASE_NAME
        nativeDatabaseReady = null
      }
      await initializeNativeDatabase()
      const owners = await nativeQuery("SELECT user_id FROM auth_device_owner WHERE id = 'current'")
      if (typeof owners[0]?.user_id === 'string') legacyOwnerUserId = owners[0].user_id as string
    } else if (typeof indexedDB !== 'undefined') {
      const db = await openBrowserDatabase(LEGACY_BROWSER_DATABASE_NAME)
      try {
        legacyOwnerUserId = await new Promise<string | null>((resolve, reject) => {
          const transaction = db.transaction(OBJECT_STORE, 'readonly')
          const request = transaction.objectStore(OBJECT_STORE).get('auth-device-owner')
          request.onsuccess = () => {
            const value = request.result as { userId?: unknown } | undefined
            resolve(typeof value?.userId === 'string' ? value.userId : null)
          }
          request.onerror = () => reject(request.error ?? new Error('無法讀取既有帳號資料'))
        })
      } finally { db.close() }
    } else {
      try {
        const owner = JSON.parse(localStorage.getItem('log-together-device-owner-v1') ?? 'null') as { userId?: unknown } | null
        if (typeof owner?.userId === 'string') legacyOwnerUserId = owner.userId
      } catch { /* preserve malformed legacy data; use the isolated default only */ }
    }

    const { nativeDatabaseName, browserDatabaseName } =
      await resolveAccountWorkspaceDatabaseNames(savedUserId, legacyOwnerUserId)
    activeWorkspaceUserId = savedUserId
    if (activeNativeDatabaseName !== nativeDatabaseName) {
      activeNativeDatabaseName = nativeDatabaseName
      nativeDatabaseReady = null
    }
    activeBrowserDatabaseName = browserDatabaseName
    localStorage.setItem(ACTIVE_WORKSPACE_KEY, JSON.stringify({
      userId: savedUserId,
      nativeDatabaseName,
      browserDatabaseName,
    }))
  } catch {
    // Never silently fall back to the legacy workspace: doing so could restore
    // a different account's cached session and expose its local data.
    throw new Error('無法安全恢復上次使用的帳號資料空間；為避免載入其他帳號資料，已停止自動登入。請重新登入。')
  }
}

async function performSetActiveAccountWorkspace(userId: string): Promise<void> {
  if (!userId.trim()) throw new Error('無法識別登入帳號，未切換本機資料空間')
  if (activeWorkspaceUserId === userId) return
  await appDataSaveQueue
  if (nativeDatabaseReady) await nativeDatabaseReady

  let legacyOwner: { userId: string; accountName: string } | null = null
  if (Capacitor.isNativePlatform()) {
    if (activeNativeDatabaseName !== LEGACY_LOCAL_DATABASE_NAME) {
      activeNativeDatabaseName = LEGACY_LOCAL_DATABASE_NAME
      nativeDatabaseReady = null
    }
    await initializeNativeDatabase()
    const owners = await nativeQuery("SELECT user_id, account_name FROM auth_device_owner WHERE id = 'current'")
    const owner = owners[0]
    if (typeof owner?.user_id === 'string' && typeof owner.account_name === 'string') {
      legacyOwner = { userId: owner.user_id, accountName: owner.account_name }
    }
  } else if (typeof indexedDB !== 'undefined') {
    const db = await openBrowserDatabase(LEGACY_BROWSER_DATABASE_NAME)
    try {
      legacyOwner = await new Promise<{ userId: string; accountName: string } | null>((resolve, reject) => {
        const transaction = db.transaction(OBJECT_STORE, 'readonly')
        const request = transaction.objectStore(OBJECT_STORE).get('auth-device-owner')
        request.onsuccess = () => {
          const value = request.result as { userId?: unknown; accountName?: unknown } | undefined
          resolve(value && typeof value.userId === 'string' && typeof value.accountName === 'string'
            ? { userId: value.userId, accountName: value.accountName }
            : null)
        }
        request.onerror = () => reject(request.error ?? new Error('無法讀取既有帳號資料'))
      })
    } finally { db.close() }
  } else if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem('log-together-device-owner-v1')
      if (raw) legacyOwner = JSON.parse(raw) as { userId: string; accountName: string }
    } catch { /* preserve malformed legacy data; do not overwrite it */ }
  }

  const { nativeDatabaseName, browserDatabaseName } =
    await resolveAccountWorkspaceDatabaseNames(userId, legacyOwner?.userId ?? null)
  // Never carry write baselines or pending GPS errors across account boundaries.
  lastPersistedNativeSnapshot = null
  lastPersistedGpsPointsSource = null
  lastPersistedGpsPointCount = 0
  lastPersistedFirstGpsPoint = undefined
  lastPersistedLastGpsPoint = undefined
  lastPersistedNonGpsReferences = null
  gpsPointAppendFailure = null
  appDataSaveQueue = Promise.resolve()
  activeWorkspaceUserId = userId
  activeNativeDatabaseName = nativeDatabaseName
  activeBrowserDatabaseName = browserDatabaseName
  nativeDatabaseReady = null
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(ACTIVE_WORKSPACE_KEY, JSON.stringify({ userId, nativeDatabaseName, browserDatabaseName }))
  }
}

/** Bind local workspace data to the first authenticated account on this device. */
export async function loadAuthDeviceOwner(): Promise<{ userId: string; accountName: string } | null> {
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const rows = await nativeQuery("SELECT user_id, account_name FROM auth_device_owner WHERE id = 'current'")
    const row = rows[0]
    return row && typeof row.user_id === 'string' && typeof row.account_name === 'string'
      ? { userId: row.user_id, accountName: row.account_name }
      : null
  }
  if (typeof indexedDB === 'undefined') {
    const raw = localStorage.getItem(scopedStorageKey('log-together-device-owner-v1'))
    if (!raw) return null
    try { return JSON.parse(raw) as { userId: string; accountName: string } } catch { return null }
  }
  const db = await openBrowserDatabase()
  try {
    return await new Promise<{ userId: string; accountName: string } | null>((resolve, reject) => {
      const transaction = db.transaction(OBJECT_STORE, 'readonly')
      const request = transaction.objectStore(OBJECT_STORE).get('auth-device-owner')
      request.onsuccess = () => {
        const value = request.result as { userId?: unknown; accountName?: unknown } | undefined
        resolve(value && typeof value.userId === 'string' && typeof value.accountName === 'string'
          ? { userId: value.userId, accountName: value.accountName }
          : null)
      }
      request.onerror = () => reject(request.error ?? new Error('Unable to read local account binding'))
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to read local account binding'))
    })
  } finally { db.close() }
}

export async function bindAuthDeviceOwner(userId: string, accountName: string, nickname = accountName): Promise<void> {
  const current = await loadAuthDeviceOwner()
  if (current && current.userId !== userId) {
    throw new Error(`這台裝置的本機資料已綁定帳號「${current.accountName}」。為避免不同帳號看到彼此的未同步資料，目前不允許直接切換帳號。`)
  }
  const isLegacyWorkspace = Capacitor.isNativePlatform()
    ? activeNativeDatabaseName === LEGACY_LOCAL_DATABASE_NAME
    : activeBrowserDatabaseName === LEGACY_BROWSER_DATABASE_NAME
  if (isLegacyWorkspace) {
    const legacyData = await loadAppData()
    const claimedData = claimLegacyWorkspaceOwnership(legacyData, userId, accountName, nickname)
    if (claimedData !== legacyData) await saveAppData(claimedData)
  }
  if (current) return
  if (Capacitor.isNativePlatform()) {
    await nativeRun(
      `INSERT OR IGNORE INTO auth_device_owner (id, user_id, account_name, bound_at)
       VALUES ('current', ?, ?, ?)`,
      [userId, accountName, new Date().toISOString()],
    )
    const saved = await loadAuthDeviceOwner()
    if (!saved || saved.userId !== userId) throw new Error('無法確認此裝置的帳號綁定，登入已取消')
    return
  }
  if (typeof indexedDB === 'undefined') {
    localStorage.setItem(scopedStorageKey('log-together-device-owner-v1'), JSON.stringify({ userId, accountName }))
    return
  }
  const db = await openBrowserDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(OBJECT_STORE, 'readwrite')
      transaction.objectStore(OBJECT_STORE).put({ userId, accountName }, 'auth-device-owner')
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to save local account binding'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Local account binding transaction aborted'))
    })
  } finally { db.close() }
}

/** Store auth tokens in SQLCipher on native devices; browser preview uses localStorage. */
export async function loadAuthSessionCache(): Promise<string | null> {
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const rows = await nativeQuery("SELECT payload_json FROM auth_session WHERE id = 'current'")
    return typeof rows[0]?.payload_json === 'string' ? rows[0].payload_json as string : null
  }
  if (typeof localStorage === 'undefined') return null
  return localStorage.getItem(scopedStorageKey('log-together-auth-v1'))
}

export async function saveAuthSessionCache(payload: string | null): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    if (payload === null) {
      await nativeRun("DELETE FROM auth_session WHERE id = 'current'", [])
      return
    }
    await nativeRun(
      `INSERT INTO auth_session (id, payload_json, updated_at)
       VALUES ('current', ?, ?)
       ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      [payload, new Date().toISOString()],
    )
    return
  }
  if (typeof localStorage === 'undefined') throw new Error('No supported session storage is available')
  if (payload === null) localStorage.removeItem(scopedStorageKey('log-together-auth-v1'))
  else localStorage.setItem(scopedStorageKey('log-together-auth-v1'), payload)
}

export function createId(): string {
  return createSecureId()
}

/** Queue sync-state writes behind app/GPS persistence before changing accounts. */
export function recoverInterruptedSyncQueue(): Promise<number> {
  return enqueueAppDataWrite(performRecoverInterruptedSyncQueue)
}
export function markSyncQueueItemUploading(id: string): Promise<void> {
  return enqueueAppDataWrite(() => performMarkSyncQueueItemUploading(id))
}
export function markSyncQueueItemFailed(id: string, errorMessage: string): Promise<void> {
  return enqueueAppDataWrite(() => performMarkSyncQueueItemFailed(id, errorMessage))
}
export function markSyncQueueItemConflicted(id: string, message: string): Promise<void> {
  return enqueueAppDataWrite(() => performMarkSyncQueueItemConflicted(id, message))
}
export function markSyncQueueItemRevoked(id: string, message: string): Promise<void> {
  return enqueueAppDataWrite(() => performMarkSyncQueueItemRevoked(id, message))
}
export async function settleRevokedSyncQueueItems(): Promise<number> {
  const rows = await listSyncQueue()
  const revoked = rows.filter(item => item.status === 'failed' && /雲端資料已不存在或目前帳號已失去存取權/.test(item.lastError ?? ''))
  for (const item of revoked) await markSyncQueueItemRevoked(item.id, '案件權限已撤銷；此筆本機變更不再上傳，原始本機資料仍保留供查看。')
  return revoked.length
}
export function markSyncQueueItemSynced(id: string): Promise<void> {
  return enqueueAppDataWrite(() => performMarkSyncQueueItemSynced(id))
}
export function retryFailedSyncQueue(): Promise<number> {
  return enqueueAppDataWrite(performRetryFailedSyncQueue)
}
export function recordSyncConflict(conflict: Omit<SyncConflictItem, 'id' | 'createdAt' | 'status'>): Promise<void> {
  return enqueueAppDataWrite(() => performRecordSyncConflict(conflict))
}
export function resolveSyncConflict(id: string, resolution: 'local' | 'remote' | 'merged', mergedValue?: unknown): Promise<void> {
  return enqueueAppDataWrite(() => performResolveSyncConflict(id, resolution, mergedValue))
}

/** Block new local writes while draining the previous account's pending writes. */
export async function setActiveAccountWorkspace(userId: string): Promise<void> {
  if (!userId.trim()) throw new Error('無法識別登入帳號，未切換本機資料空間')
  if (activeWorkspaceUserId === userId) return
  if (accountWorkspaceSwitchPending) throw new Error('另一個帳號資料空間切換仍在進行中')
  accountWorkspaceSwitchPending = true
  try {
    await appDataSaveQueue
    await performSetActiveAccountWorkspace(userId)
  } finally {
    accountWorkspaceSwitchPending = false
  }
}
