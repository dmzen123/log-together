import {
  getDueSyncQueueItems,
  markSyncQueueItemFailed,
  markSyncQueueItemConflicted,
  markSyncQueueItemSynced,
  markSyncQueueItemUploading,
  recordSyncConflict,
} from './storage'
import type { SyncQueueItem } from './storage'

export { mergeThreeWay } from './merge'
export type { SyncFieldConflict, ThreeWayMergeResult } from './merge'
import type { SyncFieldConflict } from './merge'

export type SyncPushResult =
  | { status: 'accepted'; remoteId?: string; serverUpdatedAt?: string }
  | { status: 'conflict'; conflicts: SyncFieldConflict[] }

export type SyncTransport = {
  push(item: SyncQueueItem): Promise<SyncPushResult>
}

export type ManualSyncResult = {
  attempted: number
  uploaded: number
  conflicted: number
  failed: number
}

/**
 * Executes a bounded, sequential upload batch against an injected transport.
 * The app deliberately supplies no transport until its dedicated cloud project
 * is configured. Sequential processing plus idempotency keys makes retries safe.
 */
export async function runManualSync(
  transport: SyncTransport,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<ManualSyncResult> {
  const result: ManualSyncResult = { attempted: 0, uploaded: 0, conflicted: 0, failed: 0 }
  const maxBatches = Math.max(1, Math.min(100, options.maxBatches ?? 100))
  for (let batchNo = 0; batchNo < maxBatches; batchNo += 1) {
    const batch = (await getDueSyncQueueItems(options.batchSize ?? 25)).sort((a, b) => {
      const order: Record<string, number> = { project: 0, zone: 1, observation: 2, observation_history: 3, photo: 4, attendance_event: 5, gps_track: 6 }
      const aRank = order[a.entityType] ?? 99, bRank = order[b.entityType] ?? 99
      const aOrder = a.operation === 'delete' ? 99 - aRank : aRank
      const bOrder = b.operation === 'delete' ? 99 - bRank : bRank
      return aOrder - bOrder || a.createdAt.localeCompare(b.createdAt)
    })
    if (!batch.length) break
    for (const item of batch) {
      result.attempted += 1
      try {
        await markSyncQueueItemUploading(item.id)
        const response = await transport.push(item)
        if (response.status === 'accepted') {
          await markSyncQueueItemSynced(item.id)
          result.uploaded += 1
          continue
        }
        for (const conflict of response.conflicts) {
          await recordSyncConflict({
            entityType: item.entityType,
            entityId: item.entityId,
            fieldName: conflict.fieldName,
            localValue: conflict.localValue,
            remoteValue: conflict.remoteValue,
            localUpdatedAt: conflict.localUpdatedAt,
            remoteUpdatedAt: conflict.remoteUpdatedAt,
          })
        }
        await markSyncQueueItemConflicted(item.id, '同一欄位在本機與雲端都有修改，已保存衝突內容')
        result.conflicted += 1
      } catch (error) {
        const message = error instanceof Error ? error.message : '未知同步錯誤'
        try { await markSyncQueueItemFailed(item.id, message) } catch { /* Keep processing the remaining batch. */ }
        result.failed += 1
      }
    }
  }
  return result
}
