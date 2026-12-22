import { Capacitor, registerPlugin } from '@capacitor/core'
import { applyLocalDatabaseSchema } from './database/migrations'
import { LOCAL_DATABASE_NAME, LOCAL_DATABASE_VERSION } from './database/schema'

export type ProjectStatus = '進行中' | '已完成'
export type Zone = { id: string; name: string; sortOrder: number }
export type Project = {
  id: string
  name: string
  startDate: string
  endDate: string
  description: string
  status: ProjectStatus
  zones: Zone[]
  members: string[]
  createdAt: string
}
export type SurveyRecord = {
  id: string
  projectId: string
  zoneId: string
  species: string
  count: number
  surveyDate: string
  surveyTime: string
  habitat: string
  behavior: string
  notes: string
  createdAt: string
  updatedAt: string
  deletedAt?: string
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
  recordHistory: RecordHistory[]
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
  }): Promise<{ values?: Record<string, unknown>[] }>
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
const BROWSER_DATABASE_NAME = 'log-together-local'
const BROWSER_DATABASE_VERSION = 1
const OBJECT_STORE = 'app'
const DATA_KEY = 'workspace'
const LEGACY_STORAGE_KEY = 'log-together-local-v1'
const DELETED_RETENTION_MS = 24 * 60 * 60 * 1000
let activeAdapter: 'sqlite' | 'indexeddb' | 'localstorage' | null = null
let nativeDatabaseReady: Promise<void> | null = null

const defaultData: AppData = {
  version: 3,
  projects: [],
  records: [],
  recordHistory: [],
  habitats: ['森林', '草生地', '農地', '水域', '建成環境', '其他'],
  behaviors: ['取食', '休息', '移動', '飛行', '鳴叫', '繁殖', '其他'],
}

export function createEmptyAppData(): AppData {
  return structuredClone(defaultData)
}

function normalizeAppData(value: unknown): AppData {
  if (!value || typeof value !== 'object') return createEmptyAppData()
  const parsed = value as Partial<AppData>
  if (!Array.isArray(parsed.projects) || !Array.isArray(parsed.records)) return createEmptyAppData()
  const cutoff = Date.now() - DELETED_RETENTION_MS
  const records = parsed.records.filter(record => {
    if (!record.deletedAt) return true
    const deletedTime = new Date(record.deletedAt).getTime()
    return Number.isFinite(deletedTime) && deletedTime >= cutoff
  })
  return {
    version: 3,
    projects: parsed.projects,
    records,
    recordHistory: Array.isArray(parsed.recordHistory) ? parsed.recordHistory : [],
    habitats: Array.isArray(parsed.habitats) && parsed.habitats.length ? parsed.habitats : [...defaultData.habitats],
    behaviors: Array.isArray(parsed.behaviors) && parsed.behaviors.length ? parsed.behaviors : [...defaultData.behaviors],
  }
}

function openBrowserDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'))
      return
    }
    const request = indexedDB.open(BROWSER_DATABASE_NAME, BROWSER_DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(OBJECT_STORE)) db.createObjectStore(OBJECT_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Unable to open local database'))
    request.onblocked = () => reject(new Error('Local database upgrade is blocked'))
  })
}

async function readFromIndexedDB(): Promise<AppData | null> {
  const db = await openBrowserDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(OBJECT_STORE, 'readonly')
      const request = transaction.objectStore(OBJECT_STORE).get(DATA_KEY)
      request.onsuccess = () => resolve(request.result ? normalizeAppData(request.result) : null)
      request.onerror = () => reject(request.error ?? new Error('Unable to read local data'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Local read transaction aborted'))
    })
  } finally {
    db.close()
  }
}

