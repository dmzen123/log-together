export type SyncQueueEntityOperation = {
  entityType: string
  entityId: string
  operation?: string
  status?: string
}

/**
 * A successful delete is terminal for the same local entity ID. Soft-deleted
 * records remain in the local snapshot, so later unrelated saves can surface
 * the same delete in a fresh diff. Do not enqueue that delete a second time.
 */
export function hasAlreadySyncedDelete(
  existing: readonly SyncQueueEntityOperation[],
  change: { entityType: string; entityId: string; operation: string },
): boolean {
  return change.operation === 'delete' && existing.some(item =>
    item.entityType === change.entityType &&
    item.entityId === change.entityId &&
    item.operation === 'delete' &&
    item.status === 'synced',
  )
}
