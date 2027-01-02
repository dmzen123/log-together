import { getSyncAccessToken } from './auth'
import {
  loadGpsTrackPointsAfter,
  loadGpsTrackPointCounts,
  appendGpsTrackPoints,
  loadAppData,
  saveAppData,
  type GpsTrackPoint,
  type Project,
  type SurveyRecord,
  type Zone,
  type GpsTrack,
  type AttendanceEvent,
  type ObservationPhoto,
  type RecordHistory,
  type SpeciesCatalogEntry,
  type AppData,
} from './storage'
import { mergeThreeWay, requireRemoteRowForUpdate } from './merge'
import { getProjectReleaseBlockers, isUnpublishedLocalTombstone } from './projectLocalData'
import { hasRemoteMutationConfirmation } from './syncQueue'
import { getGpsTrackReleaseBlockers } from './gpsTrackLocalData'
import type { SyncQueueItem } from './storage'
import type { SyncTransport, SyncPushResult, SyncFieldConflict } from './sync'

const BASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '')
const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY ?? ''
const GPS_BATCH_SIZE = 500

type JsonRow = Record<string, unknown>
function requiredConfig(): void {
  if (!BASE_URL || !ANON_KEY) throw new Error('尚未設定 LOG TOGETHER 專用 Supabase，雲端同步尚未啟用')
}
async function api(path: string, init: RequestInit = {}): Promise<Response> {
  requiredConfig()
  const token = await getSyncAccessToken()
  const response = await fetch(BASE_URL + path, {
    ...init,
    headers: {
      apikey: ANON_KEY,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as JsonRow
    const message = String(body.message ?? body.error_description ?? body.error ?? '雲端同步失敗 (' + response.status + ')')
    const details = body.details ? '；細節：' + String(body.details) : ''
    const hint = body.hint ? '；提示：' + String(body.hint) : ''
    const code = body.code ? '；代碼：' + String(body.code) : ''
    throw new Error(message + details + hint + code)
  }
  return response
}
async function rows(path: string): Promise<JsonRow[]> {
  return await (await api(path)).json() as JsonRow[]
}
async function isPurgedObservation(observationId: string): Promise<boolean> {
  const response = await api('/rest/v1/rpc/is_observation_purged', {
    method: 'POST',
    body: JSON.stringify({ p_observation_id: observationId }),
  })
  return await response.json() === true
}

async function isProjectMember(projectId: string): Promise<boolean> {
  const response = await api('/rest/v1/rpc/is_project_member', {
    method: 'POST',
    body: JSON.stringify({ p_project_id: projectId }),
  })
  return await response.json() === true
}
async function currentAuthenticatedUserId(): Promise<string> {
  const response = await api('/auth/v1/user')
  const user = await response.json() as { id?: unknown }
  if (typeof user.id !== 'string' || !user.id) throw new Error('無法從目前登入工作階段確認使用者身分，請重新登入後再同步')
  return user.id
}
async function insertOrConfirm(
  table: string,
  id: string,
  value: JsonRow,
  ownerColumn: string,
  ownerId: string,
): Promise<void> {
  try {
    await api('/rest/v1/' + table, {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(value),
    })
  } catch (error) {
    // A retry may follow a successful insert whose response was lost.
    // Confirm the existing row belongs to the same owner before treating it as accepted.
    try {
      const existing = await rows('/rest/v1/' + table + '?id=eq.' + encodeURIComponent(id) + '&select=id,' + ownerColumn + '&limit=1')
      if (existing[0] && String(existing[0][ownerColumn]) === ownerId) return
    } catch {
      // Preserve the original insert error; the confirmation read is best-effort.
    }
    throw error
  }
}
async function allRows(path: string): Promise<JsonRow[]> {
  const output: JsonRow[] = []
  for (let offset = 0; offset < 1000000; offset += 1000) {
    const batch = await rows(path + (path.includes('?') ? '&' : '?') + 'limit=1000&offset=' + offset)
    output.push(...batch)
    if (batch.length < 1000) break
  }
  return output
}
async function allRowsForObservationIds(table: string, observationIds: string[], select = '*', order = ''): Promise<JsonRow[]> {
  const output: JsonRow[] = []
  for (let offset = 0; offset < observationIds.length; offset += 100) {
    const filter = encodeURIComponent('(' + observationIds.slice(offset, offset + 100).join(',') + ')')
    const ordering = order ? '&order=' + order : ''
    output.push(...await allRows('/rest/v1/' + table + '?select=' + select + ordering + '&observation_id=in.' + filter))
  }
  return output
}
async function upsert(table: string, value: JsonRow): Promise<void> {
  await api('/rest/v1/' + table + '?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(value),
  })
}
async function remove(table: string, id: string): Promise<void> {
  const response = await api('/rest/v1/' + table + '?id=eq.' + encodeURIComponent(id) + '&select=id', {
    method: 'DELETE',
    headers: { Prefer: 'return=representation' },
  })
  const removed = await response.json().catch(() => null)
  if (!hasRemoteMutationConfirmation(removed)) {
    throw new Error('雲端未確認刪除 ' + table + '（' + id + '）；為避免資料重新出現，這筆同步會保留待處理狀態。')
  }
}
function obj(value: unknown): JsonRow {
  return value && typeof value === 'object' ? value as JsonRow : {}
}
function isoDateTime(date: unknown, time: unknown): string {
  const d = String(date ?? '')
  const t = String(time ?? '00:00')
  return new Date(d + 'T' + t + ':00').toISOString()
}
function fromObservedAt(value: unknown): { surveyDate: string; surveyTime: string } {
  const d = new Date(String(value))
  return { surveyDate: d.toLocaleDateString('en-CA'), surveyTime: d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }) }
}
function projectRow(p: Project, userId: string): JsonRow {
  return { id: p.id, name: p.name, start_date: p.startDate, end_date: p.endDate, description: p.description, status: p.status, creator_user_id: p.creatorUserId ?? userId, updated_at: new Date().toISOString(), archived_at: p.archivedAt ?? null }
}
function zoneRow(z: Zone, projectId: string): JsonRow {
  return { id: z.id, project_id: projectId, name: z.name, sort_order: z.sortOrder, updated_at: new Date().toISOString() }
}
function observationRow(r: SurveyRecord, userId: string): JsonRow {
  return {
    id: r.id, project_id: r.projectId, zone_id: r.zoneId,
    creator_user_id: r.authorUserId ?? userId, creator_nickname_snapshot: r.authorNicknameSnapshot ?? '',
    species_name_snapshot: r.species, scientific_name_snapshot: '',
    count_value: r.count, count_is_unknown: false,
    observed_at: isoDateTime(r.surveyDate, r.surveyTime),
    latitude: r.latitude ?? null, longitude: r.longitude ?? null, gps_accuracy_m: r.gpsAccuracyM ?? null,
    altitude_m: r.altitudeM ?? null, altitude_range: r.altitudeRange ?? null, direction: r.direction ?? null,
    habitat_value: r.habitat, behavior_value: r.behavior, notes: r.notes,
    device_id: r.deviceId ?? null, device_sequence_no: r.deviceSequenceNo ?? null,
    created_at: r.createdAt, updated_at: r.updatedAt, deleted_at: r.deletedAt ?? null,
  }
}
function trackRow(t: GpsTrack, userId: string): JsonRow {
  return { id: t.id, creator_user_id: userId, name: t.name, started_at: t.startedAt, ended_at: t.endedAt, status: t.status, created_at: t.createdAt, updated_at: t.updatedAt, deleted_at: t.deletedAt ?? null }
}