async function writeToIndexedDB(data: AppData): Promise<void> {
  const db = await openBrowserDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(OBJECT_STORE, 'readwrite')
      transaction.objectStore(OBJECT_STORE).put(data, DATA_KEY)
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

  const raw = localStorage.getItem(LEGACY_STORAGE_KEY)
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
        dbNames: [LOCAL_DATABASE_NAME],
        openModes: ['RW'],
      })
      if (!connectionIsConsistent.result) {
        await nativeSQLite.createConnection({
          database: LOCAL_DATABASE_NAME,
          encrypted: true,
          mode: 'secret',
          version: LOCAL_DATABASE_VERSION,
          readonly: false,
        })
      }
      const databaseIsOpen = await nativeSQLite.isDBOpen({ database: LOCAL_DATABASE_NAME, readonly: false })
      if (!databaseIsOpen.result) {
        await nativeSQLite.open({ database: LOCAL_DATABASE_NAME, readonly: false })
      }
      const databaseIsEncrypted = await nativeSQLite.isDatabaseEncrypted({ database: LOCAL_DATABASE_NAME, readonly: false })
      if (!databaseIsEncrypted.result) {
        throw new Error('Native database encryption verification failed; local database was not used')
      }
      await applyLocalDatabaseSchema({
        execute: async statement => {
          const result = await nativeSQLite.execute({
            database: LOCAL_DATABASE_NAME,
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

async function readNativeSnapshot(): Promise<AppData | null> {
  const countResult = await nativeSQLite.query({
    database: LOCAL_DATABASE_NAME,
    statement: 'SELECT COUNT(*) AS row_count FROM app_state',
    readonly: false,
  })
  const rowCount = countResult.values?.[0]?.row_count
  if (typeof rowCount !== 'number') {
    throw new Error('Unable to verify native local data; original data was preserved')
  }
  if (rowCount === 0) return null
  if (rowCount !== 1) throw new Error('Native local data contains an unexpected number of workspace rows')

  const result = await nativeSQLite.query({
    database: LOCAL_DATABASE_NAME,
    statement: 'SELECT payload_json FROM app_state WHERE id = ?',
    values: ['workspace'],
    readonly: false,
  })
  const raw = result.values?.[0]?.payload_json
  if (raw === undefined || raw === null) {
    throw new Error('Native local data could not be read; original data was preserved')
  }
  if (typeof raw !== 'string') throw new Error('Native local data has an invalid format; original data was preserved')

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

async function writeNativeSnapshot(data: AppData): Promise<void> {
  const result = await nativeSQLite.run({
    database: LOCAL_DATABASE_NAME,
    statement: `INSERT INTO app_state (id, payload_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at`,
    values: ['workspace', JSON.stringify(normalizeAppData(data)), new Date().toISOString()],
    transaction: true,
    readonly: false,
  })
  assertNativeSQLiteSuccess(result, 'Saving native local data')
}

export async function loadAppData(): Promise<AppData> {
  if (Capacitor.isNativePlatform()) {
    await initializeNativeDatabase()
    const saved = await readNativeSnapshot()
    if (saved) {
      activeAdapter = 'sqlite'
      return saved
    }

    // Preserve the old WebView localStorage data as a recovery copy after import.
    const legacy = readLegacyLocalStorage()
    const initial = legacy ?? createEmptyAppData()
    await writeNativeSnapshot(initial)
    activeAdapter = 'sqlite'
    return initial
  }

  try {
    const saved = await readFromIndexedDB()
    if (saved) {
      activeAdapter = 'indexeddb'
      return saved
    }

    // One-time browser migration. The original localStorage key is retained.
    const legacy = readLegacyLocalStorage()
    const initial = legacy ?? createEmptyAppData()
    await writeToIndexedDB(initial)
    activeAdapter = 'indexeddb'
    return initial
  } catch {
    // A browser session uses one adapter only; never create divergent copies.
    activeAdapter = 'localstorage'
    return readLegacyLocalStorage() ?? createEmptyAppData()
  }
}

export async function saveAppData(data: AppData): Promise<void> {
  const normalized = normalizeAppData(data)
  if (activeAdapter === 'sqlite') {
    await writeNativeSnapshot(normalized)
    return
  }
  if (activeAdapter === 'localstorage') {
    if (typeof localStorage === 'undefined') throw new Error('No supported local storage is available')
    localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(normalized))
    return
  }
  if (activeAdapter !== 'indexeddb') throw new Error('Local storage has not been initialized')
  // If IndexedDB fails after initialization, surface the error rather than
  // silently writing to a second store that may be stale on the next launch.
  await writeToIndexedDB(normalized)
}

export function createId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
}
