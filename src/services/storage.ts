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
  version: 2
  projects: Project[]
  records: SurveyRecord[]
  recordHistory: RecordHistory[]
  habitats: string[]
  behaviors: string[]
}

const STORAGE_KEY = 'log-together-local-v1'
const DELETED_RETENTION_MS = 24 * 60 * 60 * 1000
const defaultData: AppData = {
  version: 2,
  projects: [],
  records: [],
  recordHistory: [],
  habitats: ['森林', '草生地', '農地', '水域', '建成環境', '其他'],
  behaviors: ['取食', '休息', '移動', '飛行', '鳴叫', '繁殖', '其他'],
}

export function loadAppData(): AppData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaultData
    const parsed = JSON.parse(raw) as Partial<AppData> & { version?: number }
    if (!Array.isArray(parsed.projects) || !Array.isArray(parsed.records)) return defaultData
    const cutoff = Date.now() - DELETED_RETENTION_MS
    const records = parsed.records.filter(record => !record.deletedAt || new Date(record.deletedAt).getTime() >= cutoff)
    return {
      version: 2,
      projects: parsed.projects,
      records,
      recordHistory: Array.isArray(parsed.recordHistory) ? parsed.recordHistory : [],
      habitats: Array.isArray(parsed.habitats) && parsed.habitats.length ? parsed.habitats : defaultData.habitats,
      behaviors: Array.isArray(parsed.behaviors) && parsed.behaviors.length ? parsed.behaviors : defaultData.behaviors,
    }
  } catch {
    return defaultData
  }
}

export function saveAppData(data: AppData): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
}

export function createId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
}
