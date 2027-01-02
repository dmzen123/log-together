import { getSyncAccessToken } from './auth'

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