function canonical(entityType: SyncQueueItem['entityType'], value: JsonRow, remote = false): JsonRow {
  if (entityType === 'project') return remote ? {
    id: value.id, name: value.name, startDate: value.start_date, endDate: value.end_date,
    description: value.description ?? '', status: value.status, creatorUserId: value.creator_user_id,
    archivedAt: value.archived_at ?? undefined,
  } : {
    id: value.id, name: value.name, startDate: value.startDate, endDate: value.endDate,
    description: value.description ?? '', status: value.status, creatorUserId: value.creatorUserId,
    archivedAt: value.archivedAt,
  }
  if (entityType === 'zone') return remote
    ? { id: value.id, projectId: value.project_id, name: value.name, sortOrder: Number(value.sort_order ?? 0) }
    : { id: value.id, projectId: value.projectId, name: value.name, sortOrder: Number(value.sortOrder ?? 0) }
  if (entityType === 'observation') {
    const dateTime = remote ? fromObservedAt(value.observed_at) : { surveyDate: value.surveyDate, surveyTime: value.surveyTime }
    return remote ? {
      id: value.id, projectId: value.project_id, zoneId: value.zone_id,
      authorUserId: value.creator_user_id, authorNicknameSnapshot: value.creator_nickname_snapshot ?? '',
      species: value.species_name_snapshot, count: Number(value.count_value ?? 1),
      latitude: value.latitude ?? null, longitude: value.longitude ?? null,
      gpsAccuracyM: value.gps_accuracy_m ?? null, altitudeM: value.altitude_m ?? null, altitudeRange: value.altitude_range ?? '',
      direction: value.direction ?? '', surveyDate: dateTime.surveyDate, surveyTime: dateTime.surveyTime,
      habitat: value.habitat_value ?? '', behavior: value.behavior_value ?? '', notes: value.notes ?? '',
      createdAt: value.created_at, deviceId: value.device_id ?? undefined, deviceSequenceNo: value.device_sequence_no === null || value.device_sequence_no === undefined ? undefined : Number(value.device_sequence_no), deletedAt: value.deleted_at ?? undefined,
    } : {
      id: value.id, projectId: value.projectId, zoneId: value.zoneId,
      authorUserId: value.authorUserId, authorNicknameSnapshot: value.authorNicknameSnapshot ?? '',
      species: value.species, count: value.count, latitude: value.latitude ?? null, longitude: value.longitude ?? null,
      gpsAccuracyM: value.gpsAccuracyM ?? null, altitudeM: value.altitudeM ?? null, altitudeRange: value.altitudeRange ?? '', direction: value.direction ?? '',
      surveyDate: dateTime.surveyDate, surveyTime: dateTime.surveyTime, habitat: value.habitat ?? '',
      behavior: value.behavior ?? '', notes: value.notes ?? '', createdAt: value.createdAt, deviceId: value.deviceId, deviceSequenceNo: value.deviceSequenceNo, deletedAt: value.deletedAt,
    }
  }
  if (entityType === 'gps_track') return remote ? {
    id: value.id, name: value.name, startedAt: value.started_at, endedAt: value.ended_at ?? null,
    status: value.status, createdAt: value.created_at, deletedAt: value.deleted_at ?? undefined,
  } : {
    id: value.id, name: value.name, startedAt: value.startedAt, endedAt: value.endedAt ?? null,
    status: value.status, createdAt: value.createdAt, deletedAt: value.deletedAt,
  }
  return value
}
function mergedPayload(original: JsonRow, canonicalValue: JsonRow): JsonRow {
  return { ...original, ...canonicalValue }
}
async function mergeAgainstRemote(item: SyncQueueItem, localPayload: JsonRow): Promise<{ payload: JsonRow; conflicts: SyncFieldConflict[] }> {
  if (item.operation !== 'update' || !item.basePayload || !['project', 'zone', 'observation', 'gps_track'].includes(item.entityType)) {
    return { payload: localPayload, conflicts: [] }
  }
  const table = item.entityType === 'project' ? 'projects' : item.entityType === 'zone' ? 'zones' : item.entityType === 'observation' ? 'observations' : 'gps_tracks'
  const remoteRows = await rows('/rest/v1/' + table + '?id=eq.' + encodeURIComponent(item.entityId) + '&select=*&limit=1')
  const remoteRow = requireRemoteRowForUpdate(remoteRows)
  const base = canonical(item.entityType, obj(item.basePayload))
  const local = canonical(item.entityType, localPayload)
  const remote = canonical(item.entityType, remoteRow, true)
  const result = mergeThreeWay(base, local, remote, {
    localUpdatedAt: String(localPayload.updatedAt ?? ''),
    remoteUpdatedAt: String(remoteRow.updated_at ?? ''),
  })
  return { payload: mergedPayload(localPayload, result.merged), conflicts: result.conflicts }
}

async function syncProjectMembers(project: Project, userId: string): Promise<void> {
  const desired = Array.isArray(project.memberAccounts) ? project.memberAccounts : []
  if (!desired.length) return
  // Add missing members only. A local cache may not yet contain the full
  // cloud roster, so absence from the cache must never remove a remote member.
  for (const member of desired) {
    // The database creates the original owner membership automatically
    // when the project row is inserted. The RPC intentionally accepts only
    // member/admin roles, and the current uploader is already represented by
    // the authenticated session.
    if (member.role === 'owner' || member.userId === userId) continue
    await api('/rest/v1/rpc/add_project_member_by_user_id', {
      method: 'POST',
      body: JSON.stringify({ p_project_id: project.id, p_user_id: member.userId, p_membership_role: member.role === 'admin' ? 'admin' : 'member' }),
    })
  }
}

