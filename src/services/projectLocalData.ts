import type { AppData, Project, SyncQueueItem } from './storage'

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
  const hasPending = queue.some(item => {
    if (item.status === 'synced') return false
    if (item.entityType === 'project') return item.entityId === project.id
    if (item.entityType === 'zone') return zoneIds.has(item.entityId)
    if (item.entityType === 'observation') return recordIds.has(item.entityId)
    if (item.entityType === 'photo') {
      const payload = item.payload && typeof item.payload === 'object' ? item.payload as Record<string, unknown> : {}
      return photoIds.has(item.entityId) || (typeof payload.observationId === 'string' && recordIds.has(payload.observationId))
    }
    if (item.entityType === 'observation_history') {
      const payload = item.payload && typeof item.payload === 'object' ? item.payload as Record<string, unknown> : {}
      return historyIds.has(item.entityId) || (typeof payload.recordId === 'string' && recordIds.has(payload.recordId))
    }
    return false
  })
  if (hasPending) blockers.push('此案件仍有待同步、失敗或衝突項目')
  if (!counts.records && !counts.photos && !counts.history) blockers.push('此案件目前沒有可釋放的本機歷史資料')
  return blockers
}
