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

/**
 * Storage boundary for LOG TOGETHER.
 * The UI calls loadAppData/saveAppData and does not know which local adapter is used.
 * Browser builds use IndexedDB. A native encrypted SQLite adapter will be added
 * separately before this app is used for production field data.
 */
const DATABASE_NAME = 'log-together-local'
const DATABASE_VERSION = 1
const OBJECT_STORE = 'app'
const DATA_KEY = 'workspace'
const LEGACY_STORAGE_KEY = 'log-together-local-v1'
const DELETED_RETENTION_MS = 24 * 60 * 60 * 1000
let activeAdapter: 'indexeddb' | 'localstorage' | null = null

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

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'))
      return
    }
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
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
  const db = await openDatabase()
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
  const db = await openDatabase()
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
    // Never interpret an unreadable legacy backup as an empty workspace.
    // Keep the original value untouched so it can be recovered manually.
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

export async function loadAppData(): Promise<AppData> {
  try {
    const saved = await readFromIndexedDB()
    if (saved) {
      activeAdapter = 'indexeddb'
      return saved
    }

    // One-time migration: copy the existing localStorage data into IndexedDB.
    // The original key is deliberately retained as a recovery copy.
    const legacy = readLegacyLocalStorage()
    const initial = legacy ?? createEmptyAppData()
    await writeToIndexedDB(initial)
    activeAdapter = 'indexeddb'
    return initial
  } catch {
    // Select one adapter for this session so a failed IndexedDB write can
    // never silently create two divergent copies of the same workspace.
    activeAdapter = 'localstorage'
    return readLegacyLocalStorage() ?? createEmptyAppData()
  }
}

export async function saveAppData(data: AppData): Promise<void> {
  const normalized = normalizeAppData(data)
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