async function pushGpsPoints(trackId: string): Promise<void> {
  const progress = await rows('/rest/v1/gps_track_sync_progress?track_id=eq.' + encodeURIComponent(trackId) + '&select=last_sequence_no&limit=1')
  let after = Number(progress[0]?.last_sequence_no ?? -1)
  while (true) {
    const batch = await loadGpsTrackPointsAfter(trackId, after, GPS_BATCH_SIZE)
    if (!batch.length) break
    const payload = batch.map((p: GpsTrackPoint) => ({
      id: p.id, track_id: p.trackId, sequence_no: p.sequenceNo, recorded_at: p.recordedAt,
      latitude: p.latitude, longitude: p.longitude, altitude_m: p.altitudeM,
      accuracy_m: p.accuracyM, speed_mps: p.speedMps, heading_degrees: p.headingDegrees,
    }))
    await api('/rest/v1/gps_track_points?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(payload),
    })
    after = batch[batch.length - 1].sequenceNo
    await api('/rest/v1/gps_track_sync_progress?on_conflict=track_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ track_id: trackId, last_sequence_no: after, updated_at: new Date().toISOString() }),
    })
    if (batch.length < GPS_BATCH_SIZE) break
  }
}
async function pushPhoto(payload: JsonRow): Promise<void> {
  const localUri = String(payload.localUri ?? '')
  if (!localUri.startsWith('data:image/')) throw new Error('照片尚未存在可上傳的本機影像資料，請重新選取照片後再同步')
  const blob = await (await fetch(localUri)).blob()
  const observationId = String(payload.observationId ?? '')
  const photoId = String(payload.id ?? '')
  const token = await getSyncAccessToken()
  const userRows = await api('/auth/v1/user', { headers: { Authorization: 'Bearer ' + token } })
  const user = await userRows.json() as { id: string }
  const objectKey = user.id + '/' + observationId + '/' + photoId + '.jpg'
  const upload = await fetch(BASE_URL + '/storage/v1/object/observation-photos/' + objectKey.split('/').map(encodeURIComponent).join('/'), {
    method: 'POST',
    headers: { apikey: ANON_KEY, Authorization: 'Bearer ' + token, 'Content-Type': String(payload.mimeType ?? 'image/jpeg'), 'x-upsert': 'true' },
    body: blob,
  })
  if (!upload.ok) throw new Error('照片上傳失敗 (' + upload.status + ')')
  await api('/rest/v1/observation_photos?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: photoId, observation_id: observationId, object_key: objectKey, mime_type: String(payload.mimeType ?? 'image/jpeg'), file_size_bytes: Number(payload.fileSizeBytes ?? blob.size), created_at: String(payload.createdAt ?? new Date().toISOString()) }),
  })
}
async function wasAlreadyApplied(item: SyncQueueItem, userId: string): Promise<boolean> {
  const existing = await rows('/rest/v1/sync_idempotency?idempotency_key=eq.' + encodeURIComponent(item.idempotencyKey) + '&select=idempotency_key,user_id,entity_type,entity_id&limit=1')
  if (!existing.length) return false
  const applied = existing[0]
  // An idempotency key may only acknowledge the exact operation target
  // recorded by this account. A stale/corrupt queue item must never be
  // silently marked synced because another entity reused the same key.
  if (
    String(applied.user_id) !== userId ||
    String(applied.entity_type) !== item.entityType ||
    String(applied.entity_id) !== item.entityId
  ) {
    throw new Error('同步識別碼與雲端既有紀錄不一致，為避免錯誤略過資料，已停止同步。請保留待同步項目並聯絡管理員。')
  }
  return true
}
async function rememberApplied(item: SyncQueueItem, userId: string): Promise<void> {
  await api('/rest/v1/sync_idempotency', {
    method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({ idempotency_key: item.idempotencyKey, user_id: userId, entity_type: item.entityType, entity_id: item.entityId }),
  })
}
export function createSupabaseSyncTransport(userId: string): SyncTransport {
  return {
    async push(item): Promise<SyncPushResult> {
      const authenticatedUserId = await currentAuthenticatedUserId()
      if (authenticatedUserId !== userId) {
        throw new Error('同步登入身分不一致：目前工作階段與工作區帳號不同。為保護案件資料，已停止同步；請登出後重新以原帳號登入。')
      }
      const originalPayload = obj(item.payload)
      if (item.entityType === 'observation' && originalPayload.deviceId && originalPayload.deviceSequenceNo) {
        await api('/rest/v1/rpc/record_activity_sequence_audit', {
          method: 'POST',
          body: JSON.stringify({
            p_item_id: item.entityId,
            p_item_type: 'observation',
            p_item_label: String(originalPayload.species ?? '物種紀錄'),
            p_recorded_at: isoDateTime(String(originalPayload.surveyDate ?? ''), String(originalPayload.surveyTime ?? '')),
            p_device_id: String(originalPayload.deviceId),
            p_device_sequence_no: Number(originalPayload.deviceSequenceNo),
            p_deleted_at: originalPayload.deletedAt ?? null,
          }),
        })
      }
      if (item.entityType === 'observation' && await isPurgedObservation(item.entityId)) {
        await rememberApplied(item, userId)
        return { status: 'accepted' }
      }
      if (await wasAlreadyApplied(item, userId)) return { status: 'accepted' }
      // A project update/delete by a former member must never be treated as a
      // successful no-op: PostgREST can return an empty response under RLS.
      if (item.entityType === 'project' && item.operation !== 'create') {
        const projectId = String(originalPayload.id ?? item.entityId)
        if (!await isProjectMember(projectId)) throw new Error('雲端資料已不存在或目前帳號已失去存取權')
      }
      const merged = await mergeAgainstRemote(item, originalPayload)
      if (merged.conflicts.length) return { status: 'conflict', conflicts: merged.conflicts }
      const p = merged.payload
      if (item.operation === 'delete') {
        if (item.entityType === 'observation') {
          const existing = await rows('/rest/v1/observations?id=eq.' + encodeURIComponent(item.entityId) + '&select=id,deleted_at&limit=1')
          if (existing.length && !existing[0].deleted_at) {
            const response = await api('/rest/v1/observations?id=eq.' + encodeURIComponent(item.entityId) + '&select=id,deleted_at', {
              method: 'PATCH', body: JSON.stringify({ deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
              headers: { Prefer: 'return=representation' },
            })
            const updated = await response.json().catch(() => null)
            if (!hasRemoteMutationConfirmation(updated)) throw new Error('雲端未確認調查紀錄刪除；這筆資料仍保留待同步，不會誤標為完成。')
          } else if (!existing.length) {
            // An already-purged row is an accepted terminal delete; never recreate it.
            if (!await isPurgedObservation(item.entityId)) {
              // RLS also hides an existing row from a user who was removed from
              // the case. Distinguish that from a genuinely missing row in a
              // case the user can still access; never weaken record-level RLS.
              const projectId = String(p.projectId ?? originalPayload.projectId ?? '')
              if (projectId) {
                if (!await isProjectMember(projectId)) {
                  throw new Error('雲端資料已不存在或目前帳號已失去存取權')
                }
                // This observation was created and deleted before its first
                // sync. Preserve its sequence evidence by uploading a tombstone
                // row (deleted_at is already present in the queued payload).
                await upsert('observations', observationRow(p as unknown as SurveyRecord, userId))
              } else {
                throw new Error('無法確認刪除紀錄所屬案件；為避免誤刪，保留待同步。')
              }
            }
          }
        } else if (item.entityType === 'gps_track') {
          const response = await api('/rest/v1/gps_tracks?id=eq.' + encodeURIComponent(item.entityId) + '&select=id,status,deleted_at', {
            method: 'PATCH', body: JSON.stringify({ status: 'deleted', deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
            headers: { Prefer: 'return=representation' },
          })
          const updated = await response.json().catch(() => null)
          if (!hasRemoteMutationConfirmation(updated)) throw new Error('雲端未確認 GPS 軌跡刪除；這筆資料仍保留待同步。')
        } else if (item.entityType === 'photo') {
          const photoRows = await rows('/rest/v1/observation_photos?id=eq.' + encodeURIComponent(item.entityId) + '&select=object_key&limit=1')
          const objectKey = String(photoRows[0]?.object_key ?? '')
          if (objectKey) await api('/storage/v1/object/observation-photos', { method: 'DELETE', body: JSON.stringify({ prefixes: [objectKey] }) })
          await remove('observation_photos', item.entityId)
        } else if (item.entityType === 'observation_history') {
          const historyRows = await rows('/rest/v1/observation_history?id=eq.' + encodeURIComponent(item.entityId) + '&select=id&limit=1')
          if (historyRows.length) {
            await remove('observation_history', item.entityId)
          } else {
            // Treat an already-absent history row as an idempotent delete only
            // after confirming the parent observation is visible to this member,
            // or that the observation has already been permanently purged.
            const recordId = String(p.recordId ?? originalPayload.recordId ?? '')
            if (!recordId) throw new Error('無法確認修改歷史所屬紀錄；為避免誤刪，保留待同步。')
            const parentRows = await rows('/rest/v1/observations?id=eq.' + encodeURIComponent(recordId) + '&select=id,project_id&limit=1')
            if (parentRows.length) {
              if (!await isProjectMember(String(parentRows[0].project_id))) throw new Error('無法確認修改歷史刪除權限；為保護資料，保留待同步。')
              // Parent is visible and the exact history ID is absent: delete is already satisfied.
            } else if (!await isPurgedObservation(recordId)) {
              throw new Error('雲端無法確認修改歷史或其所屬紀錄；為避免資料遺失，保留待同步。')
            }
          }
        } else await remove(item.entityType === 'project' ? 'projects' : item.entityType === 'zone' ? 'zones' : 'attendance_events', item.entityId)
        await rememberApplied(item, userId)
        return { status: 'accepted' }
      }
      switch (item.entityType) {
        case 'project': {
          const project = p as unknown as Project
          const row = projectRow(project, userId)
          // A new case must be owned by the authenticated uploader. Older
          // local-first records may still carry the prototype "local-user"
          // placeholder, which cannot satisfy the database creator RLS check.
          // Updates retain the original creator identity.
          if (item.operation === 'create') {
            // Confirm the authenticated identity and approval state using the same
            // bearer token that will perform the insert. Never trust a stale local profile ID.
            row.creator_user_id = authenticatedUserId
            const profiles = await rows('/rest/v1/user_profiles?user_id=eq.' + encodeURIComponent(authenticatedUserId) + '&select=approval_status&limit=1')
            if (String(profiles[0]?.approval_status ?? '') !== 'approved') {
              throw new Error('目前登入帳號尚未核准，資料庫不允許建立案件；請確認帳號狀態。')
            }
            await insertOrConfirm('projects', item.entityId, row, 'creator_user_id', authenticatedUserId)
          } else {
            await upsert('projects', row)
          }
          await syncProjectMembers(project, authenticatedUserId)
          break
        }
        case 'zone': {
          const zone = p as unknown as Zone
          const projectId = String(p.projectId ?? '')
          const row = zoneRow(zone, projectId)
          if (item.operation === 'create') await insertOrConfirm('zones', item.entityId, row, 'project_id', projectId)
          else await upsert('zones', row)
          break
        }
        case 'observation':
          await upsert('observations', observationRow(p as unknown as SurveyRecord, userId)); break
        case 'gps_track': {
          await upsert('gps_tracks', trackRow(p as unknown as GpsTrack, userId))
          await pushGpsPoints(item.entityId)
          break
        }
        case 'photo':
          await pushPhoto(p); break
        case 'attendance_event':
          await upsert('attendance_events', { id: item.entityId, user_id: userId, event_type: p.eventType, recorded_at: p.recordedAt, latitude: p.latitude ?? null, longitude: p.longitude ?? null, accuracy_m: p.accuracyM ?? null, device_id: p.deviceId ?? null, device_sequence_no: p.deviceSequenceNo ?? null, created_at: p.recordedAt }); break
        case 'observation_history':
          await upsert('observation_history', { id: item.entityId, observation_id: p.recordId, changed_at: p.changedAt, before_json: p.before, after_json: p.after, editor_user_id: userId }); break
      }
      await rememberApplied(item, userId)
      return { status: 'accepted' }
    },
  }
}

/** Upload admin-managed species rows to the shared cloud master list. */
export type SpeciesCatalogUploadSummary = {
  entries: SpeciesCatalogEntry[]
  added: number
  updated: number
}

/** Upload catalog entries and classify inserts/updates against the authoritative cloud catalog. */
export async function uploadSpeciesCatalogEntriesWithSummary(entries: SpeciesCatalogEntry[]): Promise<SpeciesCatalogUploadSummary> {
  if (!entries.length) return { entries: [], added: 0, updated: 0 }
  const userId = await currentAuthenticatedUserId()
  const existingRows = await allRows('/rest/v1/species_catalog?select=*')
  const existingByName = new Map<string, JsonRow>()
  for (const row of existingRows) {
    const key = String(row.common_name ?? '').trim().toLocaleLowerCase()
    if (!key) continue
    if (existingByName.has(key)) throw new Error('雲端物種名錄已有重複中文名「' + String(row.common_name) + '」，為避免覆蓋錯誤資料，請先整理雲端名錄再匯入')
    existingByName.set(key, row)
  }
  const importNames = new Set<string>()
  for (const entry of entries) {
    const key = entry.commonName.trim().toLocaleLowerCase()
    if (!key || importNames.has(key)) throw new Error('匯入資料含有空白或重複的物種中文名，雲端名錄未變更')
    importNames.add(key)
  }
  const added = entries.filter(entry => !existingByName.has(entry.commonName.trim().toLocaleLowerCase())).length
  const updated = entries.length - added
  const now = new Date().toISOString()
  const payload = entries.map(entry => {
    const existing = existingByName.get(entry.commonName.trim().toLocaleLowerCase())
    return {
      id: existing ? String(existing.id) : entry.id,
      common_name: entry.commonName.trim(), scientific_name: entry.scientificName || String(existing?.scientific_name ?? ''),
      kingdom: entry.kingdom || String(existing?.kingdom ?? ''), phylum: entry.phylum || String(existing?.phylum ?? ''),
      class_name: entry.className || String(existing?.class_name ?? ''), order_name: entry.orderName || String(existing?.order_name ?? ''),
      family: entry.family || String(existing?.family ?? ''), genus: entry.genus || String(existing?.genus ?? ''),
      species_name: entry.speciesName || String(existing?.species_name ?? ''),
      is_active: entry.isActive, updated_at: now, updated_by: userId,
    }
  })
  const response = await api('/rest/v1/species_catalog?on_conflict=id&select=id,common_name,is_active', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(payload),
  })
  const persisted = await response.json().catch(() => null)
  if (!hasRemoteMutationConfirmation(persisted)) {
    throw new Error('雲端沒有回傳物種名錄更新結果；為避免停用狀態在重新同步後復活，尚未更新本機名錄。')
  }
  const persistedByName = new Map((persisted as JsonRow[]).map(row => [String(row.common_name ?? '').trim().toLocaleLowerCase(), row]))
  for (const entry of entries) {
    const savedRow = persistedByName.get(entry.commonName.trim().toLocaleLowerCase())
    if (!savedRow || Boolean(savedRow.is_active) !== entry.isActive) {
      throw new Error('雲端未確認物種「' + entry.commonName + '」的啟用狀態；請保留目前資料並稍後重試。')
    }
  }
  const saved = entries.map(entry => ({
    ...entry,
    id: String(existingByName.get(entry.commonName.trim().toLocaleLowerCase())?.id ?? entry.id),
    updatedAt: now,
  }))
  return { entries: saved, added, updated }
}

export async function uploadSpeciesCatalogEntries(entries: SpeciesCatalogEntry[]): Promise<SpeciesCatalogEntry[]> {
  return (await uploadSpeciesCatalogEntriesWithSummary(entries)).entries
}

export type ProjectAttendanceGap = {
  project_id: string
  project_name: string
  start_date: string
  end_date: string
  member_user_id: string
  member_nickname: string
}

/** Returns only missing-attendance warnings for cases the current account manages. */
export async function fetchProjectAttendanceGaps(): Promise<ProjectAttendanceGap[]> {
  const response = await api('/rest/v1/rpc/list_project_attendance_gaps', {
    method: 'POST',
    body: '{}',
  })
  return await response.json() as ProjectAttendanceGap[]
}

export type AdminAttendanceEvent = {
  event_id: string
  user_id: string
  account_name: string
  nickname: string
  event_type: 'clock_in' | 'clock_out'
  recorded_at: string
  latitude: number | null
  longitude: number | null
  accuracy_m: number | null
}

/** Reads the complete attendance history through the sysadmin-only RPC. */
export type AdminActivitySequenceItem = {
  item_id: string
  user_id: string
  account_name: string
  nickname: string
  item_type: 'observation' | 'attendance'
  item_label: string
  recorded_at: string
  device_id: string | null
  device_sequence_no: number | null
  deleted_at: string | null
  server_received_at: string | null
}

/** Cross-account sequence audit is restricted by the database to platform administrators. */
export async function fetchActivitySequenceAudit(startDate = '', endDate = '', userId = ''): Promise<AdminActivitySequenceItem[]> {
  const response = await api('/rest/v1/rpc/list_activity_sequence_audit', {
    method: 'POST',
    body: JSON.stringify({ p_start_date: startDate || null, p_end_date: endDate || null, p_user_id: userId || null }),
  })
  return await response.json() as AdminActivitySequenceItem[]
}

export async function deleteCloudAttendanceEvents(startDate: string, endDate: string): Promise<number> {
  if (!startDate || !endDate || startDate > endDate) throw new Error('請選擇有效的開始與結束日期')
  const response = await api('/rest/v1/rpc/delete_attendance_events_by_date', {
    method: 'POST',
    body: JSON.stringify({ p_start_date: startDate, p_end_date: endDate }),
  })
  const result = await response.json() as { deleted_count?: number } | number
  return typeof result === 'number' ? result : Number(result.deleted_count ?? 0)
}

export async function verifyAttendanceEventsCloudBackup(events: AttendanceEvent[], queue: SyncQueueItem[]): Promise<{ safeIds: string[]; blockedCount: number }> {
  const eligible = events.filter(event => event.syncStatus === 'synced')
  const queued = new Set(queue.filter(item => item.entityType === 'attendance_event' && item.status !== 'synced').map(item => item.entityId))
  const safeCandidates = eligible.filter(event => !queued.has(event.id))
  const safeIds: string[] = []
  for (let offset = 0; offset < safeCandidates.length; offset += 100) {
    const ids = safeCandidates.slice(offset, offset + 100).map(event => event.id)
    const filter = encodeURIComponent('(' + ids.join(',') + ')')
    const cloudRows = await rows('/rest/v1/attendance_events?id=in.' + filter + '&select=id')
    const cloudIds = new Set(cloudRows.map(row => String(row.id)))
    safeIds.push(...ids.filter(id => cloudIds.has(id)))
  }
  return { safeIds, blockedCount: events.length - safeIds.length }
}

export async function fetchAllAttendanceEvents(startDate = '', endDate = '', userId = ''): Promise<AdminAttendanceEvent[]> {
  const result: AdminAttendanceEvent[] = []
  let offset = 0
  const limit = 1000
  while (true) {
    const response = await api('/rest/v1/rpc/list_all_attendance_events', {
      method: 'POST',
      body: JSON.stringify({
        p_start_date: startDate || null,
        p_end_date: endDate || null,
        p_user_id: userId || null,
        p_limit: limit,
        p_offset: offset,
      }),
    })
    const batch = await response.json() as AdminAttendanceEvent[]
    result.push(...batch)
    if (batch.length < limit) break
    offset += limit
  }
  return result
}

export type RemoteWorkspace = {
  projects: Project[]
  records: SurveyRecord[]
  attendanceEvents: AttendanceEvent[]
  gpsTracks: GpsTrack[]
  photos: ObservationPhoto[]
  recordHistory: RecordHistory[]
  speciesCatalog: SpeciesCatalogEntry[]
  gpsPointCount: number
  purgedObservationIds: string[]
}
async function downloadPhoto(row: JsonRow): Promise<ObservationPhoto> {
  const objectKey = String(row.object_key ?? '')
  if (!objectKey) throw new Error('雲端照片缺少檔案索引，無法確認照片內容；本次下載已停止')
  let localUri = ''
  {
    const signed = await api('/storage/v1/object/sign/observation-photos/' + objectKey.split('/').map(encodeURIComponent).join('/'), {
      method: 'POST', body: JSON.stringify({ expiresIn: 3600 }),
    })
    const signedBody = await signed.json() as { signedURL?: string }
    if (!signedBody.signedURL) throw new Error('雲端照片下載網址取得失敗')
    {
      const url = signedBody.signedURL.startsWith('http') ? signedBody.signedURL : BASE_URL + '/storage/v1' + signedBody.signedURL
      const response = await fetch(url, { headers: { apikey: ANON_KEY } })
      if (!response.ok) throw new Error('雲端照片下載失敗 (' + response.status + ')')
      const blob = await response.blob()
      if (!blob.type.startsWith('image/')) throw new Error('雲端檔案不是有效照片')
      localUri = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('照片下載讀取失敗'))
        reader.onerror = () => reject(new Error('照片下載讀取失敗'))
        reader.readAsDataURL(blob)
      })
    }
  }
  return { id: String(row.id), observationId: String(row.observation_id), localUri, mimeType: String(row.mime_type ?? 'image/jpeg'), fileSizeBytes: Number(row.file_size_bytes ?? 0), createdAt: String(row.created_at) }
}
async function downloadTrackPoints(trackId: string, existingPointIds: ReadonlySet<string> = new Set()): Promise<number> {
  // Read only the cloud point IDs first. Existing local points are never fetched again.
  const remoteIds = await allRows('/rest/v1/gps_track_points?track_id=eq.' + encodeURIComponent(trackId) + '&select=id&order=sequence_no.asc')
  const missingIds = remoteIds.map(row => String(row.id)).filter(id => !existingPointIds.has(id))
  let downloadedCount = 0
  for (let offset = 0; offset < missingIds.length; offset += 100) {
    const filter = encodeURIComponent('(' + missingIds.slice(offset, offset + 100).join(',') + ')')
    const batch = await allRows('/rest/v1/gps_track_points?track_id=eq.' + encodeURIComponent(trackId) + '&id=in.' + filter + '&select=*&order=sequence_no.asc')
    const mapped: GpsTrackPoint[] = batch.map(p => ({
      id: String(p.id), trackId: String(p.track_id), sequenceNo: Number(p.sequence_no), recordedAt: String(p.recorded_at),
      latitude: Number(p.latitude), longitude: Number(p.longitude),
      altitudeM: p.altitude_m === null ? null : Number(p.altitude_m), accuracyM: p.accuracy_m === null ? null : Number(p.accuracy_m),
      speedMps: p.speed_mps === null ? null : Number(p.speed_mps), headingDegrees: p.heading_degrees === null ? null : Number(p.heading_degrees),
    }))
    if (mapped.length) await appendGpsTrackPoints(mapped, { enqueueSync: false, allowExisting: false })
    downloadedCount += mapped.length
  }
  return downloadedCount
}
export type RemoteProjectData = {
  project: Project
  records: SurveyRecord[]
  photos: ObservationPhoto[]
  recordHistory: RecordHistory[]
  purgedObservationIds: string[]
}

