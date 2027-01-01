import type { SyncQueueItem, SyncConflictItem } from './storage.ts'
import type { SyncFieldConflict } from './merge.ts'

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

export type SyncQueueStore = {
  getDue(limit: number): Promise<SyncQueueItem[]>
  markUploading(id: string): Promise<void>
  markFailed(id: string, message: string): Promise<void>
  markRevoked(id: string, message: string): Promise<void>
  markConflicted(id: string, message: string): Promise<void>
  markSynced(id: string): Promise<void>
  recordConflict(conflict: Omit<SyncConflictItem, 'id' | 'createdAt' | 'status'>): Promise<void>
}

const ENTITY_ORDER: Record<string, number> = {
  project: 0,
  zone: 1,
  observation: 2,
  observation_history: 3,
  photo: 4,
  attendance_event: 5,
  gps_track: 6,
}

/**
 * Executes a bounded, sequential upload batch against an injected queue store.
 * Injecting persistence makes retry ordering and failure behavior testable
 * without a live Supabase project or browser/native storage.
 */
export async function runManualSyncWithStore(
  store: SyncQueueStore,
  transport: SyncTransport,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<ManualSyncResult> {
  const result: ManualSyncResult = { attempted: 0, uploaded: 0, conflicted: 0, failed: 0 }
  const batchSize = Math.max(1, Math.min(200, Math.floor(options.batchSize ?? 25)))
  const maxBatches = Math.max(1, Math.min(100, Math.floor(options.maxBatches ?? 100)))
  for (let batchNo = 0; batchNo < maxBatches; batchNo += 1) {
    const batch = (await store.getDue(batchSize)).sort((a, b) => {
      const aRank = ENTITY_ORDER[a.entityType] ?? 99
      const bRank = ENTITY_ORDER[b.entityType] ?? 99
      const aOrder = a.operation === 'delete' ? 99 - aRank : aRank
      const bOrder = b.operation === 'delete' ? 99 - bRank : bRank
      return aOrder - bOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
    })
    if (!batch.length) break
    for (const item of batch) {
      result.attempted += 1
      try {
        await store.markUploading(item.id)
        const response = await transport.push(item)
        if (response.status === 'accepted') {
          await store.markSynced(item.id)
          result.uploaded += 1
          continue
        }
        for (const conflict of response.conflicts) {
          await store.recordConflict({
            entityType: item.entityType,
            entityId: item.entityId,
            fieldName: conflict.fieldName,
            localValue: conflict.localValue,
            remoteValue: conflict.remoteValue,
            localUpdatedAt: conflict.localUpdatedAt,
            remoteUpdatedAt: conflict.remoteUpdatedAt,
          })
        }
        await store.markConflicted(item.id, '同一欄位在本機與雲端都有修改，已保存衝突內容')
        result.conflicted += 1
      } catch (error) {
        const message = error instanceof Error ? error.message : '未知同步錯誤'
        if (/雲端資料已不存在或目前帳號已失去存取權/.test(message)) {
          try { await store.markRevoked(item.id, '案件權限已撤銷；此筆本機變更不再上傳，原始本機資料仍保留供查看。') } catch { /* Continue processing other items. */ }
          continue
        }
        try { await store.markFailed(item.id, message) } catch { /* Continue processing other items. */ }
        result.failed += 1
      }
    }
  }
  return result
}
