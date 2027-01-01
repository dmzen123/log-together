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

/**
 * Compare observation snapshots without account identity backfill fields.
 * These fields may be populated during legacy-data migration and are not
 * evidence that a user edited the survey content.
 */
export function observationSnapshotsEqual(before: unknown, after: unknown): boolean {
  const comparable = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const copy = { ...(value as Record<string, unknown>) }
    delete copy.authorUserId
    delete copy.authorNicknameSnapshot
    return copy
  }
  return JSON.stringify(comparable(before)) === JSON.stringify(comparable(after))
}