/** Fetch one case and its dependent data only; unrelated cases and global data stay untouched. */
export async function downloadSupabaseProject(projectId: string): Promise<RemoteProjectData> {
  if (!projectId.trim()) throw new Error('案件識別碼不可空白')
  const encodedId = encodeURIComponent(projectId)
  const [projectRows, zoneRows, observationRows, memberRows] = await Promise.all([
    allRows('/rest/v1/projects?id=eq.' + encodedId + '&select=*'),
    allRows('/rest/v1/zones?project_id=eq.' + encodedId + '&select=*&order=sort_order.asc,id.asc'),
    allRows('/rest/v1/observations?project_id=eq.' + encodedId + '&select=*&order=observed_at.asc,id.asc'),
    allRows('/rest/v1/project_members?project_id=eq.' + encodedId + '&removed_at=is.null&select=project_id,user_id,membership_role,user_profiles(nickname)&order=user_id.asc'),
  ])
  if (projectRows.length !== 1) throw new Error('雲端找不到此案件，或目前帳號沒有案件存取權')
  const observationIds = observationRows.map(row => String(row.id))
  const [photoRows, historyRows, purgedRows] = await Promise.all([
    allRowsForObservationIds('observation_photos', observationIds, '*', 'created_at.asc,id.asc'),
    allRowsForObservationIds('observation_history', observationIds, '*', 'changed_at.asc,id.asc'),
    api('/rest/v1/rpc/list_purged_observations', { method: 'POST', body: JSON.stringify({ p_project_ids: [projectId] }) }).then(response => response.json() as Promise<JsonRow[]>),
  ])
  const p = projectRows[0]
  const project: Project = {
    id: String(p.id), name: String(p.name), startDate: String(p.start_date), endDate: String(p.end_date),
    description: String(p.description ?? ''), status: p.status as Project['status'],
    zones: zoneRows.map(z => ({ id: String(z.id), name: String(z.name), sortOrder: Number(z.sort_order ?? 0), remoteId: String(z.id), syncStatus: 'synced' })),
    memberAccounts: memberRows.map(member => ({ userId: String(member.user_id), nickname: String(obj(member.user_profiles).nickname ?? ''), role: String(member.membership_role) as 'owner' | 'admin' | 'member' })),
    members: memberRows.map(member => String(obj(member.user_profiles).nickname ?? '')).filter(Boolean),
    creatorUserId: String(p.creator_user_id), remoteId: String(p.id), syncStatus: 'synced',
    createdAt: String(p.created_at), archivedAt: p.archived_at ? String(p.archived_at) : undefined,
  }
  const records: SurveyRecord[] = observationRows.map(o => ({
    id: String(o.id), projectId: String(o.project_id), zoneId: String(o.zone_id),
    authorUserId: String(o.creator_user_id), authorNicknameSnapshot: String(o.creator_nickname_snapshot ?? ''),
    remoteId: String(o.id), syncStatus: 'synced', species: String(o.species_name_snapshot), count: Number(o.count_value ?? 1),
    latitude: o.latitude === null ? null : Number(o.latitude), longitude: o.longitude === null ? null : Number(o.longitude),
    gpsAccuracyM: o.gps_accuracy_m === null ? null : Number(o.gps_accuracy_m), altitudeM: o.altitude_m === null ? null : Number(o.altitude_m),
    altitudeRange: String(o.altitude_range ?? ''), direction: String(o.direction ?? ''), ...fromObservedAt(o.observed_at),
    habitat: String(o.habitat_value ?? ''), behavior: String(o.behavior_value ?? ''), notes: String(o.notes ?? ''),
    createdAt: String(o.created_at), updatedAt: String(o.updated_at), deviceId: o.device_id ? String(o.device_id) : undefined, deviceSequenceNo: o.device_sequence_no === null || o.device_sequence_no === undefined ? undefined : Number(o.device_sequence_no), deletedAt: o.deleted_at ? String(o.deleted_at) : undefined,
  }))
  const photos: ObservationPhoto[] = []
  for (let index = 0; index < photoRows.length; index += 5) {
    photos.push(...await Promise.all(photoRows.slice(index, index + 5).map(downloadPhoto)))
  }
  const recordHistory: RecordHistory[] = historyRows.map(row => ({
    id: String(row.id), recordId: String(row.observation_id), changedAt: String(row.changed_at),
    before: obj(row.before_json) as unknown as RecordHistory['before'],
    after: obj(row.after_json) as unknown as RecordHistory['after'],
  }))
  return { project, records, photos, recordHistory, purgedObservationIds: purgedRows.map(row => String(row.observation_id)) }
}

