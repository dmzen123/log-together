export type ConflictResolutionChoice = 'local' | 'remote' | 'merged'
export type ConflictQueueStatus = 'pending' | 'conflict'

/** Requeue an entity only after its final unresolved field conflict is handled. */
export function nextQueueStatusAfterConflictResolution(
  resolution: ConflictResolutionChoice,
  remainingUnresolved: number,
): ConflictQueueStatus {
  return remainingUnresolved <= 0 ? 'pending' : 'conflict'
}

export type ConflictedQueueItem = {
  operation: string
  payload: unknown
  updatedAt: string
}

/** Keep a blocked queue item blocked while refreshing it with the latest local edit. */
export function refreshConflictedQueueItem<T extends ConflictedQueueItem>(
  prior: T,
  change: { operation: string; payload: unknown },
  updatedAt: string,
): T {
  const operation = prior.operation === 'create' && change.operation === 'update'
    ? 'create'
    : change.operation
  return { ...prior, operation: operation as T['operation'], payload: change.payload, updatedAt }
}
