import { getSyncAccessToken } from './auth'
import type { Project, SurveyRecord, ObservationPhoto } from './storage'

const BASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '')
const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY ?? ''

export type AdminGpsTrack = {
  id: string
  creatorUserId: string
  ownerNickname: string
  name: string
  startedAt: string
  endedAt: string | null
  status: string
}
export type AdminGpsTrackPoint = {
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

async function invokeAdminGpsExport(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!BASE_URL || !ANON_KEY) throw new Error('尚未設定雲端連線')
  const token = await getSyncAccessToken()
  const response = await fetch(BASE_URL + '/functions/v1/admin-gps-export', {
    method: 'POST',
    headers: {
      apikey: ANON_KEY,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const result = await response.json().catch(() => ({})) as Record<string, unknown>
  if (!response.ok) throw new Error(String(result.error ?? '下載全體 GPS 軌跡失敗'))
  return result
}

export async function listAdminGpsTracks(): Promise<AdminGpsTrack[]> {
  const result = await invokeAdminGpsExport({ action: 'list' })
  if (!Array.isArray(result.tracks)) throw new Error('雲端沒有回傳有效的 GPS 軌跡清單')
  return result.tracks as AdminGpsTrack[]
}

export async function loadAdminGpsTrackPoints(trackId: string, offset: number): Promise<AdminGpsTrackPoint[]> {
  const result = await invokeAdminGpsExport({ action: 'points', track_id: trackId, offset })
  if (!Array.isArray(result.points)) throw new Error('雲端沒有回傳有效的 GPS 座標')
  return result.points as AdminGpsTrackPoint[]
}


export async function listAdminProjects(): Promise<Project[]> {
  const result = await invokeAdminGpsExport({ action: 'projects' })
  if (!Array.isArray(result.projects)) throw new Error('雲端沒有回傳有效的案件清單')
  return result.projects.map((item: any) => ({
    ...item,
    syncStatus: 'synced',
    remoteId: item.id,
    archivedAt: item.archivedAt ?? undefined,
  })) as Project[]
}

export async function loadAdminProjectExport(projectId: string): Promise<{
  project: Project
  records: SurveyRecord[]
  photos: ObservationPhoto[]
}> {
  const result = await invokeAdminGpsExport({ action: 'project_export', project_id: projectId })
  const project = result.project as Project | undefined
  if (!project || !Array.isArray(result.records) || !Array.isArray(result.photos)) {
    throw new Error('雲端沒有回傳完整的案件匯出資料')
  }
  const records = (result.records as Array<Record<string, unknown>>).map(record => {
    const observedAt = new Date(String(record.observedAt))
    if (!Number.isFinite(observedAt.getTime())) throw new Error('案件調查日期資料格式錯誤')
    return {
      ...record,
      surveyDate: observedAt.toLocaleDateString('en-CA'),
      surveyTime: observedAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }),
      syncStatus: 'synced' as const,
    } as SurveyRecord
  })
  const photos = (result.photos as Array<Record<string, unknown>>).map(photo => ({
    id: String(photo.id),
    observationId: String(photo.observationId),
    localUri: String(photo.signedUrl),
    mimeType: String(photo.mimeType ?? 'image/jpeg'),
    fileSizeBytes: Number(photo.fileSizeBytes ?? 0),
    createdAt: String(photo.createdAt),
  }))
  return { project, records, photos }
}