/** A synced case can only be deleted when the cloud confirms it has no observations,
 * including soft-deleted rows retained for history.
 */
export async function verifyProjectHasNoCloudObservations(projectId: string): Promise<void> {
  const encodedId = encodeURIComponent(projectId)
  const [projectRows, observationRows] = await Promise.all([
    rows('/rest/v1/projects?id=eq.' + encodedId + '&select=id&limit=1'),
    rows('/rest/v1/observations?project_id=eq.' + encodedId + '&select=id&limit=1'),
  ])
  if (projectRows.length !== 1) throw new Error('無法確認雲端案件仍存在或目前帳號沒有刪除權限；為保護資料，已取消刪除。')
  if (observationRows.length) throw new Error('雲端仍保留此案件的調查紀錄（包含已刪除紀錄），不可刪除案件。')
}

/** A zone can only be deleted when the cloud confirms it has no observations,
 * including soft-deleted rows retained for history. This also protects cases
 * whose historical records have been released from the current device.
 */
export async function verifyZoneHasNoCloudObservations(zoneId: string): Promise<void> {
  if (!zoneId.trim()) throw new Error('分區識別碼不可空白；為保護資料，已取消刪除。')
  const encodedId = encodeURIComponent(zoneId)
  const [zoneRows, observationRows] = await Promise.all([
    rows('/rest/v1/zones?id=eq.' + encodedId + '&select=id&limit=1'),
    rows('/rest/v1/observations?zone_id=eq.' + encodedId + '&select=id&limit=1'),
  ])
  if (zoneRows.length !== 1) throw new Error('無法確認雲端分區仍存在或目前帳號沒有存取權；為保護資料，已取消刪除。')
  if (observationRows.length) throw new Error('雲端仍保留此分區的調查紀錄（包含已刪除紀錄），不可刪除分區。')
}

