import {
  getDueSyncQueueItems,
  markSyncQueueItemFailed,
  markSyncQueueItemRevoked,
  markSyncQueueItemConflicted,
  markSyncQueueItemSynced,
  markSyncQueueItemUploading,
  recordSyncConflict,
} from './storage'
import { runManualSyncWithStore } from './syncRunner'
import type { SyncQueueItem } from './storage'
import type { ManualSyncResult, SyncTransport } from './syncRunner'

export { mergeThreeWay } from './merge'
export type { SyncFieldConflict, ThreeWayMergeResult } from './merge'
export { runManualSyncWithStore } from './syncRunner'
export type { ManualSyncResult, SyncPushResult, SyncQueueStore, SyncTransport } from './syncRunner'

/**
 * Production adapter: keep the sync algorithm independent from the storage
 * implementation while preserving the existing public runManualSync API.
 */
export async function runManualSync(
  transport: SyncTransport,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<ManualSyncResult> {
  return runManualSyncWithStore({
    getDue: getDueSyncQueueItems,
    markUploading: markSyncQueueItemUploading,
    markFailed: markSyncQueueItemFailed,
    markRevoked: markSyncQueueItemRevoked,
    markConflicted: markSyncQueueItemConflicted,
    markSynced: markSyncQueueItemSynced,
    recordConflict: recordSyncConflict,
  }, transport, options)
}

export type { SyncQueueItem }
