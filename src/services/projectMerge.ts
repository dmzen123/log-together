import type { AppData, Project, SurveyRecord, ObservationPhoto, RecordHistory } from './storage'

export type DownloadableZone = { id: string; [key: string]: unknown }
export type DownloadableProject = {
  id: string
  zones: DownloadableZone[]
  memberAccounts?: unknown[]
  members?: string[]
  [key: string]: unknown
}

/**
 * Merge one cloud project into the local workspace.
 * Cloud membership is authoritative (including an empty list) so removed
 * members cannot retain stale local access. Pending local project/zone edits
 * remain intact until their queued upload is resolved.
 */
export function mergeDownloadedProject<T extends DownloadableProject>(
  local: T,
  cloud: T,
  pendingKeys: ReadonlySet<string>,
): T {
  const base = pendingKeys.has('project:' + local.id)
    ? local
    : { ...local, ...cloud }

  const localZoneIds = new Set(local.zones.map(zone => zone.id))
  const zones = local.zones.flatMap(zone => {
    const remoteZone = cloud.zones.find(candidate => candidate.id === zone.id)
    if (remoteZone) return [pendingKeys.has('zone:' + zone.id) ? zone : remoteZone]
    return pendingKeys.has('zone:' + zone.id) ? [zone] : []
  })
  for (const zone of cloud.zones) {
    // A zone absent locally but present in the pending queue is a local delete.
    // Do not resurrect it from the cloud before that delete has been uploaded.
    if (!localZoneIds.has(zone.id) && !pendingKeys.has('zone:' + zone.id)) zones.push(zone)
  }

  return {
    ...base,
    zones,
    // Do not use truthiness/length as a fallback: an empty cloud roster is
    // still authoritative and must clear stale local membership information.
    memberAccounts: cloud.memberAccounts ?? [],
    members: cloud.members ?? [],
  }
}


/** Hide a previously synced case when it disappears from the authenticated cloud workspace. */
export function revokeDownloadedProjectAccess<T extends DownloadableProject & {
  remoteId?: string
  syncStatus?: string
  accessRevoked?: boolean
}>(local: T, hasSyncedBefore: boolean): T {
  if (!hasSyncedBefore) return local
  return { ...local, accessRevoked: true, memberAccounts: [], members: [] }
}


/** Do not resurrect a locally deleted cloud case during a download merge. */
export function shouldAppendDownloadedProject(
  projectId: string,
  localProjectIds: ReadonlySet<string>,
  pendingKeys: ReadonlySet<string>,
): boolean {
  return !localProjectIds.has(projectId) && !pendingKeys.has('project:' + projectId)
}

/**
 * Merge a downloaded case into the latest committed local workspace.
 * Only the selected case is replaced; unrelated case edits remain untouched.
 * Pending local entities win over cloud rows, including local creates absent
 * from the remote snapshot.
 */
export function mergeDownloadedCaseData(
  localData: AppData,
  projectId: string,
  cloud: { project: Project; records: SurveyRecord[]; photos: ObservationPhoto[]; recordHistory: RecordHistory[] },
  pendingKeys: ReadonlySet<string>,
): AppData {
  const currentProject = localData.projects.find(item => item.id === projectId)
  if (!currentProject) throw new Error('找不到本機案件資料')
  const project = {
    ...mergeDownloadedProject(currentProject, cloud.project, pendingKeys),
    accessRevoked: false,
    localDataReleased: false,
  }
  const localRecords = localData.records.filter(record => record.projectId === projectId)
  const localRecordById = new Map(localRecords.map(record => [record.id, record]))
  const remoteRecordIds = new Set(cloud.records.map(record => record.id))
  const records = cloud.records.map(record =>
    pendingKeys.has('observation:' + record.id) ? localRecordById.get(record.id) ?? record : record,
  )
  for (const record of localRecords) {
    if (!remoteRecordIds.has(record.id) && pendingKeys.has('observation:' + record.id)) records.push(record)
  }

  const allRecordIds = new Set([...localRecords.map(record => record.id), ...cloud.records.map(record => record.id)])
  const localPhotos = localData.photos.filter(photo => allRecordIds.has(photo.observationId))
  const localPhotoById = new Map(localPhotos.map(photo => [photo.id, photo]))
  const photos = cloud.photos.map(photo =>
    pendingKeys.has('photo:' + photo.id) ? localPhotoById.get(photo.id) ?? photo : photo,
  )
  for (const photo of localPhotos) {
    if (!cloud.photos.some(remote => remote.id === photo.id) && pendingKeys.has('photo:' + photo.id)) photos.push(photo)
  }

  const localHistory = localData.recordHistory.filter(item => allRecordIds.has(item.recordId))
  const localHistoryById = new Map(localHistory.map(item => [item.id, item]))
  const recordHistory = cloud.recordHistory.map(item =>
    pendingKeys.has('observation_history:' + item.id) ? localHistoryById.get(item.id) ?? item : item,
  )
  for (const item of localHistory) {
    if (!cloud.recordHistory.some(remote => remote.id === item.id) && pendingKeys.has('observation_history:' + item.id)) recordHistory.push(item)
  }

  return {
    ...localData,
    projects: localData.projects.map(item => item.id === projectId ? project : item),
    records: [...localData.records.filter(record => record.projectId !== projectId), ...records],
    photos: [...localData.photos.filter(photo => !allRecordIds.has(photo.observationId)), ...photos],
    recordHistory: [...localData.recordHistory.filter(item => !allRecordIds.has(item.recordId)), ...recordHistory],
  }
}