export type ProjectBackupVerification = {
  safe: boolean
  reasons: string[]
  localRecords: number
  localPhotos: number
  localHistory: number
}

/** Verify every locally retained case row has a cloud copy before allowing local release. */
export async function verifyProjectCloudBackup(
  project: Project,
  data: AppData,
  queue: SyncQueueItem[],
): Promise<ProjectBackupVerification> {
  const allLocalRecords = data.records.filter(record => record.projectId === project.id)
  // A record created and deleted before its first cloud upload has no remote row
  // by design. Do not misclassify that local tombstone as a failed cloud backup.
  const records = allLocalRecords.filter(record => !isUnpublishedLocalTombstone(record))
  const recordIds = new Set(records.map(record => record.id))
  const photos = data.photos.filter(photo => recordIds.has(photo.observationId))
  const photoIds = new Set(photos.map(photo => photo.id))
  const history = data.recordHistory.filter(item => recordIds.has(item.recordId))
  const historyIds = new Set(history.map(item => item.id))
  const zones = project.zones
  const reasons = getProjectReleaseBlockers(project, data, queue)
  if (reasons.length) return { safe: false, reasons, localRecords: allLocalRecords.length, localPhotos: data.photos.filter(photo => allLocalRecords.some(record => record.id === photo.observationId)).length, localHistory: data.recordHistory.filter(item => allLocalRecords.some(record => record.id === item.recordId)).length }

  const encodedId = encodeURIComponent(project.id)
  const [projectRows, cloudZones, cloudRecords] = await Promise.all([
    rows('/rest/v1/projects?id=eq.' + encodedId + '&select=id'),
    allRows('/rest/v1/zones?project_id=eq.' + encodedId + '&select=id'),
    allRows('/rest/v1/observations?project_id=eq.' + encodedId + '&select=id'),
  ])
  if (projectRows.length !== 1) reasons.push('雲端無法確認案件仍存在或目前帳號已無存取權')
  const cloudZoneIds = new Set(cloudZones.map(row => String(row.id)))
  if (zones.some(zone => !cloudZoneIds.has(zone.id))) reasons.push('部分分區尚未完整保存到雲端')
  const cloudRecordIds = new Set(cloudRecords.map(row => String(row.id)))
  const missingCloudRecords = records.filter(record => !cloudRecordIds.has(record.id))
  if (missingCloudRecords.length) {
    const details = missingCloudRecords.slice(0, 5).map(record => `${record.species || '未命名'} [id=${record.id}; remoteId=${record.remoteId ?? '無'}; deletedAt=${record.deletedAt ?? '無'}; syncStatus=${record.syncStatus ?? '未標記'}]`).join('；')
    reasons.push(`部分調查紀錄尚未完整保存到雲端（本機缺少雲端對應 ${missingCloudRecords.length} 筆：${details}${missingCloudRecords.length > 5 ? '；其餘略' : ''}）`)
  }
  if (records.length) {
    const ids = [...recordIds]
    const [cloudPhotos, cloudHistory] = await Promise.all([
      photoIds.size ? allRowsForObservationIds('observation_photos', ids, 'id,object_key') : Promise.resolve([]),
      historyIds.size ? allRowsForObservationIds('observation_history', ids, 'id') : Promise.resolve([]),
    ])
    const cloudPhotoById = new Map(cloudPhotos.map(row => [String(row.id), row]))
    const cloudHistoryIds = new Set(cloudHistory.map(row => String(row.id)))
    if (photos.some(photo => !cloudPhotoById.has(photo.id))) reasons.push('部分照片資料尚未確認保存到雲端')
    if (history.some(item => !cloudHistoryIds.has(item.id))) reasons.push('部分紀錄修改歷史尚未保存到雲端')
    const photoRowsToVerify = photos.map(photo => cloudPhotoById.get(photo.id)).filter((row): row is JsonRow => !!row)
    for (let index = 0; index < photoRowsToVerify.length; index += 5) {
      await Promise.all(photoRowsToVerify.slice(index, index + 5).map(async row => {
        const objectKey = String(row.object_key ?? '')
        if (!objectKey) throw new Error('雲端照片缺少檔案索引，為避免遺失照片，本機資料未釋放')
        const signed = await api('/storage/v1/object/sign/observation-photos/' + objectKey.split('/').map(encodeURIComponent).join('/'), {
          method: 'POST', body: JSON.stringify({ expiresIn: 60 }),
        })
        const signedBody = await signed.json() as { signedURL?: string }
        if (!signedBody.signedURL) throw new Error('雲端照片檔案尚無法確認，為避免遺失照片，本機資料未釋放')
        const signedUrl = signedBody.signedURL.startsWith('http') ? signedBody.signedURL : BASE_URL + '/storage/v1' + signedBody.signedURL
        const head = await fetch(signedUrl, { method: 'HEAD', headers: { apikey: ANON_KEY } })
        if (!head.ok) throw new Error('雲端照片檔案無法讀取，為避免遺失照片，本機資料未釋放')
      }))
    }
  }
  return { safe: reasons.length === 0, reasons, localRecords: allLocalRecords.length, localPhotos: data.photos.filter(photo => allLocalRecords.some(record => record.id === photo.observationId)).length, localHistory: data.recordHistory.filter(item => allLocalRecords.some(record => record.id === item.recordId)).length }
}

