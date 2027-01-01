import type { AppData } from './storage'

export const DELETED_RECORD_RETENTION_MS = 24 * 60 * 60 * 1000

export function isDeletedRecordExpired(deletedAt: string | undefined, now = Date.now()): boolean {
  if (!deletedAt) return false
  const deletedTime = new Date(deletedAt).getTime()
  return Number.isFinite(deletedTime) && deletedTime <= now - DELETED_RECORD_RETENTION_MS
}

/**
 * Purge expired soft-deleted observations and their local attachments/history.
 * Sync tombstones are deliberately stored separately in the sync queue and are
 * not removed here, so an offline delete can still reach the cloud later.
 */
export function purgeExpiredDeletedRecords(data: AppData, now = Date.now()): AppData {
  const records = data.records.filter(record => !isDeletedRecordExpired(record.deletedAt, now))
  if (records.length === data.records.length) return data
  const retainedIds = new Set(records.map(record => record.id))
  return {
    ...data,
    records,
    photos: data.photos.filter(photo => retainedIds.has(photo.observationId)),
    recordHistory: data.recordHistory.filter(item => retainedIds.has(item.recordId)),
  }
}
