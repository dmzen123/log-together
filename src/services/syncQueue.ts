export type SyncQueueEntityOperation = {
  entityType: string
  entityId: string
  operation?: string
  status?: string
}

/**
 * A terminal delete (cloud-confirmed or revoked by case permissions) is final
 * for the same local entity ID. Soft-deleted records remain in local snapshots,
 * so unrelated saves can rediscover the tombstone. Never recreate a queue item
 * after the delete was accepted or explicitly abandoned because access ended.
 */
export function hasAlreadySyncedDelete(
  existing: readonly SyncQueueEntityOperation[],
  change: { entityType: string; entityId: string; operation: string },
): boolean {
  return change.operation === 'delete' && existing.some(item =>
    item.entityType === change.entityType &&
    item.entityId === change.entityId &&
    item.operation === 'delete' &&
    (item.status === 'synced' || item.status === 'revoked'),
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


/** PostgREST may return HTTP 204/200 with no rows when RLS filters a mutation. */
export function hasRemoteMutationConfirmation(rows: unknown): boolean {
  return Array.isArray(rows) && rows.length > 0
}

/** Zone rows are removed by the database cascade when their parent case is deleted. */
export function shouldSkipZoneDeleteWhenProjectDeleted(
  previousProjectIds: readonly string[],
  currentProjectIds: readonly string[],
  projectId: string,
): boolean {
  return previousProjectIds.includes(projectId) && !currentProjectIds.includes(projectId)
}


/** Return zone IDs removed automatically with a deleted parent case. */
export function getCascadeDeletedZoneIds(
  changes: readonly { entityType: string; operation: string; payload?: unknown }[],
): string[] {
  const ids = new Set<string>()
  for (const change of changes) {
    if (change.entityType !== 'project' || change.operation !== 'delete' || !change.payload || typeof change.payload !== 'object') continue
    const zones = (change.payload as { zones?: unknown }).zones
    if (!Array.isArray(zones)) continue
    for (const zone of zones) {
      if (zone && typeof zone === 'object' && typeof (zone as { id?: unknown }).id === 'string') {
        ids.add((zone as { id: string }).id)
      }
    }
  }
  return [...ids]
}

/** A revoked operation is terminal for this entity, regardless of operation type. */
export function hasTerminalRevokedOperation(
  existing: readonly SyncQueueEntityOperation[],
  change: { entityType: string; entityId: string },
): boolean {
  return existing.some(item => item.entityType === change.entityType && item.entityId === change.entityId && item.status === 'revoked')
}