export type GpsTrackBackupVerification = { safe: boolean; reasons: string[]; localPoints: number }

/** Verify local GPS points against cloud before allowing their local release. */
export async function verifyGpsTrackCloudBackup(track: GpsTrack, queue: SyncQueueItem[]): Promise<GpsTrackBackupVerification> {
  const counts = await loadGpsTrackPointCounts()
  const localPoints = counts.get(track.id) ?? 0
  const reasons = getGpsTrackReleaseBlockers(track, queue, localPoints)
  if (reasons.length) return { safe: false, reasons, localPoints }

  const encodedId = encodeURIComponent(track.id)
  const remoteTracks = await rows('/rest/v1/gps_tracks?id=eq.' + encodedId + '&select=id')
  if (remoteTracks.length !== 1) reasons.push('雲端找不到這條軌跡，或目前帳號沒有存取權')
  if (!reasons.length) {
    let afterSequenceNo = -1
    let afterPointId = ''
    let verifiedCount = 0
    while (verifiedCount < localPoints) {
      const page = await loadGpsTrackPointsAfter(track.id, afterSequenceNo, 500, afterPointId)
      if (!page.length) { reasons.push('本機 GPS 座標讀取不完整，已停止釋放'); break }
      for (let offset = 0; offset < page.length; offset += 100) {
        const ids = page.slice(offset, offset + 100).map(point => point.id)
        const filter = encodeURIComponent('(' + ids.join(',') + ')')
        const cloudRows = await rows('/rest/v1/gps_track_points?track_id=eq.' + encodedId + '&id=in.' + filter + '&select=id')
        const cloudIds = new Set(cloudRows.map(row => String(row.id)))
        if (ids.some(id => !cloudIds.has(id))) reasons.push('部分 GPS 座標尚未完整保存到雲端')
      }
      if (reasons.length) break
      verifiedCount += page.length
      afterSequenceNo = page[page.length - 1].sequenceNo
      afterPointId = page[page.length - 1].id
    }
    if (!reasons.length && verifiedCount !== localPoints) reasons.push('GPS 座標數量在檢查期間發生變化，請重新檢查')
  }
  return { safe: reasons.length === 0, reasons, localPoints }
}

/** Download one GPS track and its point pages without downloading unrelated tracks. */
export async function downloadSupabaseTrack(trackId: string): Promise<{ track: GpsTrack; pointCount: number }> {
  const remoteRows = await rows('/rest/v1/gps_tracks?id=eq.' + encodeURIComponent(trackId) + '&select=*&limit=1')
  if (remoteRows.length !== 1) throw new Error('雲端找不到這條 GPS 軌跡，或目前帳號沒有存取權')
  const row = remoteRows[0]
  const track: GpsTrack = {
    id: String(row.id), name: String(row.name), startedAt: String(row.started_at), endedAt: row.ended_at ? String(row.ended_at) : null,
    status: row.status as GpsTrack['status'], remoteId: String(row.id), syncStatus: 'synced', localPointsReleased: false,
    createdAt: String(row.created_at), updatedAt: String(row.updated_at), deletedAt: row.deleted_at ? String(row.deleted_at) : undefined,
  }
  const local = await loadAppData({ includeGpsTrackPoints: false })
  if (!local.gpsTracks.some(item => item.id === track.id)) {
    await saveAppData({ ...local, gpsTracks: [...local.gpsTracks, track] }, { preserveGpsPoints: true, skipSyncQueue: true })
  }
  const pointCount = await downloadTrackPoints(track.id)
  return { track, pointCount }
}

