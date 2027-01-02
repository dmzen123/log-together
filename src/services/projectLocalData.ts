import type { AppData, Project, Zone, SyncQueueItem } from './storage'
import { isDeletedRecordExpired } from './deletedRecordRetention.ts'

/** A soft-deleted record that was never uploaded has no cloud row to back up.
 * It is a local-only tombstone, not a missing cloud copy; related local-only
 * attachments/history are released with the case after all actual queue work is clear.
 */
export function isUnpublishedLocalTombstone(record: { deletedAt?: string; remoteId?: string; syncStatus?: string }, now = Date.now()): boolean {
  // Preserve the normal 1-hour recovery window even though no cloud row exists.
  return Boolean(record.deletedAt && isDeletedRecordExpired(record.deletedAt, now) && !record.remoteId && record.syncStatus === 'local')
}

/** A zone may carry its own cloud identity even when its parent case cache is stale. */
export function requiresCloudZoneDeletionVerification(project: Project, zone: Zone): boolean {
  return Boolean(project.remoteId || project.syncStatus === 'synced' || zone.remoteId || zone.syncStatus === 'synced')
}

export type ProjectLocalDataCounts = {
  records: number
  photos: number
  history: number
}

export function countProjectLocalData(data: AppData, projectId: string): ProjectLocalDataCounts {
  const recordIds = new Set(data.records.filter(record => record.projectId === projectId).map(record => record.id))
  return {
    records: recordIds.size,
    photos: data.photos.filter(photo => recordIds.has(photo.observationId)).length,
    history: data.recordHistory.filter(item => recordIds.has(item.recordId)).length,
  }
}

/** Pure local-only removal. It intentionally leaves the cloud case shell, zones, GPS and attendance untouched. */
export function removeProjectSurveyDataLocally(data: AppData, projectId: string): AppData {
  const recordIds = new Set(data.records.filter(record => record.projectId === projectId).map(record => record.id))
  return {
    ...data,
    records: data.records.filter(record => record.projectId !== projectId),
    photos: data.photos.filter(photo => !recordIds.has(photo.observationId)),
    recordHistory: data.recordHistory.filter(item => !recordIds.has(item.recordId)),
  }
}

/** Local preconditions shared by the UI and cloud verification workflow. */
export function getProjectReleaseBlockers(project: Project, data: AppData, queue: SyncQueueItem[]): string[] {
  const blockers: string[] = []
  if (!project.remoteId || project.remoteId !== project.id || project.syncStatus !== 'synced') blockers.push('案件本身尚未確認同步完成')
  if (project.status !== '已完成') blockers.push('只有已完成案件可以釋放本機資料')
  const counts = countProjectLocalData(data, project.id)
  const recordIds = new Set(data.records.filter(record => record.projectId === project.id).map(record => record.id))
  const photoIds = new Set(data.photos.filter(photo => recordIds.has(photo.observationId)).map(photo => photo.id))
  const historyIds = new Set(data.recordHistory.filter(item => recordIds.has(item.recordId)).map(item => item.id))
  const zoneIds = new Set(project.zones.map(zone => zone.id))
  const queuedObservationIds = new Set(queue.filter(item => {
    if (item.status === 'synced' || item.entityType !== 'observation') return false
    const payload = item.payload && typeof item.payload === 'object' ? item.payload as Record<string, unknown> : {}
    return payload.projectId === project.id
  }).map(item => item.entityId))
  const belongsToProject = (recordId: unknown) => typeof recordId === 'string' && (recordIds.has(recordId) || queuedObservationIds.has(recordId))
  const hasPending = queue.some(item => {
    if (item.status === 'synced') return false
    const payload = item.payload && typeof item.payload === 'object' ? item.payload as Record<string, unknown> : {}
    if (item.entityType === 'project') return item.entityId === project.id
    if (item.entityType === 'zone') return zoneIds.has(item.entityId) || payload.projectId === project.id
    if (item.entityType === 'observation') return recordIds.has(item.entityId) || payload.projectId === project.id
    if (item.entityType === 'photo') return photoIds.has(item.entityId) || belongsToProject(payload.observationId)
    if (item.entityType === 'observation_history') return historyIds.has(item.entityId) || belongsToProject(payload.recordId)
    return false
  })
  if (hasPending) blockers.push('此案件仍有待同步、失敗或衝突項目')
  if (!counts.records && !counts.photos && !counts.history) blockers.push('此案件目前沒有可釋放的本機歷史資料')
  return blockers
}


/** A new local observation means this case is no longer an empty local cache. */
export function markProjectDataPresent(data: AppData, projectId: string): AppData {
  return {
    ...data,
    projects: data.projects.map(project => project.id === projectId ? { ...project, localDataReleased: false } : project),
  }
}
