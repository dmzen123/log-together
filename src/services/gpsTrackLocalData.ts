import type { AppData, GpsTrack, SyncQueueItem } from './storage'

/** Persist this marker before paging a cloud download so interrupted partial downloads remain resumable. */
export function markGpsTrackDownloadPending(data: AppData, track: GpsTrack): AppData {
  const pendingTrack = { ...track, localPointsReleased: true }
  const exists = data.gpsTracks.some(item => item.id === track.id)
  return {
    ...data,
    gpsTracks: exists
      ? data.gpsTracks.map(item => item.id === track.id ? pendingTrack : item)
      : [...data.gpsTracks, pendingTrack],
  }
}

export function getGpsTrackReleaseBlockers(track: GpsTrack, queue: SyncQueueItem[], localPointCount: number): string[] {
  const blockers: string[] = []
  if (track.status !== 'completed') blockers.push('只有已完成的 GPS 軌跡可以釋放座標')
  if (track.localPointsReleased) blockers.push('這條軌跡的本機座標已經釋放')
  if (!localPointCount) blockers.push('本機沒有可釋放的 GPS 座標')
  const relatedQueue = queue.filter(item => item.entityType === 'gps_track' && item.entityId === track.id)
  if (relatedQueue.some(item => item.status !== 'synced')) blockers.push('這條軌跡仍有待同步、失敗或衝突項目')
  const hasSyncedQueue = relatedQueue.some(item => item.status === 'synced')
  if (!track.remoteId && track.syncStatus !== 'synced' && !hasSyncedQueue) blockers.push('軌跡尚未確認同步完成')
  return blockers
}