export async function downloadSupabaseWorkspace(excludedProjectIds: string[] = [], excludedTrackIds: string[] = [], existingPhotoIds: string[] = [], existingGpsPointIdsByTrack: Record<string, string[]> = {}, existingRecordVersionsById: Record<string, { updatedAt: string; deletedAt?: string }> = {}, excludedAttendanceIds: string[] = []): Promise<RemoteWorkspace> {
  const excludedIds = [...new Set(excludedProjectIds.filter(Boolean))]
  const exclusion = excludedIds.length ? '&project_id=not.in.' + encodeURIComponent('(' + excludedIds.join(',') + ')') : ''
  const excludedTracks = [...new Set(excludedTrackIds.filter(Boolean))]
  const trackExclusion = excludedTracks.length ? '&id=not.in.' + encodeURIComponent('(' + excludedTracks.join(',') + ')') : ''
  const excludedAttendance = [...new Set(excludedAttendanceIds.filter(Boolean))]
  const attendanceExclusion = excludedAttendance.length ? '&id=not.in.' + encodeURIComponent('(' + excludedAttendance.join(',') + ')') : ''
  const [projectRows, zoneRows, observationRows, trackRows, attendanceRows, memberRows, speciesRows, purgedRows] = await Promise.all([
    allRows('/rest/v1/projects?select=*&order=created_at.asc'),
    allRows('/rest/v1/zones?select=*&order=project_id.asc,sort_order.asc,id.asc'),
    allRows('/rest/v1/observations?select=id,updated_at,deleted_at,project_id&order=observed_at.asc,id.asc' + exclusion),
    allRows('/rest/v1/gps_tracks?select=*&order=started_at.asc,id.asc' + trackExclusion),
    allRows('/rest/v1/attendance_events?select=*&order=recorded_at.asc,id.asc' + attendanceExclusion),
    allRows('/rest/v1/project_members?removed_at=is.null&select=project_id,user_id,membership_role,user_profiles(nickname)&order=project_id.asc,user_id.asc'),
    allRows('/rest/v1/species_catalog?select=*&order=class_name.asc,order_name.asc,family.asc,common_name.asc'),
    api('/rest/v1/rpc/list_purged_observations', { method: 'POST', body: JSON.stringify({ p_project_ids: null }) }).then(response => response.json() as Promise<JsonRow[]>),
  ])
  const observationMetaRows = observationRows
  const observationIds = observationMetaRows.map(row => String(row.id))
  // Existing unchanged observations need only a lightweight version check; fetch full fields only for new or changed records.
  const changedObservationIds = observationMetaRows
    .filter(row => {
      const local = existingRecordVersionsById[String(row.id)]
      return !local || local.updatedAt !== String(row.updated_at) || (local.deletedAt ?? null) !== (row.deleted_at ? String(row.deleted_at) : null)
    })
    .map(row => String(row.id))
  const changedObservationRows: JsonRow[] = []
  for (let offset = 0; offset < changedObservationIds.length; offset += 100) {
    const filter = encodeURIComponent('(' + changedObservationIds.slice(offset, offset + 100).join(',') + ')')
    changedObservationRows.push(...await allRows('/rest/v1/observations?select=*&id=in.' + filter + '&order=observed_at.asc,id.asc' + exclusion))
  }
  const photoRows: JsonRow[] = []
  const historyRows: JsonRow[] = []
  for (let offset = 0; offset < observationIds.length; offset += 100) {
    const ids = observationIds.slice(offset, offset + 100)
    const filter = encodeURIComponent('(' + ids.join(',') + ')')
    const [photoBatch, historyBatch] = await Promise.all([
      allRows('/rest/v1/observation_photos?select=*&order=created_at.asc,id.asc&observation_id=in.' + filter),
      allRows('/rest/v1/observation_history?select=*&order=changed_at.asc,id.asc&observation_id=in.' + filter),
    ])
    photoRows.push(...photoBatch)
    historyRows.push(...historyBatch)
  }
  const projects: Project[] = projectRows.map(p => ({
    id: String(p.id), name: String(p.name), startDate: String(p.start_date), endDate: String(p.end_date),
    description: String(p.description ?? ''), status: p.status as Project['status'], zones: zoneRows.filter(z => z.project_id === p.id).map(z => ({ id: String(z.id), name: String(z.name), sortOrder: Number(z.sort_order ?? 0), remoteId: String(z.id), syncStatus: 'synced' as const })),
    memberAccounts: memberRows.filter(member => member.project_id === p.id).map(member => ({ userId: String(member.user_id), nickname: String(obj(member.user_profiles).nickname ?? ''), role: String(member.membership_role) as 'owner' | 'admin' | 'member' })),
    members: memberRows.filter(member => member.project_id === p.id).map(member => String(obj(member.user_profiles).nickname ?? '')).filter(Boolean), creatorUserId: String(p.creator_user_id), remoteId: String(p.id), syncStatus: 'synced',
    createdAt: String(p.created_at), archivedAt: p.archived_at ? String(p.archived_at) : undefined,
  }))
  const records: SurveyRecord[] = changedObservationRows.map(o => ({
    id: String(o.id), projectId: String(o.project_id), zoneId: String(o.zone_id),
    authorUserId: String(o.creator_user_id), authorNicknameSnapshot: String(o.creator_nickname_snapshot ?? ''),
    remoteId: String(o.id), syncStatus: 'synced', species: String(o.species_name_snapshot), count: Number(o.count_value ?? 1),
    latitude: o.latitude === null ? null : Number(o.latitude), longitude: o.longitude === null ? null : Number(o.longitude),
    gpsAccuracyM: o.gps_accuracy_m === null ? null : Number(o.gps_accuracy_m), altitudeM: o.altitude_m === null ? null : Number(o.altitude_m), altitudeRange: String(o.altitude_range ?? ''),
    direction: String(o.direction ?? ''), ...fromObservedAt(o.observed_at), habitat: String(o.habitat_value ?? ''),
    behavior: String(o.behavior_value ?? ''), notes: String(o.notes ?? ''), createdAt: String(o.created_at), updatedAt: String(o.updated_at),
    deletedAt: o.deleted_at ? String(o.deleted_at) : undefined,
  }))
  const gpsTracks: GpsTrack[] = trackRows.map(t => ({ id: String(t.id), name: String(t.name), startedAt: String(t.started_at), endedAt: t.ended_at ? String(t.ended_at) : null, status: t.status as GpsTrack['status'], remoteId: String(t.id), syncStatus: 'synced', localPointsReleased: false, createdAt: String(t.created_at), updatedAt: String(t.updated_at), deletedAt: t.deleted_at ? String(t.deleted_at) : undefined }))
  // Parent GPS track rows must exist locally before point pages are inserted
  // because the native SQLite GPS point table enforces a foreign key.
  const localWorkspace = await loadAppData({ includeGpsTrackPoints: false })
  const localTrackIds = new Set(localWorkspace.gpsTracks.map(track => track.id))
  const newRemoteTracks = gpsTracks.filter(track => !localTrackIds.has(track.id))
  if (newRemoteTracks.length) {
    await saveAppData({
      ...localWorkspace,
      gpsTracks: [...localWorkspace.gpsTracks, ...newRemoteTracks],
    }, { preserveGpsPoints: true, skipSyncQueue: true })
  }
  const attendanceEvents: AttendanceEvent[] = attendanceRows.map(a => ({ id: String(a.id), deviceId: a.device_id ? String(a.device_id) : undefined, deviceSequenceNo: a.device_sequence_no === null || a.device_sequence_no === undefined ? undefined : Number(a.device_sequence_no), eventType: a.event_type as AttendanceEvent['eventType'], recordedAt: String(a.recorded_at), latitude: a.latitude === null ? null : Number(a.latitude), longitude: a.longitude === null ? null : Number(a.longitude), accuracyM: a.accuracy_m === null ? null : Number(a.accuracy_m), syncStatus: 'synced' }))
  const recordHistory: RecordHistory[] = historyRows.map(row => ({
    id: String(row.id), recordId: String(row.observation_id), changedAt: String(row.changed_at),
    before: obj(row.before_json) as unknown as RecordHistory['before'],
    after: obj(row.after_json) as unknown as RecordHistory['after'],
  }))
  const existingPhotoIdSet = new Set(existingPhotoIds)
  const missingPhotoRows = photoRows.filter(row => !existingPhotoIdSet.has(String(row.id)))
  const photos: ObservationPhoto[] = []
  for (let index = 0; index < missingPhotoRows.length; index += 5) {
    photos.push(...await Promise.all(missingPhotoRows.slice(index, index + 5).map(downloadPhoto)))
  }
  let gpsPointCount = 0
  for (const track of trackRows) {
    // Deleted tracks keep their cloud tombstone; their old points must not be restored.
    if (track.deleted_at || track.status === 'deleted') continue
    const existingIds = new Set(existingGpsPointIdsByTrack[String(track.id)] ?? [])
    gpsPointCount += await downloadTrackPoints(String(track.id), existingIds)
  }
  const speciesCatalog: SpeciesCatalogEntry[] = speciesRows.map(row => ({
    id: String(row.id), commonName: String(row.common_name), scientificName: String(row.scientific_name ?? ''),
    kingdom: String(row.kingdom ?? ''), phylum: String(row.phylum ?? ''), className: String(row.class_name ?? ''),
    orderName: String(row.order_name ?? ''), family: String(row.family ?? ''), genus: String(row.genus ?? ''),
    speciesName: String(row.species_name ?? ''), isActive: row.is_active !== false, updatedAt: String(row.updated_at),
  }))
  return { projects, records, attendanceEvents, gpsTracks, photos, recordHistory, speciesCatalog, gpsPointCount, purgedObservationIds: purgedRows.map(row => String(row.observation_id)) }
}
